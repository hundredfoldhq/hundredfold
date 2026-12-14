//! The desktop app's browser-style tab shortcuts, as menu accelerators.
//!
//! The dashboard binds these keys itself (`packages/web`, the shortcut catalog), but a native menu sees a
//! key before the page does: on macOS a menu key equivalent never reaches the web view, and the stock
//! Window menu binds Cmd+W to "close the window". So every key lives here as an accelerator too, and a
//! menu activation is handed to the page as a `hundredfold:menu-shortcut` event naming the shortcut. The
//! page runs the same action either way and ignores a repeat of it a few milliseconds apart, so a platform
//! that delivers the key to both does not act twice.
//!
//! `id` is the web catalog's shortcut id (`packages/web/src/lib/shortcut-catalog.ts`); the two lists are
//! kept equal by a test on each side.

/// The page event a menu activation is delivered as; the web side listens for the same name.
pub const MENU_EVENT: &str = "hundredfold:menu-shortcut";

pub struct TabShortcut {
    pub id: &'static str,
    pub label: &'static str,
    /// A Tauri accelerator: `CmdOrCtrl` is Command on macOS and Control elsewhere; `Ctrl` is Control everywhere.
    pub accelerator: &'static str,
}

pub const NEW_TAB: &str = "new-tab";
pub const CLOSE_TAB: &str = "close-tab";
pub const REOPEN_TAB: &str = "reopen-tab";

pub const TAB_SHORTCUTS: &[TabShortcut] = &[
    TabShortcut { id: NEW_TAB, label: "New Chat in New Tab", accelerator: "CmdOrCtrl+T" },
    TabShortcut { id: REOPEN_TAB, label: "Reopen Closed Tab", accelerator: "CmdOrCtrl+Shift+T" },
    TabShortcut { id: CLOSE_TAB, label: "Close Tab", accelerator: "CmdOrCtrl+W" },
    TabShortcut { id: "next-tab-ctrl", label: "Next Tab", accelerator: "Ctrl+Tab" },
    TabShortcut { id: "prev-tab-ctrl", label: "Previous Tab", accelerator: "Ctrl+Shift+Tab" },
    TabShortcut { id: "go-tab-1", label: "Go to Tab 1", accelerator: "CmdOrCtrl+1" },
    TabShortcut { id: "go-tab-2", label: "Go to Tab 2", accelerator: "CmdOrCtrl+2" },
    TabShortcut { id: "go-tab-3", label: "Go to Tab 3", accelerator: "CmdOrCtrl+3" },
    TabShortcut { id: "go-tab-4", label: "Go to Tab 4", accelerator: "CmdOrCtrl+4" },
    TabShortcut { id: "go-tab-5", label: "Go to Tab 5", accelerator: "CmdOrCtrl+5" },
    TabShortcut { id: "go-tab-6", label: "Go to Tab 6", accelerator: "CmdOrCtrl+6" },
    TabShortcut { id: "go-tab-7", label: "Go to Tab 7", accelerator: "CmdOrCtrl+7" },
    TabShortcut { id: "go-tab-8", label: "Go to Tab 8", accelerator: "CmdOrCtrl+8" },
    TabShortcut { id: "go-last-tab", label: "Go to Last Tab", accelerator: "CmdOrCtrl+9" },
];

/// A menu item's id: the shortcut's, behind a prefix no other menu item uses.
const MENU_PREFIX: &str = "tab:";

pub fn menu_id(shortcut: &TabShortcut) -> String {
    format!("{MENU_PREFIX}{}", shortcut.id)
}

/// The shortcut a menu item id names, if it is one of these.
pub fn shortcut_for_menu_id(menu_id: &str) -> Option<&'static TabShortcut> {
    let id = menu_id.strip_prefix(MENU_PREFIX)?;
    TAB_SHORTCUTS.iter().find(|shortcut| shortcut.id == id)
}

/// The script that hands a shortcut to the page. It carries a catalogued id only, never text from outside.
pub fn dispatch_script(shortcut: &TabShortcut) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent('{MENU_EVENT}', {{ detail: '{}' }}))",
        shortcut.id
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_shortcut_id_is_unique_and_resolves_from_its_menu_id() {
        for shortcut in TAB_SHORTCUTS {
            let found = shortcut_for_menu_id(&menu_id(shortcut)).expect("a menu id resolves");
            assert_eq!(found.id, shortcut.id);
        }
        let mut ids: Vec<&str> = TAB_SHORTCUTS.iter().map(|s| s.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), TAB_SHORTCUTS.len());
    }

    #[test]
    fn foreign_menu_ids_are_not_shortcuts() {
        assert!(shortcut_for_menu_id("reload").is_none());
        assert!(shortcut_for_menu_id("tab:summon-a-pony").is_none());
        assert!(shortcut_for_menu_id("new-tab").is_none());
    }

    #[test]
    fn the_primary_modifier_is_the_platform_one_and_ctrl_tab_is_literal_control() {
        let accelerator = |id: &str| TAB_SHORTCUTS.iter().find(|s| s.id == id).unwrap().accelerator;
        // CmdOrCtrl is Command on macOS and Control on Windows and Linux; Ctrl+Tab is Control on all three.
        assert_eq!(accelerator(NEW_TAB), "CmdOrCtrl+T");
        assert_eq!(accelerator(CLOSE_TAB), "CmdOrCtrl+W");
        assert_eq!(accelerator(REOPEN_TAB), "CmdOrCtrl+Shift+T");
        assert_eq!(accelerator("next-tab-ctrl"), "Ctrl+Tab");
        assert_eq!(accelerator("prev-tab-ctrl"), "Ctrl+Shift+Tab");
        assert_eq!(accelerator("go-tab-1"), "CmdOrCtrl+1");
        assert_eq!(accelerator("go-last-tab"), "CmdOrCtrl+9");
        assert!(TAB_SHORTCUTS.iter().all(|s| !s.accelerator.contains("Cmd+") && !s.accelerator.contains("Command")));
    }

    #[test]
    fn the_numbered_tabs_run_one_to_eight_and_nine_is_the_last() {
        for n in 1..=8 {
            let id = format!("go-tab-{n}");
            let shortcut = TAB_SHORTCUTS.iter().find(|s| s.id == id).expect("tab number");
            assert_eq!(shortcut.accelerator, format!("CmdOrCtrl+{n}"));
        }
        assert!(TAB_SHORTCUTS.iter().all(|s| s.id != "go-tab-9"));
    }

    #[test]
    fn the_dispatch_script_names_the_shortcut_and_nothing_else() {
        let script = dispatch_script(&TAB_SHORTCUTS[0]);
        assert_eq!(
            script,
            "window.dispatchEvent(new CustomEvent('hundredfold:menu-shortcut', { detail: 'new-tab' }))"
        );
        for shortcut in TAB_SHORTCUTS {
            assert!(shortcut.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
        }
    }

    /// The web catalog is the other half of this list: an id here the page does not know does nothing.
    #[test]
    fn every_id_is_in_the_web_catalog() {
        let catalog = include_str!("../../../web/src/lib/shortcut-catalog.ts");
        for shortcut in TAB_SHORTCUTS {
            let named = catalog.contains(&format!("id: '{}'", shortcut.id))
                || (shortcut.id.starts_with("go-tab-") && catalog.contains("id: `go-tab-${n}`"));
            assert!(named, "{} is not in the web shortcut catalog", shortcut.id);
        }
    }
}
