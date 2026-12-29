//! The desktop app's shortcuts, as menu accelerators: the browser-style tab keys, and the single-key
//! commands of the command palette (Show All Commands, Quick Open, Toggle Sidebar, Split Right, Settings).
//! A command that is a chord (Close All Tabs, Keyboard Shortcuts) is a menu item with no accelerator:
//! the menu toolkit has no chords, and the page's dispatcher owns them.
//!
//! The dashboard binds these keys itself (`packages/web`, the command catalog), but a native menu sees a
//! key before the page does: on macOS a menu key equivalent never reaches the web view, and the stock
//! Window menu binds Cmd+W to "close the window". So every key lives here as an accelerator too, and a
//! menu activation is handed to the page as a `hundredfold:menu-shortcut` event naming the shortcut. The
//! page runs the same action either way and ignores a repeat of it a few milliseconds apart, so a platform
//! that delivers the key to both does not act twice.
//!
//! `id` is the web catalog's command id (`packages/web/src/lib/commands/catalog.ts`); the two lists are
//! kept equal by a test on each side. A menu activation that completes a chord the page is waiting on
//! counts as its second key (macOS hands Cmd+W over as a menu event, never as a key).

/// The page event a menu activation is delivered as; the web side listens for the same name.
pub const MENU_EVENT: &str = "hundredfold:menu-shortcut";

pub struct MenuShortcut {
    pub id: &'static str,
    pub label: &'static str,
    /// A Tauri accelerator: `CmdOrCtrl` is Command on macOS and Control elsewhere; `Ctrl` is Control everywhere.
    /// None for a command whose key is a chord, or that has no key.
    pub accelerator: Option<&'static str>,
}

pub const NEW_TAB: &str = "new-tab";
pub const CLOSE_TAB: &str = "close-tab";
pub const REOPEN_TAB: &str = "reopen-tab";

pub const SHOW_COMMANDS: &str = "show-commands";
pub const QUICK_OPEN: &str = "quick-open";
pub const TOGGLE_SIDEBAR: &str = "toggle-sidebar";
pub const SPLIT_RIGHT: &str = "split-right";
pub const OPEN_SETTINGS: &str = "open-settings";
pub const CLOSE_ALL_TABS: &str = "close-all-tabs";
pub const CLOSE_OTHER_TABS: &str = "close-other-tabs";
pub const KEYBOARD_SHORTCUTS: &str = "keyboard-shortcuts";

pub const MENU_SHORTCUTS: &[MenuShortcut] = &[
    MenuShortcut { id: NEW_TAB, label: "New Chat in New Tab", accelerator: Some("CmdOrCtrl+N") },
    MenuShortcut { id: REOPEN_TAB, label: "Reopen Closed Tab", accelerator: Some("CmdOrCtrl+Shift+T") },
    MenuShortcut { id: CLOSE_TAB, label: "Close Tab", accelerator: Some("CmdOrCtrl+W") },
    MenuShortcut { id: "next-tab-ctrl", label: "Next Tab", accelerator: Some("Ctrl+Tab") },
    MenuShortcut { id: "prev-tab-ctrl", label: "Previous Tab", accelerator: Some("Ctrl+Shift+Tab") },
    MenuShortcut { id: "go-tab-1", label: "Go to Tab 1", accelerator: Some("CmdOrCtrl+1") },
    MenuShortcut { id: "go-tab-2", label: "Go to Tab 2", accelerator: Some("CmdOrCtrl+2") },
    MenuShortcut { id: "go-tab-3", label: "Go to Tab 3", accelerator: Some("CmdOrCtrl+3") },
    MenuShortcut { id: "go-tab-4", label: "Go to Tab 4", accelerator: Some("CmdOrCtrl+4") },
    MenuShortcut { id: "go-tab-5", label: "Go to Tab 5", accelerator: Some("CmdOrCtrl+5") },
    MenuShortcut { id: "go-tab-6", label: "Go to Tab 6", accelerator: Some("CmdOrCtrl+6") },
    MenuShortcut { id: "go-tab-7", label: "Go to Tab 7", accelerator: Some("CmdOrCtrl+7") },
    MenuShortcut { id: "go-tab-8", label: "Go to Tab 8", accelerator: Some("CmdOrCtrl+8") },
    MenuShortcut { id: "go-last-tab", label: "Go to Last Tab", accelerator: Some("CmdOrCtrl+9") },
    MenuShortcut { id: SHOW_COMMANDS, label: "Show All Commands", accelerator: Some("CmdOrCtrl+Shift+P") },
    MenuShortcut { id: QUICK_OPEN, label: "Quick Open", accelerator: Some("CmdOrCtrl+P") },
    MenuShortcut { id: TOGGLE_SIDEBAR, label: "Toggle Sidebar", accelerator: Some("CmdOrCtrl+B") },
    MenuShortcut { id: SPLIT_RIGHT, label: "Split Right", accelerator: Some("CmdOrCtrl+\\") },
    MenuShortcut { id: OPEN_SETTINGS, label: "Settings", accelerator: Some("CmdOrCtrl+,") },
    MenuShortcut { id: CLOSE_ALL_TABS, label: "Close All Tabs", accelerator: None },
    MenuShortcut { id: CLOSE_OTHER_TABS, label: "Close Other Tabs", accelerator: None },
    MenuShortcut { id: KEYBOARD_SHORTCUTS, label: "Keyboard Shortcuts", accelerator: None },
];

