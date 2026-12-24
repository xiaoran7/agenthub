//! Delay-based congestion control for the desktop video stream.
//!
//! The viewer acknowledges the newest record it has received. Rising ack delay
//! over the path's baseline means a queue is building somewhere on the route,
//! so the encoder slows down before the picture starts to lag.

use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const MIN_BITRATE: u32 = 250_000;
const START_BITRATE: u32 = 4_000_000;
const MAX_BITRATE: u32 = 20_000_000;
const BASE_RTT_WINDOW: Duration = Duration::from_secs(10);
const QUEUE_HIGH: Duration = Duration::from_millis(90);
const QUEUE_LOW: Duration = Duration::from_millis(35);
const INCREASE_EVERY: Duration = Duration::from_millis(250);
/// Capture pauses once the oldest unacknowledged record is this late.
const STALL_SLACK: Duration = Duration::from_millis(250);
const STALL_BACKOFF: Duration = Duration::from_secs(1);
/// Always allow roughly one keyframe in flight, however slow the path.
const MIN_WINDOW_BYTES: u64 = 96 * 1024;
const RESIZE_HOLD: Duration = Duration::from_secs(4);

#[derive(Clone, Copy)]
struct Sent {
    seq: u32,
    at: Instant,
    bytes: u64,
}

pub(crate) struct RateController {
    bitrate: u32,
    probing: bool,
    base_rtt: Option<(Duration, Instant)>,
    next_base_rtt: Option<(Duration, Instant)>,
    in_flight: VecDeque<Sent>,
    in_flight_bytes: u64,
    sent_bytes: u64,
    changed_at: Instant,
    width: u32,
    width_changed_at: Option<Instant>,
}

impl RateController {
    pub(crate) fn new(now: Instant) -> Self {
        Self {
            bitrate: START_BITRATE,
            probing: true,
            base_rtt: None,
            next_base_rtt: None,
            in_flight: VecDeque::new(),
            in_flight_bytes: 0,
            sent_bytes: 0,
            changed_at: now,
            width: 0,
            width_changed_at: None,
        }
    }

    pub(crate) fn bitrate(&self) -> u32 {
        self.bitrate
    }

    pub(crate) fn on_sent(&mut self, seq: u32, bytes: usize, now: Instant) {
        let bytes = bytes as u64;
        self.in_flight.push_back(Sent {
            seq,
            at: now,
            bytes,
        });
        self.in_flight_bytes += bytes;
        self.sent_bytes += bytes;
    }

    pub(crate) fn on_ack(&mut self, seq: u32, now: Instant) {
        let mut newest = None;
        while let Some(sent) = self.in_flight.front().copied() {
            if sent.seq > seq {
                break;
            }
            self.in_flight.pop_front();
            self.in_flight_bytes -= sent.bytes;
            newest = Some(sent);
        }
        let Some(sent) = newest else { return };
        let rtt = now.saturating_duration_since(sent.at);
        self.track_base_rtt(rtt, now);
        let queued = rtt.saturating_sub(self.base_rtt());
        if queued > QUEUE_HIGH {
            self.back_off(0.8, now);
        } else if queued < QUEUE_LOW {
            self.grow(now);
        }
    }

    /// Two staggered minima keep the baseline honest when the route changes.
    fn track_base_rtt(&mut self, rtt: Duration, now: Instant) {
        let keep_min = |slot: Option<(Duration, Instant)>| match slot {
            Some((best, since)) => (best.min(rtt), since),
            None => (rtt, now),
        };
        let current = keep_min(self.base_rtt);
        let next = keep_min(self.next_base_rtt);
        if now.saturating_duration_since(current.1) >= BASE_RTT_WINDOW {
            self.base_rtt = Some((next.0, now));
            self.next_base_rtt = None;
        } else {
            self.base_rtt = Some(current);
            self.next_base_rtt = Some(next);
        }
    }

    fn base_rtt(&self) -> Duration {
        self.base_rtt
            .map_or(Duration::from_millis(200), |(rtt, _)| rtt)
    }

    fn grow(&mut self, now: Instant) {
        let elapsed = now.saturating_duration_since(self.changed_at);
        if elapsed < INCREASE_EVERY {
            return;
        }
        // An idle desktop says nothing about spare capacity.
        let sent_bps = self.sent_bytes as f64 * 8.0 / elapsed.as_secs_f64();
        if sent_bps >= f64::from(self.bitrate) * 0.5 {
            let factor = if self.probing { 1.25 } else { 1.06 };
            self.set_bitrate(f64::from(self.bitrate) * factor, now);
        } else {
            self.changed_at = now;
            self.sent_bytes = 0;
        }
    }

    fn back_off(&mut self, factor: f64, now: Instant) {
        // One reduction per round trip: older acks describe the previous rate.
        let settle = self.base_rtt() + Duration::from_millis(100);
        if now.saturating_duration_since(self.changed_at) < settle {
            return;
        }
        self.probing = false;
        self.set_bitrate(f64::from(self.bitrate) * factor, now);
    }

    fn set_bitrate(&mut self, target: f64, now: Instant) {
        self.bitrate = (target as u32).clamp(MIN_BITRATE, MAX_BITRATE);
        self.changed_at = now;
        self.sent_bytes = 0;
    }

    /// The gateway dropped records, so their acks will never arrive.
    pub(crate) fn on_congested(&mut self, now: Instant) {
        self.in_flight.clear();
        self.in_flight_bytes = 0;
        self.back_off(0.6, now);
    }

