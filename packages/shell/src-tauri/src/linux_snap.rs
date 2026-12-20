//! Whether the window manager has snapped the window to a part of the screen, where its corners are square (Linux).
//!
//! A window snapped to a half or a quarter is told so: GDK carries it as "tiled" states. KDE's custom grid (Shift and
//! drag, or the tile editor's layout) says nothing: the window is only given the cell's size. So on KDE the sizes are
//! read as well (`GridCell`): a snap is one large change nobody is dragging for, and letting go gives the window back
//! the very size it had before. A resize by hand is a run of small changes.
//!
//! The page is told through an attribute on the document (window-chrome-state.ts), again after each page load.

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use gtk::{gdk::WindowState, glib, prelude::*};
use tauri::{Runtime, Webview, WebviewWindow};

use crate::linux_resize;

/// What the main window's page was last told, for the next page it loads.
static SNAPPED: AtomicBool = AtomicBool::new(false);

/// How long the size has to hold before a change counts as over.
const SETTLE: Duration = Duration::from_millis(250);
/// The smallest change, in logical pixels, that can be a snap.
const JUMP: i32 = 24;

type Size = (i32, i32);

/// Reads a snap to a grid cell from the window's sizes alone.
#[derive(Debug, Default)]
struct GridCell {
    /// The size the window has when it floats free: what it goes back to when it leaves a cell.
    floating: Option<Size>,
    size: Option<Size>,
    /// The changes since the size last settled, and whether the latest can be a snap: a large one, or the first out of a
    /// filled window, which can be a hair's breadth (a half of the screen to the cell in that half).
    changes: u32,
    far: bool,
    filled: bool,
    snapped: bool,
}

impl GridCell {
    /// A new size. Returns whether it is one; a window back at its floating size has left its cell.
    fn resized(&mut self, size: Size) -> bool {
        if self.size == Some(size) {
            return false;
        }
        let (width, height) = self.size.unwrap_or(size);
        self.far = std::mem::take(&mut self.filled) || (size.0 - width).abs().max((size.1 - height).abs()) >= JUMP;
        self.size = Some(size);
        self.changes += 1;
        if self.floating == Some(size) {
            self.snapped = false;
        }
        true
    }

    /// The size has held still. One large change that nobody dragged for is a snap; anything else in a window that is
    /// not in a cell is its new floating size.
    fn settled(&mut self, by_hand: bool) {
        if self.changes == 0 {
            return;
        }
        let snap = self.changes == 1 && self.far && !by_hand;
        self.changes = 0;
        if self.floating.is_none() {
            self.floating = self.size;
        } else if self.size != self.floating {
            if snap {
                self.snapped = true;
            } else if !self.snapped {
                self.floating = self.size;
            }
        }
    }

    /// The window is maximised, full screen or tiled at an edge: its size says nothing of a cell, nor of how it floats.
    fn filled(&mut self, size: Size) {
        self.size = Some(size);
        self.changes = 0;
        self.filled = true;
        self.snapped = false;
    }
}

/// Every way GDK says a window is snapped: one flag for "tiled", or one for each tiled edge.
fn is_tiled(state: WindowState) -> bool {
    state.intersects(
        WindowState::TILED
            | WindowState::TOP_TILED
            | WindowState::RIGHT_TILED
            | WindowState::BOTTOM_TILED
            | WindowState::LEFT_TILED,
    )
}

fn is_kde(desktop: &str) -> bool {
    desktop.split(':').any(|name| name.eq_ignore_ascii_case("KDE"))
}

/// Marks the document snapped or not, then has the page look at its corners again.
fn script(snapped: bool) -> String {
    format!(
        "document.documentElement?.toggleAttribute('data-window-snapped', {snapped}); window.dispatchEvent(new Event('resize'))"
    )
}

/// Tells a freshly loaded page whether its window is snapped; `follow` tells it of each change after that.
pub fn announce<R: Runtime>(page: &Webview<R>) {
    if let Err(error) = page.eval(script(SNAPPED.load(Ordering::Relaxed))) {
        eprintln!("The page could not be told whether the window is snapped: {error}");
    }
}

fn tell<R: Runtime>(window: &WebviewWindow<R>, state: WindowState, cell: &GridCell) {
    let snapped = is_tiled(state) || cell.snapped;
    if SNAPPED.swap(snapped, Ordering::Relaxed) == snapped {
        return;
    }
    if let Err(error) = window.eval(script(snapped)) {
        eprintln!("The page could not be told whether the window is snapped: {error}");
    }
}

