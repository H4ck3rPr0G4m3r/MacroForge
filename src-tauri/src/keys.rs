//! Key names, virtual-key codes and chord parsing.
//!
//! Every key the app understands is identified by a [`KeyId`]: the Windows
//! virtual-key code, except for keys that share a VK and are only told apart
//! by the "extended" flag (currently just Numpad Enter), which get a synthetic
//! id above 0xFF. Config files use the human-readable names in [`KEYS`].

use serde::Serialize;

/// Virtual-key code, or a synthetic id for keys Windows does not give their own VK.
pub type KeyId = u16;

pub const NUMPAD_ENTER: KeyId = 0x100 | 0x0D;

pub const MOD_CTRL: u8 = 1;
pub const MOD_SHIFT: u8 = 2;
pub const MOD_ALT: u8 = 4;
pub const MOD_WIN: u8 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyGroup {
    Letter,
    Digit,
    Function,
    Navigation,
    Editing,
    Modifier,
    Numpad,
    Symbol,
    Media,
    Mouse,
}

pub struct KeyDef {
    pub name: &'static str,
    pub id: KeyId,
    /// Needs KEYEVENTF_EXTENDEDKEY when injected.
    pub extended: bool,
    pub group: KeyGroup,
    /// Extra accepted spellings (matched case-insensitively).
    pub aliases: &'static [&'static str],
}

macro_rules! k {
    ($name:literal, $id:expr, $group:ident) => {
        KeyDef { name: $name, id: $id, extended: false, group: KeyGroup::$group, aliases: &[] }
    };
    ($name:literal, $id:expr, $group:ident, ext) => {
        KeyDef { name: $name, id: $id, extended: true, group: KeyGroup::$group, aliases: &[] }
    };
    ($name:literal, $id:expr, $group:ident, [$($alias:literal),*]) => {
        KeyDef { name: $name, id: $id, extended: false, group: KeyGroup::$group, aliases: &[$($alias),*] }
    };
    ($name:literal, $id:expr, $group:ident, ext, [$($alias:literal),*]) => {
        KeyDef { name: $name, id: $id, extended: true, group: KeyGroup::$group, aliases: &[$($alias),*] }
    };
}

