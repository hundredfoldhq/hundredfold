//! Ctrl+Shift+Tab on Linux.
//!
//! GTK keeps Ctrl+Shift+Tab for moving the keyboard focus out of a widget, and the web view never sees
//! the key (Ctrl+Tab reaches the page; the reverse chord does not, and the menu accelerator for it does
//! not match the `ISO_Left_Tab` key GTK reports for Shift+Tab). A handler on the window itself runs
//! before GTK's own, so it takes this one chord and hands it to the page as the "previous tab" shortcut.

use gtk::{glib, prelude::*};
use tauri::{Runtime, WebviewWindow};

use crate::shortcuts;

/// GDK's `Tab` and `ISO_Left_Tab` keyvals (Shift+Tab reports the second).
const KEY_TAB: u32 = 0xff09;
const KEY_ISO_LEFT_TAB: u32 = 0xfe20;
const SHIFT_MASK: u32 = 1 << 0;
const CONTROL_MASK: u32 = 1 << 2;
/// The modifier bits that count: Num Lock, Caps Lock and the like do not.
const RELEVANT_MASK: u32 = SHIFT_MASK | CONTROL_MASK | (1 << 3) /* Alt */ | (1 << 26) /* Super */ | (1 << 28) /* Meta */;

/// Whether a key press is exactly Ctrl+Shift+Tab, whichever keyval GTK gives Shift+Tab.
pub fn is_previous_tab_chord(keyval: u32, state: u32) -> bool {
    (keyval == KEY_TAB || keyval == KEY_ISO_LEFT_TAB) && state & RELEVANT_MASK == SHIFT_MASK | CONTROL_MASK
}

pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let Ok(gtk_window) = window.gtk_window() else {
        eprintln!("The window's key handler could not be installed");
        return;
    };
    let target = window.clone();
    gtk_window.connect_key_press_event(move |_, event| {
        let state = event.state().bits();
        if !is_previous_tab_chord(*event.keyval(), state) {
            return glib::Propagation::Proceed;
        }
        match shortcuts::shortcut_for_menu_id("cmd:prev-tab-ctrl") {
            Some(shortcut) => {
                if let Err(error) = target.eval(&shortcuts::dispatch_script(shortcut)) {
                    eprintln!("The page could not be reached: {error}");
                }
                glib::Propagation::Stop
            }
            None => glib::Propagation::Proceed,
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_ctrl_shift_tab_under_either_keyval() {
        assert!(is_previous_tab_chord(KEY_ISO_LEFT_TAB, SHIFT_MASK | CONTROL_MASK));
        assert!(is_previous_tab_chord(KEY_TAB, SHIFT_MASK | CONTROL_MASK));
    }

    #[test]
    fn ignores_lock_keys_when_matching() {
        let caps_and_num_lock = (1 << 1) | (1 << 4);
        assert!(is_previous_tab_chord(KEY_ISO_LEFT_TAB, SHIFT_MASK | CONTROL_MASK | caps_and_num_lock));
    }

    #[test]
    fn leaves_every_other_tab_chord_to_gtk_and_the_page() {
        assert!(!is_previous_tab_chord(KEY_TAB, CONTROL_MASK), "Ctrl+Tab reaches the page by itself");
        assert!(!is_previous_tab_chord(KEY_ISO_LEFT_TAB, SHIFT_MASK), "Shift+Tab moves focus");
        assert!(!is_previous_tab_chord(KEY_TAB, 0));
        assert!(!is_previous_tab_chord(KEY_TAB, SHIFT_MASK | CONTROL_MASK | (1 << 3)), "Alt is a different chord");
        assert!(!is_previous_tab_chord(0x74, SHIFT_MASK | CONTROL_MASK), "a letter is not Tab");
    }
}
