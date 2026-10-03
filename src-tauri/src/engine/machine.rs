//! Per-macro trigger state machine. Pure logic: feed it key down/up events and
//! deadline expiries, get back what to run. Timing comes from the caller so it
//! can be tested without sleeping.

use std::time::{Duration, Instant};

use crate::config::{Macro, Mode};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Actions,
    Tap,
    Hold,
    DoubleTap,
    Release,
}

impl Part {
    pub fn label(self) -> &'static str {
        match self {
            Part::Actions => "actions",
            Part::Tap => "tap",
            Part::Hold => "hold",
            Part::DoubleTap => "double_tap",
            Part::Release => "release",
        }
    }

    pub fn parse(s: &str) -> Option<Part> {
        Some(match s {
            "actions" => Part::Actions,
            "tap" => Part::Tap,
            "hold" => Part::Hold,
            "double_tap" => Part::DoubleTap,
            "release" => Part::Release,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    /// Run a part once.
    Run(Part),
    /// Run a part repeatedly until [`Effect::StopLoop`].
    StartLoop(Part),
    StopLoop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Idle,
    /// tap_hold: down, waiting to see if it becomes a hold.
    Pressed,
    /// tap_hold: hold fired, waiting for release.
    Holding,
    /// tap_hold: released once, waiting for a possible second tap.
    WaitSecond,
    /// tap_hold: double tap fired, waiting for release.
    SecondDown,
    /// while_held: looping until release.
    Looping,
}

pub struct Machine {
    mode: Mode,
    hold: Option<Duration>,
    double_tap: Option<Duration>,
    hold_repeat: bool,
    state: State,
    deadline: Option<Instant>,
    /// toggle: whether the loop is currently on.
    toggled_on: bool,
}

impl Machine {
    pub fn new(m: &Macro) -> Self {
        Self {
            mode: m.mode,
            // Without hold actions there's nothing to wait for: every press is a tap.
            hold: (!m.hold.is_empty()).then(|| Duration::from_millis(m.hold_ms as u64)),
            double_tap: (!m.double_tap.is_empty()).then(|| Duration::from_millis(m.double_tap_ms as u64)),
            hold_repeat: m.hold_repeat,
            state: State::Idle,
            deadline: None,
            toggled_on: false,
        }
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.deadline
    }

    pub fn on_down(&mut self, now: Instant) -> Vec<Effect> {
        match self.mode {
            Mode::Press => vec![Effect::Run(Part::Actions)],
            Mode::WhileHeld => {
                if self.state == State::Looping {
                    return vec![];
                }
                self.state = State::Looping;
                vec![Effect::StartLoop(Part::Actions)]
            }
            Mode::Toggle => {
                self.toggled_on = !self.toggled_on;
                if self.toggled_on {
                    vec![Effect::StartLoop(Part::Actions)]
                } else {
                    vec![Effect::StopLoop]
                }
            }
            Mode::TapHold => match self.state {
                State::Idle => {
                    self.state = State::Pressed;
                    self.deadline = self.hold.map(|h| now + h);
                    vec![]
                }
                State::WaitSecond => {
                    self.state = State::SecondDown;
                    self.deadline = None;
                    vec![Effect::Run(Part::DoubleTap)]
                }
                _ => vec![],
            },
        }
    }

    pub fn on_up(&mut self, now: Instant) -> Vec<Effect> {
        match self.mode {
            Mode::Press | Mode::Toggle => vec![],
            Mode::WhileHeld => {
                if self.state != State::Looping {
                    return vec![];
                }
                self.state = State::Idle;
                vec![Effect::StopLoop]
            }
            Mode::TapHold => match self.state {
                State::Pressed => {
                    if let Some(window) = self.double_tap {
                        self.state = State::WaitSecond;
                        self.deadline = Some(now + window);
                        vec![]
                    } else {
                        self.reset();
                        vec![Effect::Run(Part::Tap)]
                    }
                }
                State::Holding => {
                    self.reset();
                    if self.hold_repeat {
                        vec![Effect::StopLoop, Effect::Run(Part::Release)]
                    } else {
                        vec![Effect::Run(Part::Release)]
                    }
                }
                State::SecondDown => {
                    self.reset();
                    vec![]
                }
                _ => vec![],
            },
        }
    }

    /// Call when `now >= deadline()`.
    pub fn on_deadline(&mut self, now: Instant) -> Vec<Effect> {
        match self.deadline {
            Some(d) if now >= d => {}
            _ => return vec![],
        }
        self.deadline = None;
        match self.state {
            State::Pressed => {
                self.state = State::Holding;
                if self.hold_repeat {
                    vec![Effect::StartLoop(Part::Hold)]
                } else {
                    vec![Effect::Run(Part::Hold)]
                }
            }
            State::WaitSecond => {
                self.reset();
                vec![Effect::Run(Part::Tap)]
            }
            _ => vec![],
        }
    }

    /// A loop stopped on its own (error, or stopped from outside).
    pub fn loop_ended(&mut self) {
        if self.mode == Mode::Toggle {
            self.toggled_on = false;
        }
    }

    fn reset(&mut self) {
        self.state = State::Idle;
        self.deadline = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Action;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    fn tap_hold(double: bool, repeat: bool) -> Machine {
        let act = vec![Action::Delay { ms: 1 }];
        Machine::new(&Macro {
            mode: Mode::TapHold,
            tap: act.clone(),
            hold: act.clone(),
            double_tap: if double { act.clone() } else { vec![] },
            hold_ms: 200,
            double_tap_ms: 250,
            hold_repeat: repeat,
            ..Macro::default()
        })
    }

    #[test]
    fn quick_release_is_a_tap() {
        let t = Instant::now();
        let mut m = tap_hold(false, false);
        assert!(m.on_down(t).is_empty());
        assert_eq!(m.deadline(), Some(t + ms(200)));
        assert_eq!(m.on_up(t + ms(80)), vec![Effect::Run(Part::Tap)]);
        assert_eq!(m.deadline(), None);
    }

    #[test]
    fn hold_fires_at_threshold_while_still_down() {
        let t = Instant::now();
        let mut m = tap_hold(false, false);
        m.on_down(t);
        assert!(m.on_deadline(t + ms(199)).is_empty(), "must not fire early");
        assert_eq!(m.on_deadline(t + ms(200)), vec![Effect::Run(Part::Hold)]);
        // Releasing after a hold never produces a tap.
        assert_eq!(m.on_up(t + ms(900)), vec![Effect::Run(Part::Release)]);
    }

    #[test]
    fn repeating_hold_loops_until_release() {
        let t = Instant::now();
        let mut m = tap_hold(false, true);
        m.on_down(t);
        assert_eq!(m.on_deadline(t + ms(200)), vec![Effect::StartLoop(Part::Hold)]);
        assert_eq!(m.on_up(t + ms(500)), vec![Effect::StopLoop, Effect::Run(Part::Release)]);
    }

    #[test]
    fn double_tap_and_delayed_single_tap() {
        let t = Instant::now();
        let mut m = tap_hold(true, false);
        m.on_down(t);
        assert!(m.on_up(t + ms(50)).is_empty(), "waits for a second tap");
        assert_eq!(m.on_down(t + ms(120)), vec![Effect::Run(Part::DoubleTap)]);
        assert!(m.on_up(t + ms(160)).is_empty());

        m.on_down(t + ms(1000));
        m.on_up(t + ms(1050));
        assert_eq!(m.deadline(), Some(t + ms(1300)));
        assert_eq!(m.on_deadline(t + ms(1300)), vec![Effect::Run(Part::Tap)]);
    }

    #[test]
    fn no_hold_actions_means_no_hold_timer() {
        let t = Instant::now();
        let mut m =
            Machine::new(&Macro { mode: Mode::TapHold, tap: vec![Action::Delay { ms: 1 }], ..Macro::default() });
        m.on_down(t);
        assert_eq!(m.deadline(), None);
        assert_eq!(m.on_up(t + ms(5000)), vec![Effect::Run(Part::Tap)]);
    }

    #[test]
    fn while_held_and_toggle() {
        let t = Instant::now();
        let mut held = Machine::new(&Macro { mode: Mode::WhileHeld, ..Macro::default() });
        assert_eq!(held.on_down(t), vec![Effect::StartLoop(Part::Actions)]);
        assert!(held.on_down(t).is_empty(), "autorepeat ignored");
        assert_eq!(held.on_up(t), vec![Effect::StopLoop]);

        let mut toggle = Machine::new(&Macro { mode: Mode::Toggle, ..Macro::default() });
        assert_eq!(toggle.on_down(t), vec![Effect::StartLoop(Part::Actions)]);
        assert!(toggle.on_up(t).is_empty());
        assert_eq!(toggle.on_down(t), vec![Effect::StopLoop]);
        toggle.on_down(t);
        toggle.loop_ended();
        assert_eq!(toggle.on_down(t), vec![Effect::StartLoop(Part::Actions)], "restarts after loop died");
    }
}
