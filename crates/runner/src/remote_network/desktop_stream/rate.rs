//! Delay-based congestion control for the desktop video stream.
//!
//! The viewer acknowledges the newest record it has received together with how
//! long that record travelled. Travel time rising over the path's baseline means
//! a queue is building somewhere on the route, so the encoder slows down before
//! the picture starts to lag. Ack arrival itself is too irregular to judge that:
//! acks are HTTP posts that wait for each other.

use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const MIN_BITRATE: u32 = 250_000;
const START_BITRATE: u32 = 2_000_000;
const MAX_BITRATE: u32 = 20_000_000;
const BASELINE_WINDOW: Duration = Duration::from_secs(10);
const QUEUE_HIGH_MS: i64 = 90;
const QUEUE_LOW_MS: i64 = 35;
const INCREASE_EVERY: Duration = Duration::from_millis(250);
/// Capture pauses once the oldest unacknowledged record is this late.
const STALL_SLACK: Duration = Duration::from_millis(300);
const STALL_BACKOFF: Duration = Duration::from_secs(1);
/// Always allow roughly one keyframe in flight, however slow the path.
const MIN_WINDOW_BYTES: u64 = 96 * 1024;
const SHRINK_HOLD: Duration = Duration::from_secs(1);
const RESIZE_HOLD: Duration = Duration::from_secs(4);
const MAX_RESIZE_HOLD: Duration = Duration::from_secs(32);
/// Stillness after which a picture blurred by a slow link is sent sharper.
const IDLE_RECOVERY: Duration = Duration::from_secs(3);

#[derive(Clone, Copy)]
struct Sent {
    seq: u32,
    at: Instant,
    bytes: u64,
}

/// Recent minimum. Two staggered windows keep it honest when the route changes.
#[derive(Default)]
struct Baseline {
    current: Option<(i64, Instant)>,
    next: Option<(i64, Instant)>,
}

impl Baseline {
    fn observe(&mut self, value: i64, now: Instant) -> i64 {
        let keep_min = |slot: Option<(i64, Instant)>| match slot {
            Some((best, since)) => (best.min(value), since),
            None => (value, now),
        };
        let (current, next) = (keep_min(self.current), keep_min(self.next));
        if now.saturating_duration_since(current.1) >= BASELINE_WINDOW {
            self.current = Some((next.0, now));
            self.next = None;
        } else {
            self.current = Some(current);
            self.next = Some(next);
        }
        self.current.map_or(value, |(best, _)| best)
    }
}

pub(crate) struct RateController {
    bitrate: u32,
    probing: bool,
    rtt: Baseline,
    /// On the viewer's clock, so only differences mean anything.
    travel: Baseline,
    in_flight: VecDeque<Sent>,
    in_flight_bytes: u64,
    sent_bytes: u64,
    changed_at: Instant,
    width: u32,
    width_changed_at: Option<Instant>,
    /// Whether the last width change was an increase.
    grown: bool,
    grow_hold: Duration,
}