#[rustfmt::skip]
pub static KEYS: &[KeyDef] = &[
    k!("A", 0x41, Letter), k!("B", 0x42, Letter), k!("C", 0x43, Letter), k!("D", 0x44, Letter),
    k!("E", 0x45, Letter), k!("F", 0x46, Letter), k!("G", 0x47, Letter), k!("H", 0x48, Letter),
    k!("I", 0x49, Letter), k!("J", 0x4A, Letter), k!("K", 0x4B, Letter), k!("L", 0x4C, Letter),
    k!("M", 0x4D, Letter), k!("N", 0x4E, Letter), k!("O", 0x4F, Letter), k!("P", 0x50, Letter),
    k!("Q", 0x51, Letter), k!("R", 0x52, Letter), k!("S", 0x53, Letter), k!("T", 0x54, Letter),
    k!("U", 0x55, Letter), k!("V", 0x56, Letter), k!("W", 0x57, Letter), k!("X", 0x58, Letter),
    k!("Y", 0x59, Letter), k!("Z", 0x5A, Letter),

    k!("0", 0x30, Digit), k!("1", 0x31, Digit), k!("2", 0x32, Digit), k!("3", 0x33, Digit),
    k!("4", 0x34, Digit), k!("5", 0x35, Digit), k!("6", 0x36, Digit), k!("7", 0x37, Digit),
    k!("8", 0x38, Digit), k!("9", 0x39, Digit),

    k!("F1", 0x70, Function), k!("F2", 0x71, Function), k!("F3", 0x72, Function),
    k!("F4", 0x73, Function), k!("F5", 0x74, Function), k!("F6", 0x75, Function),
    k!("F7", 0x76, Function), k!("F8", 0x77, Function), k!("F9", 0x78, Function),
    k!("F10", 0x79, Function), k!("F11", 0x7A, Function), k!("F12", 0x7B, Function),
    k!("F13", 0x7C, Function), k!("F14", 0x7D, Function), k!("F15", 0x7E, Function),
    k!("F16", 0x7F, Function), k!("F17", 0x80, Function), k!("F18", 0x81, Function),
    k!("F19", 0x82, Function), k!("F20", 0x83, Function), k!("F21", 0x84, Function),
    k!("F22", 0x85, Function), k!("F23", 0x86, Function), k!("F24", 0x87, Function),

    k!("Up", 0x26, Navigation, ext, ["ArrowUp", "UpArrow"]),
    k!("Down", 0x28, Navigation, ext, ["ArrowDown", "DownArrow"]),
    k!("Left", 0x25, Navigation, ext, ["ArrowLeft", "LeftArrow"]),
    k!("Right", 0x27, Navigation, ext, ["ArrowRight", "RightArrow"]),
    k!("Home", 0x24, Navigation, ext),
    k!("End", 0x23, Navigation, ext),
    k!("PageUp", 0x21, Navigation, ext, ["PgUp"]),
    k!("PageDown", 0x22, Navigation, ext, ["PgDn"]),

    k!("Escape", 0x1B, Editing, ["Esc"]),
    k!("Enter", 0x0D, Editing, ["Return"]),
    k!("Space", 0x20, Editing, ["Spacebar"]),
    k!("Tab", 0x09, Editing),
    k!("Backspace", 0x08, Editing, ["Back"]),
    k!("Delete", 0x2E, Editing, ext, ["Del"]),
    k!("Insert", 0x2D, Editing, ext, ["Ins"]),
    k!("CapsLock", 0x14, Editing, ["Caps"]),
    k!("PrintScreen", 0x2C, Editing, ext, ["PrtSc", "PrintScr"]),
    k!("ScrollLock", 0x91, Editing),
    k!("Pause", 0x13, Editing, ["Break"]),
    k!("Menu", 0x5D, Editing, ext, ["Apps", "ContextMenu"]),

    k!("LCtrl", 0xA2, Modifier, ["LeftCtrl", "LControl"]),
    k!("RCtrl", 0xA3, Modifier, ext, ["RightCtrl", "RControl"]),
    k!("LShift", 0xA0, Modifier, ["LeftShift"]),
    k!("RShift", 0xA1, Modifier, ["RightShift"]),
    k!("LAlt", 0xA4, Modifier, ["LeftAlt"]),
    k!("RAlt", 0xA5, Modifier, ext, ["RightAlt", "AltGr"]),
    k!("LWin", 0x5B, Modifier, ext, ["LeftWin"]),
    k!("RWin", 0x5C, Modifier, ext, ["RightWin"]),

    k!("Numpad0", 0x60, Numpad, ["Num0"]), k!("Numpad1", 0x61, Numpad, ["Num1"]),
    k!("Numpad2", 0x62, Numpad, ["Num2"]), k!("Numpad3", 0x63, Numpad, ["Num3"]),
    k!("Numpad4", 0x64, Numpad, ["Num4"]), k!("Numpad5", 0x65, Numpad, ["Num5"]),
    k!("Numpad6", 0x66, Numpad, ["Num6"]), k!("Numpad7", 0x67, Numpad, ["Num7"]),
    k!("Numpad8", 0x68, Numpad, ["Num8"]), k!("Numpad9", 0x69, Numpad, ["Num9"]),
    k!("NumpadMultiply", 0x6A, Numpad, ["NumpadStar", "Multiply"]),
    k!("NumpadAdd", 0x6B, Numpad, ["NumpadPlus", "Add"]),
    k!("NumpadSubtract", 0x6D, Numpad, ["NumpadMinus", "Subtract"]),
    k!("NumpadDecimal", 0x6E, Numpad, ["NumpadDot", "Decimal"]),
    k!("NumpadDivide", 0x6F, Numpad, ext, ["NumpadSlash", "Divide"]),
    k!("NumpadEnter", NUMPAD_ENTER, Numpad, ext),
    k!("NumLock", 0x90, Numpad, ext),

    // Symbol keys are named after their position on a US layout.
    k!("Backquote", 0xC0, Symbol, ["Grave", "Tilde", "`"]),
    k!("Minus", 0xBD, Symbol, ["-", "Dash"]),
    k!("Equals", 0xBB, Symbol, ["=", "Equal"]),
    k!("LeftBracket", 0xDB, Symbol, ["["]),
    k!("RightBracket", 0xDD, Symbol, ["]"]),
    k!("Backslash", 0xDC, Symbol, ["\\"]),
    k!("Semicolon", 0xBA, Symbol, [";"]),
    k!("Quote", 0xDE, Symbol, ["'", "Apostrophe"]),
    k!("Comma", 0xBC, Symbol, [","]),
    k!("Period", 0xBE, Symbol, [".", "Dot"]),
    k!("Slash", 0xBF, Symbol, ["/"]),
    k!("IntlBackslash", 0xE2, Symbol, ["Oem102"]),

    k!("VolumeMute", 0xAD, Media, ext, ["Mute"]),
    k!("VolumeDown", 0xAE, Media, ext),
    k!("VolumeUp", 0xAF, Media, ext),
    k!("MediaNext", 0xB0, Media, ext, ["NextTrack"]),
    k!("MediaPrev", 0xB1, Media, ext, ["PrevTrack", "MediaPrevious"]),
    k!("MediaStop", 0xB2, Media, ext),
    k!("MediaPlayPause", 0xB3, Media, ext, ["PlayPause"]),

    k!("MouseLeft", 0x01, Mouse, ["LButton", "LeftClick"]),
    k!("MouseRight", 0x02, Mouse, ["RButton", "RightClick"]),
    k!("MouseMiddle", 0x04, Mouse, ["MButton", "Mouse3", "MiddleClick"]),
    k!("Mouse4", 0x05, Mouse, ["XButton1", "MouseBack"]),
    k!("Mouse5", 0x06, Mouse, ["XButton2", "MouseForward"]),
];

