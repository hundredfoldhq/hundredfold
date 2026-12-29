//! Whether the window manager has snapped the window to a part of the screen, where its corners are square (Linux).
//!
//! A window snapped to a half or a quarter is told so: GDK carries it as "tiled" states. KDE's custom grid (Shift and
//! drag, or the tile editor's layout) says nothing: the window is only given the cell's size. So on KDE the sizes are
//! read as well (`GridCell`): a snap is one large change nobody is dragging for, and letting go gives the window back
//! the very size it had before. A resize by hand is a run of small changes, or comes from the window's own edge; a
//! change of the displays can resize the window too, and is no snap.
//!
//! The page is told through an attribute on the document (window-chrome-state.ts), again after each page load.

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use gtk::{gdk::WindowState, glib, prelude::*};
use tauri::{Runtime, Webview, WebviewWindow};

use crate::{linux_resize, window_chrome};

/// What the main window's page was last told, for the next page it loads.
static SNAPPED: AtomicBool = AtomicBool::new(false);

/// How long the size has to hold before a change counts as over.
const SETTLE: Duration = Duration::from_millis(250);
/// The smallest change, in logical pixels, that can be a snap.
const JUMP: i32 = 24;
/// How long after the displays change a new size is put down to that.
const REFIT: Duration = Duration::from_millis(1500);

type Size = (i32, i32);

/// Reads a snap to a grid cell from the window's sizes alone.
#[derive(Debug, Default)]
struct GridCell {
    /// The size the window has when it floats free: what it goes back to when it leaves a cell.
    floating: Option<Size>,
    /// The floating size before that, where the new one was read from a window that may have been in a cell.
    earlier: Option<Size>,
    size: Option<Size>,
    /// The changes since the size last settled, whether any was made by hand, and whether the latest can be a snap: a
    /// large one, or the first out of a filled window, which can be a hair's breadth (a half of the screen to the cell
    /// in that half).
    changes: u32,
    by_hand: bool,
    far: bool,
    filled: bool,
    snapped: bool,
    /// The displays changed while the window was in a cell or filled, so the size it goes back to may not be one it had.
    /// Until it has such a size again, a resize by hand ends a cell.
    unsure: bool,
}

impl GridCell {
    /// A new size. Returns whether it is one. A window back at its floating size has left its cell, and is counted from
    /// there: dragged out of one cell and dropped in another, it has that size only in passing.
    fn resized(&mut self, size: Size, by_hand: bool) -> bool {
        if self.size == Some(size) {
            return false;
        }
        let (width, height) = self.size.unwrap_or(size);
        self.far = std::mem::take(&mut self.filled) || (size.0 - width).abs().max((size.1 - height).abs()) >= JUMP;
        self.size = Some(size);
        self.by_hand |= by_hand;
        if self.floating == Some(size) || self.earlier == Some(size) {
            self.floating = Some(size);
            self.earlier = None;
            self.changes = 0;
            self.snapped = false;
            self.unsure = false;
        } else {
            self.changes += 1;
        }
        true
    }

    /// The size has held still. One large change that nobody dragged for is a snap, unless it is the window manager
    /// fitting the window: while the displays change, or where the window `fits` the display it came to. Anything else
    /// in a window that is not in a cell is its new floating size.
    fn settled(&mut self, displays_changed: bool, fits: bool) {
        let (changes, by_hand) = (std::mem::take(&mut self.changes), std::mem::take(&mut self.by_hand));
        if changes == 0 {
            return;
        }
        let run = by_hand || changes > 1;
        if self.snapped {
            // A cell resized by its border is still a cell, where the window is known to be in one. While the displays
            // change the window manager can fit a cell more than once, which is no resize by hand.
            let by_hand = self.unsure && run && !displays_changed;
            if by_hand || fits && !run {
                self.snapped = false;
                self.earlier = self.floating;
                self.floating = self.size;
            }
        } else if self.floating.is_some() && self.far && !run && !displays_changed && !fits {
            self.snapped = true;
        } else {
            self.floating = self.size;
        }
    }

    fn displays_changed(&mut self) {
        self.unsure |= self.snapped || self.filled;
    }

    /// Whether a window on another display, or on one that changed, has the size it was given to fit there: on each side
    /// its own, or about all of the display (a panel can take some). A cell is neither.
    fn fits(&self, display: Size) -> bool {
        let (Some(size), Some(floating)) = (self.size, self.floating) else { return false };
        let side = |size: i32, floating: i32, display: i32| size == floating || size * 100 >= display * 85;
        side(size.0, floating.0, display.0) && side(size.1, floating.1, display.1)
    }

