//! Global shortcuts (T-347, S5): the commands that work anywhere on the Mac, bound from the
//! `shortcuts.*` settings. In-window shortcuts live in the web view; Rust only owns the keys the
//! system must deliver while another app is in front.
//!
//! A binding is the settings string as the web registry writes it, e.g. "Control+Alt+KeyO";
//! the global-hotkey parser reads it as it is. "" turns a command off.
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri_plugin_global_shortcut::Shortcut;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    ToggleDashboard,
    Summon,
    NextApproval,
    /// Held: listening while down, transcribing on release (S7v).
    PushToTalk,
}

/// Global commands that ship now: setting id, default binding, action. The web registry holds the
/// same defaults (`web/shortcuts-core.js`).
pub const COMMANDS: &[(&str, &str, Action)] = &[
    ("shortcuts.toggleDashboard", "Control+Alt+KeyO", Action::ToggleDashboard),
    ("shortcuts.summon", "Control+Alt+KeyK", Action::Summon),
    ("shortcuts.nextApproval", "", Action::NextApproval),
    ("shortcuts.pushToTalk", "Control+Alt+KeyV", Action::PushToTalk),
];

pub const DASHBOARD_ID: &str = "shortcuts.toggleDashboard";

/// Parses a binding. A command needs Control, Option or Command: Shift alone types a capital.
pub fn parse(binding: &str) -> Result<Shortcut, String> {
    if !binding.split('+').any(|p| matches!(p, "Control" | "Alt" | "Command")) {
        return Err("needs Control, Option or Command".into());
    }
    binding.parse::<Shortcut>().map_err(|e| e.to_string())
}

/// The binding a command should have: the default when unset or unusable, None when off.
pub fn wanted(values: &Map<String, Value>, id: &str, default: &str) -> Option<String> {
    let binding = match values.get(id) {
        None => default,
        Some(Value::String(s)) if s.is_empty() => return None,
        Some(Value::String(s)) if parse(s).is_ok() => s.as_str(),
        Some(_) => default,
    };
    (!binding.is_empty()).then(|| binding.to_string())
}

/// What registers keys with the system. A trait so the tests can use a fake.
pub trait Registrar {
    fn register(&self, shortcut: Shortcut) -> Result<(), String>;
    fn unregister(&self, shortcut: Shortcut) -> Result<(), String>;
}

#[derive(Clone)]
struct Active {
    id: &'static str,
    action: Action,
    shortcut: Shortcut,
    binding: String,
}

#[derive(Default)]
struct Inner {
    active: Vec<Active>,
    /// Setting id -> why its keys could not be registered.
    failed: BTreeMap<String, String>,
    /// While the Settings recorder listens, every global key is released so it can record them.
    paused: bool,
}

#[derive(Default)]
pub struct Bindings {
    inner: Mutex<Inner>,
}

impl Bindings {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Makes the registered keys match `values`. A binding the system refuses keeps the command's
    /// previous keys and is recorded in `failed`. Returns the failures of this call.
    pub fn sync(&self, reg: &dyn Registrar, values: &Map<String, Value>) -> BTreeMap<String, String> {
        let mut inner = self.lock();
        if inner.paused {
            resume(&mut inner, reg);
        }
        let mut failures = BTreeMap::new();
        for &(id, default, action) in COMMANDS {
            let want = wanted(values, id, default);
            let old = inner.active.iter().position(|a| a.id == id);
            let old_binding = old.map(|i| inner.active[i].binding.clone());
            if want == old_binding {
                continue;
            }
            let previous = old.map(|i| inner.active.remove(i));
            if let Some(p) = &previous {
                let _ = reg.unregister(p.shortcut);
            }
            let Some(binding) = want else {
                inner.failed.remove(id);
                continue;
            };
            match parse(&binding).and_then(|s| reg.register(s).map(|()| s)) {
                Ok(shortcut) => {
                    inner.active.push(Active { id, action, shortcut, binding });
                    inner.failed.remove(id);
                }
                Err(error) => {
                    // Put the old keys back so the command keeps working.
                    if let Some(p) = previous {
                        if reg.register(p.shortcut).is_ok() {
                            inner.active.push(p);
                        }
                    }
                    inner.failed.insert(id.to_string(), error.clone());
                    failures.insert(id.to_string(), error);
                }
            }
        }
        failures
    }