pub fn def(id: KeyId) -> Option<&'static KeyDef> {
    KEYS.iter().find(|k| k.id == id)
}

/// Canonical name for a key id; unknown keys round-trip as `VK<code>`.
pub fn name(id: KeyId) -> String {
    match def(id) {
        Some(d) => d.name.to_string(),
        None => format!("VK{id}"),
    }
}

pub fn is_mouse(id: KeyId) -> bool {
    matches!(id, 0x01 | 0x02 | 0x04 | 0x05 | 0x06)
}

/// Which chord modifier bit a physical key contributes, if any.
pub fn modifier_bit(id: KeyId) -> u8 {
    match id {
        0xA2 | 0xA3 | 0x11 => MOD_CTRL,
        0xA0 | 0xA1 | 0x10 => MOD_SHIFT,
        0xA4 | 0xA5 | 0x12 => MOD_ALT,
        0x5B | 0x5C => MOD_WIN,
        _ => 0,
    }
}

fn generic_modifier(token: &str) -> Option<u8> {
    match token.to_ascii_lowercase().as_str() {
        "ctrl" | "control" => Some(MOD_CTRL),
        "shift" => Some(MOD_SHIFT),
        "alt" => Some(MOD_ALT),
        "win" | "windows" | "meta" | "super" | "cmd" => Some(MOD_WIN),
        _ => None,
    }
}

/// Parse a single key name (no `+`).
pub fn parse_key(token: &str) -> Option<KeyId> {
    let token = token.trim();
    if token.is_empty() {
        return None;
    }
    for k in KEYS {
        if k.name.eq_ignore_ascii_case(token) || k.aliases.iter().any(|a| a.eq_ignore_ascii_case(token)) {
            return Some(k.id);
        }
    }
    // Raw virtual-key escape hatch: VK123 / VK0x7B
    let lower = token.to_ascii_lowercase();
    let raw = lower.strip_prefix("vk")?;
    let code = match raw.strip_prefix("0x") {
        Some(hex) => u16::from_str_radix(hex, 16).ok()?,
        None => raw.parse().ok()?,
    };
    (1..=0xFE).contains(&code).then_some(code)
}

/// A key plus required modifiers, e.g. `Ctrl+Shift+F8`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Chord {
    pub mods: u8,
    pub key: KeyId,
}