    /// The window is maximised, full screen or tiled at an edge: its size says nothing of a cell, nor of how it floats.
    fn filled(&mut self, size: Size) {
        self.size = Some(size);
        self.changes = 0;
        self.by_hand = false;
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

/// Where the display the window is on starts, and its size.
fn display_of(surface: &gtk::gdk::Window) -> Option<(Size, Size)> {
    let area = surface.display().monitor_at_window(surface)?.geometry();
    Some(((area.x(), area.y()), (area.width(), area.height())))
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
    if !snapped {
        window_chrome::clear_corners(window);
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
    let displays = Rc::new(Cell::new(None::<Instant>));
    let display = Rc::new(Cell::new(None::<(Size, Size)>));
    if let Some(screen) = gtk::prelude::GtkWindowExt::screen(&gtk_window) {
        let (cell, displays) = (cell.clone(), displays.clone());
        let changed = move || {
            displays.set(Some(Instant::now()));
            cell.borrow_mut().displays_changed();
        };
        let also = changed.clone();
        screen.connect_monitors_changed(move |_| changed());
        screen.connect_size_changed(move |_| also());
    }
    gtk_window.connect_configure_event(move |gtk_window, event| {
        let Some(surface) = gtk_window.window() else { return false };
        let size = event.size();
        let size = (size.0 as i32, size.1 as i32);
        let state = surface.state();
        let filled = is_tiled(state) || state.intersects(WindowState::MAXIMIZED | WindowState::FULLSCREEN);
        if filled {
            cell.borrow_mut().filled(size);
        } else if !cell.borrow_mut().resized(size, linux_resize::by_hand()) {
            return false;
        }
        tell(&target, state, &cell.borrow());
        // Any later change, or a filled window, makes this wait void.
        let change = latest.get().wrapping_add(1);
        latest.set(change);
        if !filled {
            let (target, cell, latest) = (target.clone(), cell.clone(), latest.clone());
            let (displays, display) = (displays.clone(), display.clone());
            glib::timeout_add_local_once(SETTLE, move || {
                if latest.get() == change {
                    let refit = displays.get().is_some_and(|changed| changed.elapsed() < REFIT);
                    let now = display_of(&surface);
                    let moved = display.replace(now).is_some_and(|before| now.is_some_and(|now| before != now));
                    let doubtful = moved || cell.borrow().unsure;
                    let fits = doubtful && now.is_some_and(|(_, size)| cell.borrow().fits(size));
                    cell.borrow_mut().settled(refit, fits);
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
        cell.resized(FLOATING, false);
        cell.settled(false, false);
        assert!(!cell.snapped, "a window opens floating, whatever its size");
        cell
    }

    fn snapped() -> GridCell {
        let mut cell = floating();
        cell.resized(CELL, false);
        cell.settled(false, false);
        assert!(cell.snapped);
        cell
    }

    #[test]
    fn one_large_change_nobody_drags_for_is_a_snap_and_the_old_size_ends_it() {
        let mut cell = snapped();
        // Another cell.
        cell.resized((419, 992), false);
        cell.settled(false, false);
        assert!(cell.snapped);
        // Let go: at once, ahead of the size reaching the page.
        cell.resized(FLOATING, false);
        assert!(!cell.snapped);
    }

    #[test]
    fn a_resize_by_hand_is_never_a_snap() {
        // From the window manager (Alt and drag): a run of changes, however large one is.
        let mut cell = floating();
        for width in [1200, 1100, 900] {
            cell.resized((width, 860), false);
        }
        cell.settled(false, false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some((900, 860)), "and it is the window's size from then on");
        // From the window's own edge, in one go, and a nudge too small to be a snap.
        cell.resized((700, 860), true);
        cell.settled(false, false);
        cell.resized((705, 860), false);
        cell.settled(false, false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some((705, 860)));
    }

    #[test]
    fn a_cell_resized_by_its_border_is_still_a_cell() {
        let mut cell = snapped();
        for width in [840, 820, 800] {
            cell.resized((width, 992), true);
        }
        cell.settled(false, false);
        assert!(cell.snapped);
        assert_eq!(cell.floating, Some(FLOATING));
    }

    #[test]
    fn a_window_that_filled_the_screen_goes_back_to_floating() {
        let mut cell = floating();
        cell.filled((1700, 1000));
        cell.settled(false, false);
        cell.resized(FLOATING, false);
        cell.settled(false, false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some(FLOATING));
    }

    #[test]
    fn a_half_of_the_screen_to_the_cell_in_it_is_a_snap_however_small_the_change() {
        let mut cell = floating();
        cell.filled((850, 1000));
        cell.resized(CELL, false);
        cell.settled(false, false);
        assert!(cell.snapped);
        cell.resized(FLOATING, false);
        assert!(!cell.snapped);
    }

    #[test]
    fn a_window_dropped_in_another_cell_before_its_size_settles_is_snapped() {
        // Dragged out of a cell, or off a maximised window, it has its floating size only until it is dropped.
        let mut maximised = floating();
        maximised.filled((1700, 1000));
        for mut cell in [snapped(), maximised] {
            cell.resized(FLOATING, false);
            assert!(!cell.snapped);
            cell.resized((419, 992), false);
            cell.settled(false, false);
            assert!(cell.snapped);
            assert_eq!(cell.floating, Some(FLOATING));
            cell.resized(FLOATING, false);
            assert!(!cell.snapped);
        }
    }

    #[test]
    fn a_drag_through_the_old_size_is_still_a_drag() {
        let mut cell = floating();
        cell.resized((1200, 860), true);
        cell.resized(FLOATING, true);
        cell.resized((1400, 860), false);
        cell.settled(false, false);
        assert!(!cell.snapped);
        // And it ended there: the next change is judged on its own.
        cell.resized(CELL, false);
        cell.settled(false, false);
        assert!(cell.snapped);
    }

    #[test]
    fn a_window_refitted_to_changed_displays_is_no_snap() {
        let mut cell = floating();
        cell.displays_changed();
        cell.resized((1133, 667), false);
        cell.settled(true, false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some((1133, 667)));
        cell.resized(CELL, false);
        cell.settled(false, false);
        assert!(cell.snapped, "and a snap after that is one");
    }

    #[test]
    fn a_cell_left_after_the_displays_changed_is_over_at_the_latest_with_a_resize_by_hand() {
        let mut cell = snapped();
        cell.displays_changed();
        // The cell on the new display, then the old size made to fit it: one change each, so nothing tells them apart.
        for size in [(560, 660), (1133, 667)] {
            cell.resized(size, false);
            cell.settled(false, false);
            assert!(cell.snapped);
        }
        cell.resized((1000, 667), true);
        cell.settled(false, false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some((1000, 667)));
    }

    /// Refitted to the changed displays: a new floating size, read as a snap for want of anything better.
    fn misread(mut cell: GridCell) -> GridCell {
        cell.resized((1133, 667), false);
        cell.settled(false, false);
        assert!(cell.snapped);
        cell
    }

    fn resize_by_hand(cell: &mut GridCell, width: i32) {
        for step in [40, 20, 0] {
            cell.resized((width + step, 667), true);
        }
        cell.settled(false, false);
    }

    #[test]
    fn a_half_let_go_after_the_displays_changed_is_over_with_a_resize_by_hand() {
        for maximised_between in [false, true] {
            let mut cell = floating();
            cell.filled((850, 1000));
            cell.displays_changed();
            let mut cell = misread(cell);
            if maximised_between {
                cell.filled((1133, 667));
                cell.resized((1100, 600), false);
                cell.settled(false, false);
            }
            resize_by_hand(&mut cell, 1000);
            assert!(!cell.snapped);
            // And cells after it are read from the size it has now.
            cell.resized(CELL, false);
            cell.settled(false, false);
            assert!(cell.snapped);
            cell.resized((1000, 667), false);
            assert!(!cell.snapped);
            resize_by_hand(&mut cell, 900);
            assert!(!cell.snapped);
        }
    }

    #[test]
    fn a_cell_fitted_twice_to_changed_displays_is_still_a_cell() {
        let mut cell = snapped();
        cell.displays_changed();
        cell.resized((600, 700), false);
        cell.resized((563, 659), false);
        cell.settled(true, false);
        assert!(cell.snapped);
        cell.resized(FLOATING, false);
        assert!(!cell.snapped);
    }

    #[test]
    fn a_cell_resized_by_hand_after_the_displays_changed_still_knows_its_old_size() {
        let mut cell = snapped();
        cell.displays_changed();
        resize_by_hand(&mut cell, 800);
        assert!(!cell.snapped);
        cell.resized(FLOATING, false);
        cell.settled(false, false);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some(FLOATING));
    }

    #[test]
    fn a_window_made_to_fit_another_display_is_told_from_one_put_in_a_cell_there() {
        let sized = |size| {
            let mut cell = floating();
            cell.resized(size, false);
            cell
        };
        assert!(sized((1133, 667)).fits((1133, 667)));
        assert!(sized((1280, 676)).fits((1600, 720)), "a panel takes some of the height");
        assert!(!sized((563, 659)).fits((1133, 667)));
        assert!(!sized((1125, 325)).fits((1133, 667)));
    }

    #[test]
    fn a_cell_let_go_at_the_size_of_the_display_is_over_and_one_resized_to_about_that_size_is_too() {
        let mut cell = snapped();
        cell.displays_changed();
        cell.resized((1133, 667), false);
        cell.settled(false, true);
        assert!(!cell.snapped);
        assert_eq!(cell.floating, Some((1133, 667)));
        let mut cell = snapped();
        cell.displays_changed();
        for width in [1100, 1050, 1000] {
            cell.resized((width, 667), true);
        }
        cell.settled(false, true);
        assert!(!cell.snapped);
    }

    #[test]
    fn the_same_size_again_is_no_change() {
        let mut cell = floating();
        assert!(!cell.resized(FLOATING, false));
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