    /// Releases (true) or takes back (false) every global key, for the Settings recorder.
    pub fn set_paused(&self, reg: &dyn Registrar, paused: bool) {
        let mut inner = self.lock();
        if paused && !inner.paused {
            for a in &inner.active {
                let _ = reg.unregister(a.shortcut);
            }
            inner.paused = true;
        } else if !paused && inner.paused {
            resume(&mut inner, reg);
        }
    }

    pub fn action_for(&self, shortcut: &Shortcut) -> Option<Action> {
        let inner = self.lock();
        inner.active.iter().find(|a| &a.shortcut == shortcut).map(|a| a.action)
    }

    pub fn is_active(&self, id: &str) -> bool {
        let inner = self.lock();
        !inner.paused && inner.active.iter().any(|a| a.id == id)
    }

    /// For the panel: which bindings are live and which the system refused.
    pub fn snapshot(&self) -> Value {
        let inner = self.lock();
        let active: Map<String, Value> = inner
            .active
            .iter()
            .map(|a| (a.id.to_string(), Value::String(a.binding.clone())))
            .collect();
        serde_json::json!({ "active": active, "failed": inner.failed, "paused": inner.paused })
    }
}

fn resume(inner: &mut Inner, reg: &dyn Registrar) {
    inner.paused = false;
    let mut kept = Vec::new();
    for a in inner.active.drain(..) {
        match reg.register(a.shortcut) {
            Ok(()) => kept.push(a),
            Err(error) => {
                inner.failed.insert(a.id.to_string(), error);
            }
        }
    }
    inner.active = kept;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::BTreeSet;

    /// Holds registered shortcut ids; `taken` ones are refused as if another app had them.
    #[derive(Default)]
    struct Fake {
        held: RefCell<BTreeSet<u32>>,
        taken: BTreeSet<u32>,
    }
    impl Registrar for Fake {
        fn register(&self, s: Shortcut) -> Result<(), String> {
            if self.taken.contains(&s.id()) || !self.held.borrow_mut().insert(s.id()) {
                return Err("taken".into());
            }
            Ok(())
        }
        fn unregister(&self, s: Shortcut) -> Result<(), String> {
            self.held.borrow_mut().remove(&s.id());
            Ok(())
        }
    }
    const SUMMON: &str = "Control+Alt+KeyK";
    const TALK: &str = "Control+Alt+KeyV";
    fn id(binding: &str) -> u32 {
        parse(binding).unwrap().id()
    }
    fn values(pairs: &[(&str, &str)]) -> Map<String, Value> {
        pairs.iter().map(|(k, v)| (k.to_string(), Value::String(v.to_string()))).collect()
    }

    #[test]
    fn the_web_binding_format_parses() {
        for b in ["Control+Alt+KeyO", "Command+Comma", "Control+Alt+Shift+Command+F5", "Alt+Space"] {
            assert!(parse(b).is_ok(), "{b}");
        }
        assert!(parse("Shift+KeyA").is_err());
        assert!(parse("KeyA").is_err());
        assert!(parse("Control+Nope").is_err());
    }

    #[test]
    fn wanted_reads_default_off_and_bad_values() {
        let d = "Control+Alt+KeyO";
        assert_eq!(wanted(&Map::new(), DASHBOARD_ID, d).as_deref(), Some(d));
        assert_eq!(wanted(&values(&[(DASHBOARD_ID, "")]), DASHBOARD_ID, d), None);
        assert_eq!(wanted(&values(&[(DASHBOARD_ID, "Shift+KeyA")]), DASHBOARD_ID, d).as_deref(), Some(d));
        let mut v = Map::new();
        v.insert(DASHBOARD_ID.into(), Value::Bool(true));
        assert_eq!(wanted(&v, DASHBOARD_ID, d).as_deref(), Some(d));
        assert_eq!(
            wanted(&values(&[(DASHBOARD_ID, "Command+F2")]), DASHBOARD_ID, d).as_deref(),
            Some("Command+F2")
        );
    }

    #[test]
    fn sync_registers_rebinds_and_turns_off() {
        let fake = Fake::default();
        let b = Bindings::default();
        assert!(b.sync(&fake, &Map::new()).is_empty());
        assert!(fake.held.borrow().contains(&id("Control+Alt+KeyO")));
        assert_eq!(b.action_for(&parse("Control+Alt+KeyO").unwrap()), Some(Action::ToggleDashboard));

        assert!(b.sync(&fake, &values(&[(DASHBOARD_ID, "Command+F2")])).is_empty());
        assert_eq!(*fake.held.borrow(), BTreeSet::from([id("Command+F2"), id(SUMMON), id(TALK)]));
        assert_eq!(b.action_for(&parse("Control+Alt+KeyO").unwrap()), None);

        assert!(b.sync(&fake, &values(&[(DASHBOARD_ID, "")])).is_empty());
        assert_eq!(*fake.held.borrow(), BTreeSet::from([id(SUMMON), id(TALK)]));
        assert!(!b.is_active(DASHBOARD_ID));
    }

    #[test]
    fn a_refused_binding_keeps_the_old_keys() {
        let fake = Fake { taken: BTreeSet::from([id("Command+F2")]), ..Fake::default() };
        let b = Bindings::default();
        b.sync(&fake, &Map::new());
        let failed = b.sync(&fake, &values(&[(DASHBOARD_ID, "Command+F2")]));
        assert_eq!(failed.keys().collect::<Vec<_>>(), [DASHBOARD_ID]);
        assert_eq!(*fake.held.borrow(), BTreeSet::from([id("Control+Alt+KeyO"), id(SUMMON), id(TALK)]));
        assert!(b.is_active(DASHBOARD_ID));
        assert_eq!(b.snapshot()["failed"][DASHBOARD_ID], "taken");
        // A later good binding clears the failure.
        assert!(b.sync(&fake, &values(&[(DASHBOARD_ID, "Command+F3")])).is_empty());
        assert_eq!(b.snapshot()["failed"], serde_json::json!({}));
    }

    #[test]
    fn the_recorder_pause_releases_and_restores() {
        let fake = Fake::default();
        let b = Bindings::default();
        b.sync(&fake, &Map::new());
        b.set_paused(&fake, true);
        assert!(fake.held.borrow().is_empty());
        assert!(!b.is_active(DASHBOARD_ID));
        b.set_paused(&fake, false);
        assert_eq!(*fake.held.borrow(), BTreeSet::from([id("Control+Alt+KeyO"), id(SUMMON), id(TALK)]));
        // A save while paused resumes first, then applies the new keys.
        b.set_paused(&fake, true);
        b.sync(&fake, &values(&[(DASHBOARD_ID, "Command+F4")]));
        assert_eq!(*fake.held.borrow(), BTreeSet::from([id("Command+F4"), id(SUMMON), id(TALK)]));
    }

    #[test]
    fn summon_is_on_and_next_approval_is_off_by_default() {
        let fake = Fake::default();
        let b = Bindings::default();
        b.sync(&fake, &Map::new());
        assert_eq!(b.action_for(&parse(SUMMON).unwrap()), Some(Action::Summon));
        assert!(!b.is_active("shortcuts.nextApproval"));
        b.sync(&fake, &values(&[("shortcuts.nextApproval", "Control+Alt+KeyJ")]));
        assert_eq!(
            b.action_for(&parse("Control+Alt+KeyJ").unwrap()),
            Some(Action::NextApproval)
        );
    }
}