/// Accelerators only macOS gets. Elsewhere Ctrl+B, Ctrl+\ and Ctrl+, are keys of the embedded terminal's shell
/// (tmux prefix, SIGQUIT), and a menu accelerator would take them before the page's terminal guard can yield:
/// the page binds these keys itself and leaves them to the terminal while it has the focus.
pub const MAC_ONLY_ACCELERATORS: &[&str] = &[TOGGLE_SIDEBAR, SPLIT_RIGHT, OPEN_SETTINGS];

/// The accelerator a shortcut's menu item carries on this platform.
pub fn accelerator_here(shortcut: &MenuShortcut) -> Option<&'static str> {
    if !cfg!(target_os = "macos") && MAC_ONLY_ACCELERATORS.contains(&shortcut.id) {
        return None;
    }
    shortcut.accelerator
}

/// A menu item's id: the shortcut's, behind a prefix no other menu item uses.
const MENU_PREFIX: &str = "cmd:";

pub fn menu_id(shortcut: &MenuShortcut) -> String {
    format!("{MENU_PREFIX}{}", shortcut.id)
}

/// The shortcut a menu item id names, if it is one of these.
pub fn shortcut_for_menu_id(menu_id: &str) -> Option<&'static MenuShortcut> {
    let id = menu_id.strip_prefix(MENU_PREFIX)?;
    MENU_SHORTCUTS.iter().find(|shortcut| shortcut.id == id)
}