    /// Whether another picture may be captured. Refusing here skips frames
    /// before they are encoded, so no keyframe is needed to recover.
    pub(crate) fn may_send(&mut self, now: Instant) -> bool {
        let Some(oldest) = self.in_flight.front().copied() else {
            return true;
        };
        let age = now.saturating_duration_since(oldest.at);
        let base = self.base_rtt();
        if age > base + STALL_BACKOFF {
            self.back_off(0.6, now);
        }
        let window = f64::from(self.bitrate) / 8.0 * (base + STALL_SLACK).as_secs_f64();
        age <= base + STALL_SLACK && self.in_flight_bytes < (window as u64).max(MIN_WINDOW_BYTES)
    }

    /// Resolution goes down with the bitrate so motion stays smooth; it is held
    /// between changes because every switch costs a keyframe.
    pub(crate) fn width(&mut self, requested: u32, now: Instant) -> u32 {
        let fitted = match self.bitrate {
            0..600_000 => 640,
            600_000..1_200_000 => 960,
            1_200_000..2_500_000 => 1280,
            2_500_000..6_000_000 => 1920,
            _ => 3840,
        }
        .min(requested);
        let held = self
            .width_changed_at
            .is_some_and(|at| now.saturating_duration_since(at) < RESIZE_HOLD);
        if self.width == 0 || self.width > requested || (fitted != self.width && !held) {
            self.width = fitted;
            self.width_changed_at = Some(now);
        }
        self.width
    }

    pub(crate) fn fps(&self, requested: u32) -> u32 {
        if self.bitrate < 400_000 {
            requested.min(30)
        } else {
            requested
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    #[test]
    fn records_dropped_by_the_gateway_do_not_block_the_next_keyframe() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        rate.on_sent(1, 50_000, start);
        let later = start + Duration::from_secs(5);
        assert!(!rate.may_send(later));
        rate.on_congested(later);
        assert!(rate.may_send(later));
    }

    /// Drives the controller over a simulated bottleneck link.
    fn run(link_bps: f64, one_way: Duration, seconds: u64) -> (RateController, u32, Duration) {
        let start = Instant::now();
        let mut now = start;
        let mut rate = RateController::new(now);
        let mut link_free_at = now;
        let mut acks: VecDeque<(Instant, u32)> = VecDeque::new();
        let mut seq = 0u32;
        let (mut late_frames, mut worst) = (0u32, Duration::ZERO);
        let end = start + Duration::from_secs(seconds);
        let tail = end - Duration::from_secs(5);
        while now < end {
            while acks.front().is_some_and(|(at, _)| *at <= now) {
                let (_, seq) = acks.pop_front().unwrap();
                rate.on_ack(seq, now);
            }
            if rate.may_send(now) {
                seq += 1;
                let bytes = rate.bitrate() as usize / 8 / 60;
                rate.on_sent(seq, bytes, now);
                link_free_at =
                    link_free_at.max(now) + Duration::from_secs_f64(bytes as f64 * 8.0 / link_bps);
                let arrived = link_free_at + one_way;
                acks.push_back((arrived + one_way, seq));
                if now >= tail {
                    late_frames += 1;
                    worst = worst.max(arrived - now);
                }
            }
            now += Duration::from_micros(16_667);
        }
        (rate, late_frames / 5, worst)
    }

    #[test]
    fn keeps_sixty_fps_and_bounded_delay_on_a_slow_link() {
        let (rate, fps, worst) = run(2_000_000.0, Duration::from_millis(60), 40);
        assert!(rate.bitrate() < 2_400_000, "bitrate {}", rate.bitrate());
        assert!(rate.bitrate() > 900_000, "bitrate {}", rate.bitrate());
        assert!(fps >= 57, "fps {fps}");
        assert!(worst < Duration::from_millis(320), "delay {worst:?}");
    }

    #[test]
    fn uses_spare_capacity_on_a_fast_link() {
        let (rate, fps, _) = run(100_000_000.0, Duration::from_millis(10), 20);
        assert!(rate.bitrate() > 15_000_000, "bitrate {}", rate.bitrate());
        assert!(fps >= 59, "fps {fps}");
    }

    #[test]
    fn stops_capturing_when_acks_stop_and_recovers() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        rate.on_sent(1, 1000, start);
        rate.on_ack(1, start + Duration::from_millis(40));
        rate.on_sent(2, 1000, start + Duration::from_millis(50));
        assert!(rate.may_send(start + Duration::from_millis(60)));
        let stalled = start + Duration::from_secs(3);
        assert!(!rate.may_send(stalled));
        assert!(rate.bitrate() < START_BITRATE);
        rate.on_ack(2, stalled);
        assert!(rate.may_send(stalled));
    }

    #[test]
    fn an_idle_desktop_does_not_inflate_the_bitrate() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        for seq in 1..200 {
            let at = start + Duration::from_millis(u64::from(seq) * 100);
            rate.on_sent(seq, 200, at);
            rate.on_ack(seq, at + Duration::from_millis(20));
        }
        assert_eq!(rate.bitrate(), START_BITRATE);
    }

    #[test]
    fn width_follows_bitrate_with_hysteresis_and_never_exceeds_the_request() {
        let now = Instant::now();
        let mut rate = RateController::new(now);
        assert_eq!(rate.width(2560, now), 1920);
        rate.set_bitrate(500_000.0, now);
        assert_eq!(rate.width(2560, now), 1920);
        let later = now + RESIZE_HOLD;
        assert_eq!(rate.width(2560, later), 640);
        assert_eq!(rate.width(480, later), 480);
    }
}
