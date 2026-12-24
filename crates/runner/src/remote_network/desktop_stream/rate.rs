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
const MIN_WIDTH: u32 = 480;
const START_BITRATE: u32 = 2_000_000;
const MAX_BITRATE: u32 = 20_000_000;
const BASELINE_WINDOW: Duration = Duration::from_secs(10);
const QUEUE_HIGH_MS: i64 = 90;
const QUEUE_LOW_MS: i64 = 35;
/// A queue this long means the rate is several times what the link carries.
const QUEUE_SEVERE_MS: i64 = 500;
const INCREASE_EVERY: Duration = Duration::from_millis(250);
/// Capture pauses once the oldest unacknowledged record is this late.
const STALL_SLACK: Duration = Duration::from_millis(300);
const STALL_BACKOFF: Duration = Duration::from_secs(1);
/// Always allow roughly one keyframe in flight, however slow the path.
const MIN_WINDOW_BYTES: u64 = 96 * 1024;
/// Below this the pictures are small updates such as a blinking cursor, which
/// measured up to 143 kbps, not motion.
const LIGHT_LOAD: u32 = 200_000;
const SHRINK_HOLD: Duration = Duration::from_secs(1);
const RESIZE_HOLD: Duration = Duration::from_secs(4);
const MAX_RESIZE_HOLD: Duration = Duration::from_secs(32);
/// Stillness after which a picture blurred by a slow link is sent sharper.
const IDLE_RECOVERY: Duration = Duration::from_secs(3);
const LOAD_WINDOW: Duration = Duration::from_secs(1);
/// Unchanged pictures still sent after motion stops, letting the encoder spend
/// its budget sharpening what the user is now reading.
pub(crate) const REFINE_FRAMES: u32 = 12;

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
    /// Something arrived without queueing, so the round trip is a real one.
    proven: bool,
    rtt: Baseline,
    /// On the viewer's clock, so only differences mean anything.
    travel: Baseline,
    in_flight: VecDeque<Sent>,
    in_flight_bytes: u64,
    sent_bytes: u64,
    changed_at: Instant,
    load_from: Instant,
    load_bytes: u64,
    /// Pictures of a sharpened still left to send; they are not lasting load.
    settling: u32,
    /// The rate to return to after them, since they prove nothing about the link.
    resume_bitrate: u32,
    /// When the pictures last filled the link or queued on it.
    busy_at: Instant,
    width: u32,
    width_changed_at: Option<Instant>,
    /// Whether the last width change was an increase.
    grown: bool,
    grow_hold: Duration,
    /// The picture was already sent again for reading; its width is not one the
    /// link carries in motion.
    sharpened: bool,
}