/// The script that hands a shortcut to the page. It carries a catalogued id only, never text from outside.
pub fn dispatch_script(shortcut: &MenuShortcut) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent('{MENU_EVENT}', {{ detail: '{}' }}))",
        shortcut.id
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accelerator(id: &str) -> Option<&'static str> {
        MENU_SHORTCUTS.iter().find(|s| s.id == id).unwrap().accelerator
    }

    #[test]
    fn every_shortcut_id_is_unique_and_resolves_from_its_menu_id() {
        for shortcut in MENU_SHORTCUTS {
            let found = shortcut_for_menu_id(&menu_id(shortcut)).expect("a menu id resolves");
            assert_eq!(found.id, shortcut.id);
        }
        let mut ids: Vec<&str> = MENU_SHORTCUTS.iter().map(|s| s.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), MENU_SHORTCUTS.len());
    }

    #[test]
    fn foreign_menu_ids_are_not_shortcuts() {
        assert!(shortcut_for_menu_id("reload").is_none());
        assert!(shortcut_for_menu_id("cmd:summon-a-pony").is_none());
        assert!(shortcut_for_menu_id("new-tab").is_none());
    }

    #[test]
    fn the_primary_modifier_is_the_platform_one_and_ctrl_tab_is_literal_control() {
        // CmdOrCtrl is Command on macOS and Control on Windows and Linux; Ctrl+Tab is Control on all three.
        assert_eq!(accelerator(NEW_TAB), Some("CmdOrCtrl+N"));
        assert_eq!(accelerator(CLOSE_TAB), Some("CmdOrCtrl+W"));
        assert_eq!(accelerator(REOPEN_TAB), Some("CmdOrCtrl+Shift+T"));
        assert_eq!(accelerator("next-tab-ctrl"), Some("Ctrl+Tab"));
        assert_eq!(accelerator("prev-tab-ctrl"), Some("Ctrl+Shift+Tab"));
        assert_eq!(accelerator("go-tab-1"), Some("CmdOrCtrl+1"));
        assert_eq!(accelerator("go-last-tab"), Some("CmdOrCtrl+9"));
        assert!(MENU_SHORTCUTS
            .iter()
            .filter_map(|s| s.accelerator)
            .all(|a| !a.contains("Cmd+") && !a.contains("Command")));
    }

    #[test]
    fn the_numbered_tabs_run_one_to_eight_and_nine_is_the_last() {
        for n in 1..=8 {
            let id = format!("go-tab-{n}");
            assert_eq!(accelerator(&id), Some(format!("CmdOrCtrl+{n}").as_str()));
        }
        assert!(MENU_SHORTCUTS.iter().all(|s| s.id != "go-tab-9"));
    }

    #[test]
    fn the_palette_commands_take_the_single_key_accelerators() {
        assert_eq!(accelerator(SHOW_COMMANDS), Some("CmdOrCtrl+Shift+P"));
        assert_eq!(accelerator(QUICK_OPEN), Some("CmdOrCtrl+P"));
        assert_eq!(accelerator(TOGGLE_SIDEBAR), Some("CmdOrCtrl+B"));
        assert_eq!(accelerator(SPLIT_RIGHT), Some("CmdOrCtrl+\\"));
        assert_eq!(accelerator(OPEN_SETTINGS), Some("CmdOrCtrl+,"));
    }

    #[test]
    fn the_terminal_keys_are_macos_accelerators_only() {
        for id in MAC_ONLY_ACCELERATORS {
            assert!(accelerator(id).is_some(), "{id} has an accelerator to give macOS");
        }
        // The tab keys and the palette keys win in the terminal, so they stay everywhere.
        assert!(!MAC_ONLY_ACCELERATORS.contains(&QUICK_OPEN));
        assert!(!MAC_ONLY_ACCELERATORS.contains(&SHOW_COMMANDS));
        assert!(!MAC_ONLY_ACCELERATORS.contains(&CLOSE_TAB));
        let toggle = MENU_SHORTCUTS.iter().find(|s| s.id == TOGGLE_SIDEBAR).unwrap();
        assert_eq!(accelerator_here(toggle).is_some(), cfg!(target_os = "macos"));
    }

    #[test]
    fn a_chord_is_a_menu_item_with_no_accelerator() {
        // The menu toolkit has no chords: Mod+K Mod+W and Mod+K Mod+S belong to the page's dispatcher.
        assert_eq!(accelerator(CLOSE_ALL_TABS), None);
        assert_eq!(accelerator(CLOSE_OTHER_TABS), None);
        assert_eq!(accelerator(KEYBOARD_SHORTCUTS), None);
    }

    #[test]
    fn no_two_menu_items_share_an_accelerator() {
        let mut keys: Vec<&str> = MENU_SHORTCUTS.iter().filter_map(|s| s.accelerator).collect();
        let total = keys.len();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), total);
    }

    #[test]
    fn the_dispatch_script_names_the_shortcut_and_nothing_else() {
        let script = dispatch_script(&MENU_SHORTCUTS[0]);
        assert_eq!(
            script,
            "window.dispatchEvent(new CustomEvent('hundredfold:menu-shortcut', { detail: 'new-tab' }))"
        );
        for shortcut in MENU_SHORTCUTS {
            assert!(shortcut.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
        }
    }

    /// The web catalog is the other half of this list: an id here the page does not know does nothing.
    #[test]
    fn every_id_is_in_the_web_catalog() {
        let catalog = include_str!("../../../web/src/lib/commands/catalog.ts");
        for shortcut in MENU_SHORTCUTS {
            let named = catalog.contains(&format!("id: '{}'", shortcut.id))
                || (shortcut.id.starts_with("go-tab-") && catalog.contains("id: `go-tab-${n}`"));
            assert!(named, "{} is not in the web command catalog", shortcut.id);
        }
    }
}