/// Follows the window in and out of being snapped. GTK hears of a state and a size before the web view takes that size,
/// so the page knows which corners it gets.
pub fn follow<R: Runtime>(window: &WebviewWindow<R>) {
    let Ok(gtk_window) = window.gtk_window() else {
        eprintln!("The window's snapping could not be followed");
        return;
    };
    let cell = Rc::new(RefCell::new(GridCell::default()));
    let (target, known) = (window.clone(), cell.clone());
    gtk_window.connect_window_state_event(move |_, event| {
        if is_tiled(event.changed_mask()) {
            tell(&target, event.new_window_state(), &known.borrow());
        }
        glib::Propagation::Proceed
    });
    if !is_kde(&std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default()) {
        return;
    }
    let target = window.clone();
    let latest = Rc::new(Cell::new(0u32));
    gtk_window.connect_configure_event(move |gtk_window, event| {
        let Some(surface) = gtk_window.window() else { return false };
        let size = event.size();
        let size = (size.0 as i32, size.1 as i32);
        let state = surface.state();
        let filled = is_tiled(state) || state.intersects(WindowState::MAXIMIZED | WindowState::FULLSCREEN);
        if filled {
            cell.borrow_mut().filled(size);
        } else if !cell.borrow_mut().resized(size) {
            return false;
        }
        tell(&target, state, &cell.borrow());
        // Any later change, or a filled window, makes this wait void.
        let change = latest.get().wrapping_add(1);
        latest.set(change);
        if !filled {
            let (target, cell, latest) = (target.clone(), cell.clone(), latest.clone());
            glib::timeout_add_local_once(SETTLE, move || {
                if latest.get() == change {
                    cell.borrow_mut().settled(linux_resize::take_by_hand());
                    tell(&target, surface.state(), &cell.borrow());
                }
            });
        }
        false
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const FLOATING: Size = (1280, 860);
    const CELL: Size = (846, 992);

    fn floating() -> GridCell {
        let mut cell = GridCell::default();
        cell.resized(FLOATING);
        cell.settled(false);
        assert!(!cell.snapped, "a window opens floating, whatever its size");
        cell
    }

    fn snapped() -> GridCell {
        let mut cell = floating();
        cell.resized(CELL);
        cell.settled(false);
        assert!(cell.snapped);
        cell
    }

    #[test]
    fn one_large_change_nobody_drags_for_is_a_snap_and_the_old_size_ends_it() {
        let mut cell = snapped();
        // Another cell.
        cell.resized((419, 992));
        cell.settled(false);
        assert!(cell.snapped);
        // Let go: at once, ahead of the size reaching the page.
        cell.resized(FLOATING);
        assert!(!cell.snapped);
    }

    #[test]
    fn a_resize_by_hand_is_never_a_snap() {
        // From the window manager (Alt and drag): a run of changes, however large one is.
        let mut cell = floating();
        for width in [1200, 1100, 900] {
            cell.resized((width, 860));
        }
        cell.settled(false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some((900, 860)), "and it is the window's size from then on");
        // From the window's own edge, in one go, and a nudge too small to be a snap.
        cell.resized((700, 860));
        cell.settled(true);
        cell.resized((705, 860));
        cell.settled(false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some((705, 860)));
    }

    #[test]
    fn a_cell_resized_by_its_border_is_still_a_cell() {
        let mut cell = snapped();
        for width in [840, 820, 800] {
            cell.resized((width, 992));
        }
        cell.settled(true);
        assert!(cell.snapped);
        assert_eq!(cell.floating, Some(FLOATING));
    }

    #[test]
    fn a_window_that_filled_the_screen_goes_back_to_floating() {
        let mut cell = floating();
        cell.filled((1700, 1000));
        cell.settled(false);
        cell.resized(FLOATING);
        cell.settled(false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some(FLOATING));
    }

    #[test]
    fn a_half_of_the_screen_to_the_cell_in_it_is_a_snap_however_small_the_change() {
        let mut cell = floating();
        cell.filled((850, 1000));
        cell.resized(CELL);
        cell.settled(false);
        assert!(cell.snapped);
        cell.resized(FLOATING);
        assert!(!cell.snapped);
    }

    #[test]
    fn the_same_size_again_is_no_change() {
        let mut cell = floating();
        assert!(!cell.resized(FLOATING));
    }

    #[test]
    fn a_window_is_tiled_by_any_tiled_flag_and_by_no_other() {
        for tiled in [
            WindowState::TILED,
            WindowState::TOP_TILED,
            WindowState::RIGHT_TILED,
            WindowState::BOTTOM_TILED,
            WindowState::LEFT_TILED,
        ] {
            assert!(is_tiled(tiled | WindowState::FOCUSED));
        }
        assert!(!is_tiled(
            WindowState::FOCUSED | WindowState::MAXIMIZED | WindowState::FULLSCREEN | WindowState::LEFT_RESIZABLE
        ));
    }

    #[test]
    fn the_desktop_is_read_from_its_list_of_names() {
        assert!(is_kde("KDE"));
        assert!(is_kde("ubuntu:KDE"));
        assert!(!is_kde("ubuntu:GNOME"));
        assert!(!is_kde(""));
    }

    #[test]
    fn the_document_is_marked_before_the_page_looks_at_its_corners() {
        let script = script(true);
        assert!(script.find("'data-window-snapped', true").unwrap() < script.find("'resize'").unwrap());
    }
}