impl RateController {
    pub(crate) fn new(now: Instant) -> Self {
        Self {
            bitrate: START_BITRATE,
            probing: true,
            proven: false,
            rtt: Baseline::default(),
            travel: Baseline::default(),
            in_flight: VecDeque::new(),
            in_flight_bytes: 0,
            sent_bytes: 0,
            changed_at: now,
            load_from: now,
            load_bytes: 0,
            settling: 0,
            resume_bitrate: START_BITRATE,
            busy_at: now,
            width: 0,
            width_changed_at: None,
            grown: false,
            grow_hold: RESIZE_HOLD,
            sharpened: false,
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
        if self.settling > 0 {
            self.settling -= 1;
            (self.load_from, self.load_bytes) = (now, 0);
            if self.settling == 0 && self.resume_bitrate < self.bitrate {
                self.set_bitrate(f64::from(self.resume_bitrate), now);
                self.probing = true;
            }
            return;
        }
        self.load_bytes += bytes;
        let elapsed = now.saturating_duration_since(self.load_from);
        if elapsed >= LOAD_WINDOW {
            let load = self.load_bytes as f64 * 8.0 / elapsed.as_secs_f64();
            // Pictures held back by a congested link stay far below the bitrate
            // until it has been cut far enough.
            let congested = self.busy_at > self.load_from;
            let rate = if congested { 0 } else { self.bitrate / 2 };
            if load >= f64::from(rate.max(LIGHT_LOAD)) {
                self.busy_at = now;
                self.sharpened = false;
            }
            (self.load_from, self.load_bytes) = (now, 0);
        }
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
        if self.travel.current.is_none() {
            // Nothing to compare the first arrival with, so it proves nothing.
            self.travel.observe(travel_ms, now);
            (self.changed_at, self.sent_bytes) = (now, 0);
            return;
        }
        let queued = travel_ms - self.travel.observe(travel_ms, now);
        if queued > QUEUE_SEVERE_MS {
            self.back_off(0.5, now);
        } else if queued > QUEUE_HIGH_MS {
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
        self.proven = true;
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
        self.busy_at = now;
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

    /// Little traffic never earns a higher rate through acks, so text would stay
    /// blurred after motion stops, even with only a cursor blinking. Returns
    /// whether the picture should be sent again, larger if it had shrunk.
    pub(crate) fn sharpen_when_quiet(&mut self, requested: u32, now: Instant) -> bool {
        let since = |at: Instant| now.saturating_duration_since(at);
        let bitrate = self.bitrate.max(START_BITRATE);
        let width = fitted_width(bitrate, requested).max(self.width);
        let blurred = width > self.width || (self.bitrate < bitrate && !self.sharpened);
        // A still picture costs the link once, so the longer waits that failed
        // attempts during motion earned do not apply.
        let held = self
            .width_changed_at
            .is_none_or(|at| since(at) < RESIZE_HOLD);
        if !blurred || held || since(self.busy_at) < IDLE_RECOVERY {
            return false;
        }
        self.resume_bitrate = self.bitrate;
        self.set_bitrate(f64::from(bitrate), now);
        (self.width, self.width_changed_at) = (width, Some(now));
        (self.grown, self.sharpened) = (false, true);
        self.settling = REFINE_FRAMES;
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
        // Until proven, the measured round trip may be mostly queueing.
        let window = if self.proven {
            // Slack in bytes too: whatever is in flight when a fast link turns
            // slow has to drain before anything newer is seen.
            let bytes =
                |time: Duration| (f64::from(self.bitrate) / 8.0 * time.as_secs_f64()) as u64;
            bytes(self.base_rtt() * 2) + bytes(STALL_SLACK).min(MIN_WINDOW_BYTES)
        } else {
            0
        };
        age <= deadline && self.in_flight_bytes < window.max(MIN_WINDOW_BYTES)
    }

    /// Resolution goes down with the bitrate so motion stays smooth; it is held
    /// between changes because every switch costs a keyframe.
    pub(crate) fn width(&mut self, requested: u32, now: Instant) -> u32 {
        let fitted = fitted_width(self.bitrate, requested);
        // Shrinking relieves a full link, so it does not wait as long.
        let shrinking = fitted < self.width;
        let hold = if shrinking {
            SHRINK_HOLD
        } else {
            self.grow_hold
        };
        let held = self
            .width_changed_at
            .is_some_and(|at| now.saturating_duration_since(at) < hold)
            || (shrinking && self.sharpened);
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
            self.sharpened = false;
            self.width = fitted;
            self.width_changed_at = Some(now);
        }
        self.width
    }

    /// Follows the width rather than the bitrate: a new frame rate costs a new
    /// encoder and keyframe, which a new width needs anyway.
    pub(crate) fn fps(&self, requested: u32, max_width: u32) -> u32 {
        if self.width <= MIN_WIDTH && max_width > MIN_WIDTH {
            requested.min(30)
        } else {
            requested
        }
    }
}

fn fitted_width(bitrate: u32, requested: u32) -> u32 {
    match bitrate {
        0..400_000 => MIN_WIDTH,
        400_000..600_000 => 640,
        600_000..1_200_000 => 960,
        1_200_000..2_500_000 => 1280,
        2_500_000..6_000_000 => 1920,
        _ => 3840,
    }
    .min(requested)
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

    /// Plays constant motion while the link speed changes, and returns the
    /// longest delay and the final width. The software encoder overspends.
    fn motion(links: &[(f64, u64)]) -> (Duration, u32) {
        let one_way = Duration::from_millis(40);
        let mut now = Instant::now();
        let mut rate = RateController::new(now);
        let (mut link_free_at, mut next_ack) = (now, now);
        let mut arrivals: VecDeque<(Instant, u32, i64)> = VecDeque::new();
        let mut acks: VecDeque<(Instant, u32, i64)> = VecDeque::new();
        let (mut seq, mut width, mut worst) = (0, 0, Duration::ZERO);
        for (link_bps, seconds) in links {
            for _ in 0..seconds * 60 {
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
                    let next = rate.width(1920, now);
                    let (key, floor) = match next {
                        480 => (9_000, 500_000),
                        640 => (11_500, 1_260_000),
                        960 => (16_000, 2_380_000),
                        _ => (30_000, 3_650_000),
                    };
                    let bytes = if next == width {
                        rate.bitrate().max(floor) as usize / 8 / 60
                    } else {
                        key
                    };
                    width = next;
                    seq += 1;
                    rate.on_sent(seq, bytes, now);
                    link_free_at = link_free_at.max(now)
                        + Duration::from_secs_f64(bytes as f64 * 8.0 / link_bps);
                    let arrived = link_free_at + one_way;
                    worst = worst.max(arrived - now);
                    arrivals.push_back((arrived, seq, (arrived - now).as_millis() as i64));
                }
                now += Duration::from_micros(16_667);
            }
        }
        (worst, width)
    }

    #[test]
    fn a_very_slow_link_does_not_build_a_long_backlog() {
        let cold = motion(&[(300_000.0, 15)]);
        let slowed = motion(&[(20_000_000.0, 10), (300_000.0, 20)]);
        println!("{cold:?} {slowed:?}");
        assert!(cold.0 < Duration::from_secs(4), "{cold:?}");
        assert!(slowed.0 < Duration::from_secs(17), "{slowed:?}");
        assert_eq!((cold.1, slowed.1), (480, 480));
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

    #[derive(Clone, Copy, PartialEq)]
    enum Desktop {
        Moving,
        Still,
        Blinking,
    }

    /// Plays 12-second scenes over a slow link with the software encoder's
    /// measured output, and returns when each quiet scene was sharpened and the
    /// width it ended with.
    fn play(
        link_bps: f64,
        one_way: Duration,
        (sharp_key, refinement): (usize, usize),
        scenes: &[Desktop],
    ) -> Vec<(Vec<f64>, u32)> {
        let start = Instant::now();
        let mut now = start;
        let mut rate = RateController::new(now);
        let mut link_free_at = now;
        let mut arrivals: VecDeque<(Instant, u32, i64)> = VecDeque::new();
        let mut acks: VecDeque<(Instant, u32, i64)> = VecDeque::new();
        let (mut next_ack, mut seq, mut refine, mut width) = (now, 0u32, 0u32, 0u32);
        let mut results = Vec::new();
        for scene in scenes {
            let began = now;
            let mut sharpened = Vec::new();
            for tick in 0..720 {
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
                let dirty = match scene {
                    Desktop::Moving => true,
                    Desktop::Still => false,
                    Desktop::Blinking => tick % 30 == 0,
                };
                if dirty {
                    refine = REFINE_FRAMES;
                }
                if rate.may_send(now) {
                    if rate.sharpen_when_quiet(1920, now) {
                        sharpened.push((now - began).as_secs_f64());
                        refine = REFINE_FRAMES;
                    }
                    if refine > 0 {
                        refine -= 1;
                        let next = rate.width(1920, now);
                        let (key, floor) = match next {
                            480 => (9_000, 900_000),
                            640 => (11_500, 1_260_000),
                            960 => (16_000, 2_380_000),
                            _ => (sharp_key, 3_650_000),
                        };
                        let bytes = if next != width {
                            key
                        } else if *scene == Desktop::Moving {
                            rate.bitrate().max(floor) as usize / 8 / 60
                        } else {
                            refinement
                        };
                        width = next;
                        seq += 1;
                        rate.on_sent(seq, bytes, now);
                        link_free_at = link_free_at.max(now)
                            + Duration::from_secs_f64(bytes as f64 * 8.0 / link_bps);
                        let arrived = link_free_at + one_way;
                        arrivals.push_back((arrived, seq, (arrived - now).as_millis() as i64));
                    }
                }
                now += Duration::from_micros(16_667);
            }
            results.push((sharpened, width));
        }
        results
    }

    #[test]
    fn every_quiet_spell_on_a_slow_link_is_sharpened_exactly_once() {
        use Desktop::*;
        for link in [300_000.0, 1_000_000.0] {
            for one_way in [40, 150].map(Duration::from_millis) {
                for (quiet, sizes) in [
                    (Still, (20_500, 400)),
                    (Still, (100_000, 4_000)),
                    (Blinking, (20_500, 400)),
                    (Blinking, (20_500, 745)),
                ] {
                    let scenes = [Moving, quiet, Moving, quiet, Moving, quiet, quiet, quiet];
                    let results = play(link, one_way, sizes, &scenes);
                    let label = format!("{link} {one_way:?} {sizes:?} {results:?}");
                    for (index, (sharpened, width)) in results.iter().enumerate() {
                        match (scenes[index], index) {
                            // The start-up burst may still be draining into the second scene.
                            (Moving, 0) => {}
                            (Moving, _) => assert!(*width < 1280, "{index}: {label}"),
                            (_, 6 | 7) => {
                                assert_eq!((sharpened.len(), *width), (0, 1280), "{label}")
                            }
                            _ => {
                                assert_eq!((sharpened.len(), *width), (1, 1280), "{label}");
                                assert!(index == 1 || sharpened[0] < 9.0, "{label}");
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn a_still_picture_grows_when_the_bitrate_recovered_before_the_hold_ended() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        rate.set_bitrate(300_000.0, start);
        assert_eq!(rate.width(1920, start), 480);
        rate.set_bitrate(4_000_000.0, start + Duration::from_millis(500));
        let still = start + IDLE_RECOVERY;
        assert!(!rate.sharpen_when_quiet(1920, still), "the hold applies");
        let later = start + RESIZE_HOLD;
        assert!(rate.sharpen_when_quiet(1920, later));
        assert_eq!(rate.bitrate(), 4_000_000);
        assert_eq!(rate.width(1920, later), 1920);
        assert!(!rate.sharpen_when_quiet(1920, later + MAX_RESIZE_HOLD));
    }

    #[test]
    fn a_quiet_picture_sent_at_a_low_rate_is_refreshed_once_at_the_same_width() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        assert_eq!(rate.width(1920, start), 1280);
        rate.set_bitrate(300_000.0, start);
        let quiet = start + RESIZE_HOLD;
        assert!(rate.sharpen_when_quiet(1920, quiet));
        assert_eq!(
            (rate.bitrate(), rate.width(1920, quiet)),
            (START_BITRATE, 1280)
        );
        for seq in 0..REFINE_FRAMES {
            rate.on_sent(seq, 400, quiet);
        }
        assert_eq!(rate.bitrate(), 300_000);
        assert!(!rate.sharpen_when_quiet(1920, quiet + MAX_RESIZE_HOLD));
    }

    #[test]
    fn the_frame_rate_changes_only_together_with_the_width() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        let mut last = (rate.width(1920, start), rate.fps(60, 1920));
        assert_eq!(last, (1280, 60));
        let mut seen = vec![last.1];
        for step in 1..=60 {
            // Hovers around the point where the smallest width takes over.
            let bitrate = if step % 2 == 0 { 390_000.0 } else { 410_000.0 };
            let now = start + Duration::from_millis(250) * step;
            rate.set_bitrate(bitrate, now);
            let next = (rate.width(1920, now), rate.fps(60, 1920));
            assert!(next.1 == last.1 || next.0 != last.0);
            seen.push(next.1);
            last = next;
        }
        assert!(seen.contains(&30));
        assert_eq!((rate.width(480, start), rate.fps(60, 480)), (480, 60));
    }

    #[test]
    fn light_updates_after_congestion_do_not_keep_the_picture_blurred() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        rate.set_bitrate(500_000.0, start);
        assert_eq!(rate.width(1920, start), 640);
        rate.back_off(0.8, start + Duration::from_millis(50));
        // 200 kbps: well below half of the bitrate, above half of the lowest one.
        let sharpened = (1..=80).any(|seq| {
            let now = start + Duration::from_millis(100) * seq;
            rate.on_sent(seq, 2_500, now);
            rate.on_ack(seq, 20, now);
            rate.sharpen_when_quiet(1920, now)
        });
        assert!(sharpened);
    }

    #[test]
    fn a_sharpened_picture_shrinks_soon_after_the_link_slows_down_during_motion() {
        let start = Instant::now();
        let mut rate = RateController::new(start);
        rate.set_bitrate(300_000.0, start);
        assert_eq!(rate.width(1920, start), 480);
        rate.set_bitrate(4_000_000.0, start);
        let mut now = start + RESIZE_HOLD;
        assert!(rate.sharpen_when_quiet(1920, now));
        for seq in 0..REFINE_FRAMES {
            rate.on_sent(seq, 400, now);
            rate.on_ack(seq, 20, now);
        }
        // Three pictures of 10 kB a second is all the slower link lets through.
        for seq in 0..9 {
            now += Duration::from_millis(333);
            rate.on_sent(100 + seq, 10_000, now);
            rate.on_ack(100 + seq, 500, now);
            rate.width(1920, now);
        }
        assert!(rate.width(1920, now) < 1920, "{}", rate.bitrate());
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