impl RateController {
    pub(crate) fn new(now: Instant) -> Self {
        Self {
            bitrate: START_BITRATE,
            probing: true,
            rtt: Baseline::default(),
            travel: Baseline::default(),
            in_flight: VecDeque::new(),
            in_flight_bytes: 0,
            sent_bytes: 0,
            changed_at: now,
            width: 0,
            width_changed_at: None,
            grown: false,
            grow_hold: RESIZE_HOLD,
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

    pub(crate) fn on_ack(&mut self, seq: u32, travel_ms: i64, now: Instant) {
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
        self.rtt.observe(rtt.as_millis() as i64, now);
        let queued = travel_ms - self.travel.observe(travel_ms, now);
        if queued > QUEUE_HIGH_MS {
            self.back_off(0.8, now);
        } else if queued < QUEUE_LOW_MS {
            self.grow(now);
        }
    }

    fn base_rtt(&self) -> Duration {
        Duration::from_millis(self.rtt.current.map_or(200, |(rtt, _)| rtt as u64))
    }

    /// Longest healthy wait: an ack post may first wait for the previous one.
    fn ack_deadline(&self) -> Duration {
        self.base_rtt() * 2 + STALL_SLACK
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

    /// Call while the desktop is still. A quiet link never earns a higher rate
    /// through acks, so text would stay blurred; this returns to the starting
    /// rate instead. Returns whether the picture should be sent again.
    pub(crate) fn recover_while_idle(&mut self, requested: u32, now: Instant) -> bool {
        let since = |at: Instant| now.saturating_duration_since(at);
        let held = self
            .width_changed_at
            .is_some_and(|at| since(at) < self.grow_hold);
        // The bitrate may have recovered while the width was still held back.
        let blurred = self.bitrate < START_BITRATE || self.fitted_width(requested) > self.width;
        if !blurred || held || !self.in_flight.is_empty() || since(self.changed_at) < IDLE_RECOVERY
        {
            return false;
        }
        self.set_bitrate(f64::from(self.bitrate.max(START_BITRATE)), now);
        true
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
        let deadline = self.ack_deadline();
        if age > deadline + STALL_BACKOFF {
            self.back_off(0.6, now);
        }
        let window = f64::from(self.bitrate) / 8.0 * deadline.as_secs_f64();
        age <= deadline && self.in_flight_bytes < (window as u64).max(MIN_WINDOW_BYTES)
    }

    fn fitted_width(&self, requested: u32) -> u32 {
        match self.bitrate {
            0..400_000 => 480,
            400_000..600_000 => 640,
            600_000..1_200_000 => 960,
            1_200_000..2_500_000 => 1280,
            2_500_000..6_000_000 => 1920,
            _ => 3840,
        }
        .min(requested)
    }

    /// Resolution goes down with the bitrate so motion stays smooth; it is held
    /// between changes because every switch costs a keyframe.
    pub(crate) fn width(&mut self, requested: u32, now: Instant) -> u32 {
        let fitted = self.fitted_width(requested);
        // Shrinking relieves a full link, so it does not wait as long.
        let shrinking = fitted < self.width;
        let hold = if shrinking {
            SHRINK_HOLD
        } else {
            self.grow_hold
        };
        let held = self
            .width_changed_at
            .is_some_and(|at| now.saturating_duration_since(at) < hold);
        if self.width == 0 || self.width > requested || (fitted != self.width && !held) {
            // A larger picture the link could not carry is retried ever later.
            let kept = self
                .width_changed_at
                .map_or(Duration::MAX, |at| now.saturating_duration_since(at));
            if shrinking && self.grown && kept < RESIZE_HOLD * 2 {
                self.grow_hold = (self.grow_hold * 2).min(MAX_RESIZE_HOLD);
            } else if self.grown {
                self.grow_hold = RESIZE_HOLD;
            }
            self.grown = self.width != 0 && !shrinking;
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
        let mut arrivals: VecDeque<(Instant, u32, i64)> = VecDeque::new();
        let mut acks: VecDeque<(Instant, u32, i64)> = VecDeque::new();
        let mut next_ack = now;
        let mut seq = 0u32;
        let (mut late_frames, mut worst) = (0u32, Duration::ZERO);
        let end = start + Duration::from_secs(seconds);
        let tail = end - Duration::from_secs(5);
        while now < end {
            // Like the browser: one post at a time, covering all that arrived.
            if now >= next_ack {
                let mut newest = None;
                while arrivals.front().is_some_and(|(at, ..)| *at <= now) {
                    newest = arrivals.pop_front();
                }
                if let Some((_, seq, travel)) = newest {
                    acks.push_back((now + one_way, seq, travel));
                    next_ack = now + one_way * 2;
                }
            }
            while acks.front().is_some_and(|(at, ..)| *at <= now) {
                let (_, seq, travel) = acks.pop_front().unwrap();
                rate.on_ack(seq, travel, now);
            }
            if rate.may_send(now) {
                seq += 1;
                let bytes = rate.bitrate() as usize / 8 / 60;
                rate.on_sent(seq, bytes, now);
                link_free_at =
                    link_free_at.max(now) + Duration::from_secs_f64(bytes as f64 * 8.0 / link_bps);
                let arrived = link_free_at + one_way;
                arrivals.push_back((arrived, seq, (arrived - now).as_millis() as i64 - 5_000));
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
    fn a_long_round_trip_alone_does_not_lower_the_rate() {
        let (rate, fps, _) = run(20_000_000.0, Duration::from_millis(150), 30);
        assert!(rate.bitrate() > 10_000_000, "bitrate {}", rate.bitrate());
        assert!(fps >= 59, "fps {fps}");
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
        rate.on_ack(1, 20, start + Duration::from_millis(40));
        rate.on_sent(2, 1000, start + Duration::from_millis(50));
        assert!(rate.may_send(start + Duration::from_millis(60)));
        let stalled = start + Duration::from_secs(3);
        assert!(!rate.may_send(stalled));
        assert!(rate.bitrate() < START_BITRATE);
        rate.on_ack(2, 20, stalled);
        assert!(rate.may_send(stalled));
    }

    #[test]
    fn an_idle_desktop_does_not_inflate_the_bitrate() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        for seq in 1..200 {
            let at = start + Duration::from_millis(u64::from(seq) * 100);
            rate.on_sent(seq, 200, at);
            rate.on_ack(seq, 10, at + Duration::from_millis(20));
        }
        assert_eq!(rate.bitrate(), START_BITRATE);
    }

    #[test]
    fn width_follows_bitrate_with_hysteresis_and_never_exceeds_the_request() {
        let now = Instant::now();
        let mut rate = RateController::new(now);
        rate.set_bitrate(4_000_000.0, now);
        assert_eq!(rate.width(2560, now), 1920);
        rate.set_bitrate(500_000.0, now);
        assert_eq!(rate.width(2560, now), 1920);
        let later = now + SHRINK_HOLD;
        assert_eq!(rate.width(2560, later), 640);
        assert_eq!(rate.width(480, later), 480);
        rate.set_bitrate(4_000_000.0, later);
        assert_eq!(rate.width(2560, later + SHRINK_HOLD), 480);
        assert_eq!(rate.width(2560, later + RESIZE_HOLD), 1920);
    }

    #[test]
    fn a_still_picture_recovers_its_size_after_a_slow_spell() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        rate.set_bitrate(300_000.0, start);
        assert_eq!(rate.width(1920, start), 480);
        rate.on_sent(1, 1000, start);
        let later = start + RESIZE_HOLD;
        assert!(
            !rate.recover_while_idle(1920, later),
            "a record is still in flight"
        );
        rate.on_ack(1, 20, later);
        assert!(!rate.recover_while_idle(1920, later));
        let still = later + IDLE_RECOVERY;
        assert!(rate.recover_while_idle(1920, still));
        assert_eq!(rate.width(1920, still), 1280);
        assert!(!rate.recover_while_idle(1920, still + IDLE_RECOVERY));
    }

    #[test]
    fn a_still_picture_grows_when_the_bitrate_recovered_before_the_hold_ended() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        rate.set_bitrate(300_000.0, start);
        assert_eq!(rate.width(1920, start), 480);
        let recovered = start + Duration::from_millis(500);
        rate.set_bitrate(4_000_000.0, recovered);
        assert_eq!(rate.width(1920, recovered), 480);
        let still = recovered + IDLE_RECOVERY;
        assert!(
            !rate.recover_while_idle(1920, still),
            "the hold still applies"
        );
        let later = start + RESIZE_HOLD;
        assert!(rate.recover_while_idle(1920, later));
        assert_eq!(rate.bitrate(), 4_000_000);
        assert_eq!(rate.width(1920, later), 1920);
        assert!(!rate.recover_while_idle(1920, later + MAX_RESIZE_HOLD));
    }

    #[test]
    fn a_very_slow_link_gets_the_smallest_picture() {
        let now = Instant::now();
        let mut rate = RateController::new(now);
        rate.set_bitrate(300_000.0, now);
        assert_eq!(rate.width(1920, now), 480);
    }

    #[test]
    fn a_width_the_link_cannot_carry_is_retried_later_each_time() {
        let mut now = Instant::now();
        let mut rate = RateController::new(now);
        rate.set_bitrate(500_000.0, now);
        assert_eq!(rate.width(1920, now), 640);
        for hold in [4, 8, 16, 32, 32] {
            rate.set_bitrate(1_000_000.0, now);
            let early = now + Duration::from_secs(hold) - Duration::from_millis(1);
            assert_eq!(rate.width(1920, early), 640);
            now += Duration::from_secs(hold);
            assert_eq!(rate.width(1920, now), 960);
            rate.set_bitrate(500_000.0, now);
            now += SHRINK_HOLD;
            assert_eq!(rate.width(1920, now), 640);
        }
    }
}