impl Chord {
    pub fn parse(input: &str) -> Result<Chord, String> {
        let input = input.trim();
        if input.is_empty() {
            return Err("no key set".into());
        }
        let parts: Vec<&str> = input.split('+').map(str::trim).collect();
        if parts.iter().any(|p| p.is_empty()) {
            return Err(format!("\"{input}\" has an empty part; write chords like Ctrl+Shift+F8"));
        }
        let (last, prefix) = parts.split_last().expect("split always yields one part");
        let mut mods = 0u8;
        for p in prefix {
            match generic_modifier(p) {
                Some(bit) => mods |= bit,
                None => {
                    return Err(format!(
                        "\"{p}\" is not a modifier; only Ctrl, Shift, Alt and Win can come before the last key"
                    ))
                }
            }
        }
        let key = match parse_key(last) {
            Some(k) => k,
            None => match generic_modifier(last) {
                // A bare "Ctrl" as the main key means the left one.
                Some(MOD_CTRL) => 0xA2,
                Some(MOD_SHIFT) => 0xA0,
                Some(MOD_ALT) => 0xA4,
                Some(_) => 0x5B,
                None => return Err(format!("unknown key \"{last}\"")),
            },
        };
        // A modifier key used as the main key doesn't also count as its own modifier.
        mods &= !modifier_bit(key);
        Ok(Chord { mods, key })
    }

    pub fn to_string_canonical(self) -> String {
        let mut out = String::new();
        for (bit, label) in [(MOD_CTRL, "Ctrl"), (MOD_SHIFT, "Shift"), (MOD_ALT, "Alt"), (MOD_WIN, "Win")] {
            if self.mods & bit != 0 {
                out.push_str(label);
                out.push('+');
            }
        }
        out.push_str(&name(self.key));
        out
    }
}

/// Catalog entry sent to the UI (key picker and AI prompt).
#[derive(Serialize)]
pub struct KeyInfo {
    pub name: &'static str,
    pub group: KeyGroup,
    pub aliases: &'static [&'static str],
}

pub fn catalog() -> Vec<KeyInfo> {
    KEYS.iter().map(|k| KeyInfo { name: k.name, group: k.group, aliases: k.aliases }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_names_and_aliases_case_insensitively() {
        assert_eq!(parse_key("f8"), Some(0x77));
        assert_eq!(parse_key("ESC"), Some(0x1B));
        assert_eq!(parse_key("xbutton2"), Some(0x06));
        assert_eq!(parse_key("NumpadEnter"), Some(NUMPAD_ENTER));
        assert_eq!(parse_key("VK0x7B"), Some(0x7B));
        assert_eq!(parse_key("vk65"), Some(0x41));
        assert_eq!(parse_key("nope"), None);
        assert_eq!(parse_key("VK0"), None);
    }

    #[test]
    fn parses_chords() {
        let c = Chord::parse("ctrl + shift + f8").unwrap();
        assert_eq!(c, Chord { mods: MOD_CTRL | MOD_SHIFT, key: 0x77 });
        assert_eq!(c.to_string_canonical(), "Ctrl+Shift+F8");
        assert_eq!(Chord::parse("Mouse5").unwrap().to_string_canonical(), "Mouse5");
        assert_eq!(Chord::parse("Ctrl").unwrap().key, 0xA2);
        // A modifier as the main key drops its own bit.
        assert_eq!(Chord::parse("Ctrl+LCtrl").unwrap().mods, 0);
    }

    #[test]
    fn rejects_bad_chords() {
        assert!(Chord::parse("").is_err());
        assert!(Chord::parse("Ctrl+").is_err());
        assert!(Chord::parse("A+B").unwrap_err().contains("not a modifier"));
        assert!(Chord::parse("Ctrl+Foo").unwrap_err().contains("unknown key"));
    }

    #[test]
    fn names_are_unique() {
        let mut seen = std::collections::HashSet::new();
        for k in KEYS {
            assert!(seen.insert(k.name.to_ascii_lowercase()), "duplicate {}", k.name);
            for a in k.aliases {
                assert!(seen.insert(a.to_ascii_lowercase()), "duplicate alias {a}");
            }
        }
    }

    #[test]
    fn every_key_round_trips() {
        for k in KEYS {
            assert_eq!(parse_key(&name(k.id)), Some(k.id));
        }
    }
}
