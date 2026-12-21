//! Resizing the window from its edges on Linux, where the window has no frame.
//!
//! The toolkit has a resize band of its own for an undecorated window (5px, in tao and in Tauri's web view
//! handler), but it falls short in three ways. It sets no cursor over the web view, so nothing shows that an edge
//! can be dragged. It lets the press through to the page as well, and along the top edge the page answers a press by
//! moving the window, which takes over from the resize. And a corner is only where two 5px bands cross.
//!
//! So the web view's events are read here first. The GTK `event` signal runs before the specific ones (motion, press)
//! that the toolkit and WebKit listen on: in the band the cursor becomes the edge's own and a press starts the resize
//! and goes no further. Everywhere else the event passes on untouched.
//!
//! The same handler also closes a press the page was never told the end of. A window the page moves (any
//! `data-tauri-drag-region`) is handed to the compositor on the press, and the compositor keeps the button's release
//! for itself, so WebKit is left believing the primary button is still down and takes the next press for a pointer
//! that never lifted: no `pointerdown` fires for it. Before a press that follows one with no release between, WebKit
//! is sent the release it missed.

use std::{
    cell::{Cell, RefCell},
    time::{Duration, Instant},
};

use gtk::{
    gdk::{self, WindowEdge},
    glib,
    prelude::*,
};
use tauri::{Runtime, WebviewWindow};

/// How far in from the window's edge a press resizes it. The panes are inset 8px, so it stays off their content.
pub const EDGE: f64 = 6.0;
/// How far along an edge, from either end, the corner's own two-way resize reaches.
pub const CORNER: f64 = 18.0;

/// How long a resize from an edge counts as still going when nothing more is heard of it: the pointer can be let go
/// outside the window (one at its smallest size), and the next change of size may then be the keyboard's.
const HELD: Duration = Duration::from_secs(3);

thread_local! {
    /// When a resize from one of these edges was last heard of: from the press until the pointer is back over the window.
    /// The window manager holds the pointer in between. GTK's thread only.
    static BY_HAND: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// Whether a size the window takes now is from a drag at one of these edges.
pub fn by_hand() -> bool {
    let held = BY_HAND.get().is_some_and(|last| last.elapsed() < HELD);
    BY_HAND.set(held.then(Instant::now));
    held
}

/// The edge or corner a point in a `width` x `height` window resizes, or none in its middle.
pub fn edge_at(x: f64, y: f64, width: f64, height: f64) -> Option<WindowEdge> {
    let (right, bottom) = (width - x, height - y);
    if x >= EDGE && y >= EDGE && right > EDGE && bottom > EDGE {
        return None;
    }
    let (west, east) = (x < CORNER, right <= CORNER);
    let (north, south) = (y < CORNER, bottom <= CORNER);
    Some(match (north, south, west, east) {
        (true, _, true, _) => WindowEdge::NorthWest,
        (true, _, _, true) => WindowEdge::NorthEast,
        (_, true, true, _) => WindowEdge::SouthWest,
        (_, true, _, true) => WindowEdge::SouthEast,
        (true, ..) => WindowEdge::North,
        (_, true, ..) => WindowEdge::South,
        (_, _, true, _) => WindowEdge::West,
        _ => WindowEdge::East,
    })
}

/// The CSS name of an edge's resize cursor.
pub fn cursor_name(edge: WindowEdge) -> &'static str {
    match edge {
        WindowEdge::NorthWest => "nw-resize",
        WindowEdge::North => "n-resize",
        WindowEdge::NorthEast => "ne-resize",
        WindowEdge::West => "w-resize",
        WindowEdge::East => "e-resize",
        WindowEdge::SouthWest => "sw-resize",
        WindowEdge::South => "s-resize",
        WindowEdge::SouthEast => "se-resize",
        _ => "default",
    }
}

/// Whether the page has been given a press of the primary button that nothing has ended yet.
#[derive(Default)]
pub struct PrimaryButton {
    down: Cell<bool>,
    /// While the release made up for the page is being delivered. It passes back through the same handler.
    closing: Cell<bool>,
}

impl PrimaryButton {
    /// A press the page is about to get. If the one before it was never ended, `close` runs first to give the page its
    /// release.
    pub fn press(&self, close: impl FnOnce()) {
        if self.down.replace(true) {
            self.closing.set(true);
            close();
            self.closing.set(false);
        }
    }

    /// A release the page is about to get. The one made up for it is not counted: the press it makes room for follows.
    pub fn release(&self) {
        if !self.closing.get() {
            self.down.set(false);
        }
    }

    /// Whether the event at hand is the made-up release passing back through the handler.
    pub fn is_closing(&self) -> bool {
        self.closing.get()
    }
}

/// The release of the press `event` is, for the page: the same event, now a release with its button counted as down.
fn release_for(press: &gdk::Event) -> Option<gdk::Event> {
    let mut release = press.clone();
    let button = release.downcast_mut::<gdk::EventButton>()?;
    let raw = button.as_mut();
    raw.type_ = gdk::ffi::GDK_BUTTON_RELEASE;
    raw.state |= gdk::ModifierType::BUTTON1_MASK.bits();
    Some(release)
}

/// The cursor the page had when the pointer entered the band, put back when it leaves.
struct PageCursor(Option<gdk::Cursor>);

/// The window the web view is in, where it can be resized now: not maximised, not full screen.
fn resizable_window(webview: &webkit2gtk::WebView) -> Option<gtk::Window> {
    let window = webview.toplevel()?.downcast::<gtk::Window>().ok()?;
    let full_screen = window.window()?.state().contains(gdk::WindowState::FULLSCREEN);
    (window.is_resizable() && !window.is_maximized() && !full_screen).then_some(window)
}

/// The edge under the pointer, from its position on the screen and the window's. Wayland tells no window where it is,
/// and GDK then counts both from the window's own corner, so the difference holds there too.
fn edge_under(window: &gtk::Window, event: &gdk::Event) -> Option<(WindowEdge, f64, f64)> {
    let surface = window.window()?;
    let (root_x, root_y) = event.root_coords()?;
    let (left, top) = surface.position();
    let edge = edge_at(
        root_x - f64::from(left),
        root_y - f64::from(top),
        f64::from(surface.width()),
        f64::from(surface.height()),
    )?;
    Some((edge, root_x, root_y))
}

fn show_edge_cursor(webview: &webkit2gtk::WebView, held: &RefCell<Option<PageCursor>>, edge: WindowEdge) {
    let Some(surface) = webview.window() else { return };
    held.borrow_mut().get_or_insert_with(|| PageCursor(surface.cursor()));
    surface.set_cursor(gdk::Cursor::from_name(&surface.display(), cursor_name(edge)).as_ref());
}

fn restore_page_cursor(webview: &webkit2gtk::WebView, held: &RefCell<Option<PageCursor>>) {
    let Some(PageCursor(cursor)) = held.borrow_mut().take() else { return };
    if let Some(surface) = webview.window() {
        surface.set_cursor(cursor.as_ref());
    }
}

fn on_event(
    webview: &webkit2gtk::WebView,
    event: &gdk::Event,
    held: &RefCell<Option<PageCursor>>,
    primary: &PrimaryButton,
) -> glib::Propagation {
    if primary.is_closing() {
        return glib::Propagation::Proceed;
    }
    if event.button() != Some(gdk::BUTTON_PRIMARY) {
        return route(webview, event, held, &mut || {});
    }
    match event.event_type() {
        gdk::EventType::ButtonRelease => {
            primary.release();
            route(webview, event, held, &mut || {})
        }
        // The second and third press of a multiple click come after a release of their own, and again as the plain
        // press that is counted here. A press the window's edge takes is never given to the page, so it counts for nothing.
        gdk::EventType::ButtonPress => route(webview, event, held, &mut || {
            primary.press(|| match release_for(event) {
                Some(release) => {
                    webview.event(&release);
                }
                None => eprintln!("The page could not be given the release it missed"),
            });
        }),
        _ => route(webview, event, held, &mut || {}),
    }
}

/// `before_page` runs just before a plain press goes on to the page.
fn route(
    webview: &webkit2gtk::WebView,
    event: &gdk::Event,
    held: &RefCell<Option<PageCursor>>,
    before_page: &mut dyn FnMut(),
) -> glib::Propagation {
    use gdk::EventType::{ButtonPress, DoubleButtonPress, EnterNotify, LeaveNotify, MotionNotify, TripleButtonPress};
    let kind = event.event_type();
    if kind == LeaveNotify {
        restore_page_cursor(webview, held);
        return glib::Propagation::Proceed;
    }
    if kind == EnterNotify {
        BY_HAND.set(None);
    }
    let press = matches!(kind, ButtonPress | DoubleButtonPress | TripleButtonPress);
    if !press && kind != MotionNotify {
        return glib::Propagation::Proceed;
    }
    // A drag the page started (a divider, a selection, a tab) stays the page's when it reaches the window's edge.
    let dragging = kind == MotionNotify
        && event.state().is_some_and(|state| {
            state.intersects(gdk::ModifierType::BUTTON1_MASK | gdk::ModifierType::BUTTON2_MASK | gdk::ModifierType::BUTTON3_MASK)
        });
    if kind == MotionNotify && !dragging {
        BY_HAND.set(None);
    }
    let under = (!dragging).then(|| resizable_window(webview)).flatten().and_then(|window| {
        edge_under(&window, event).map(|at| (window, at))
    });
    let Some((window, (edge, root_x, root_y))) = under else {
        restore_page_cursor(webview, held);
        if kind == ButtonPress {
            before_page();
        }
        return glib::Propagation::Proceed;
    };
    if kind == MotionNotify {
        show_edge_cursor(webview, held, edge);
        return glib::Propagation::Stop;
    }
    if event.button() != Some(gdk::BUTTON_PRIMARY) {
        return glib::Propagation::Proceed;
    }
    // The second and third press of a multiple click arrive twice, as themselves and as a plain press.
    if kind == ButtonPress {
        BY_HAND.set(Some(Instant::now()));
        window.begin_resize_drag(edge, gdk::BUTTON_PRIMARY as i32, root_x as i32, root_y as i32, event.time());
    }
    glib::Propagation::Stop
}

pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let installed = window.with_webview(|platform| {
        let held = RefCell::new(None);
        let primary = PrimaryButton::default();
        platform.inner().connect_event(move |webview, event| on_event(webview, event, &held, &primary));
    });
    if let Err(error) = installed {
        eprintln!("The window's resize edges could not be set up: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: f64 = 1000.0;
    const H: f64 = 700.0;

    #[test]
    fn every_edge_and_corner_resizes_its_own_way() {
        let last = 0.5;
        for (x, y, edge) in [
            (500.0, 0.0, WindowEdge::North),
            (500.0, H - last, WindowEdge::South),
            (0.0, 350.0, WindowEdge::West),
            (W - last, 350.0, WindowEdge::East),
            (0.0, 0.0, WindowEdge::NorthWest),
            (W - last, 0.0, WindowEdge::NorthEast),
            (0.0, H - last, WindowEdge::SouthWest),
            (W - last, H - last, WindowEdge::SouthEast),
        ] {
            assert_eq!(edge_at(x, y, W, H), Some(edge), "at {x},{y}");
        }
    }

    #[test]
    fn a_corner_reaches_along_both_of_its_edges() {
        assert_eq!(edge_at(CORNER - 1.0, 1.0, W, H), Some(WindowEdge::NorthWest));
        assert_eq!(edge_at(1.0, CORNER - 1.0, W, H), Some(WindowEdge::NorthWest));
        assert_eq!(edge_at(CORNER, 1.0, W, H), Some(WindowEdge::North));
        assert_eq!(edge_at(1.0, CORNER, W, H), Some(WindowEdge::West));
        assert_eq!(edge_at(W - CORNER, H - 1.0, W, H), Some(WindowEdge::SouthEast));
        assert_eq!(edge_at(W - 1.0, H - CORNER, W, H), Some(WindowEdge::SouthEast));
    }

    #[test]
    fn the_band_is_the_same_depth_on_every_side_and_the_rest_is_the_pages() {
        assert_eq!(edge_at(EDGE - 1.0, 350.0, W, H), Some(WindowEdge::West));
        assert_eq!(edge_at(EDGE, 350.0, W, H), None);
        assert_eq!(edge_at(W - EDGE, 350.0, W, H), Some(WindowEdge::East));
        assert_eq!(edge_at(W - EDGE - 1.0, 350.0, W, H), None);
        assert_eq!(edge_at(500.0, EDGE, W, H), None);
        assert_eq!(edge_at(500.0, H - EDGE - 1.0, W, H), None);
        assert_eq!(edge_at(EDGE, EDGE, W, H), None, "inside a corner is not its edge");
    }

    /// The press the page gets, as the handler gives it: with the release of the one before first, if that was not ended.
    fn press(primary: &PrimaryButton) -> bool {
        let mut closed = false;
        primary.press(|| {
            closed = true;
            // The made-up release comes back through the handler on its way to the page.
            assert!(primary.is_closing());
            primary.release();
        });
        closed
    }

    #[test]
    fn a_press_after_an_unended_press_gets_the_release_first_every_time() {
        let primary = PrimaryButton::default();
        assert!(!press(&primary), "the first press has nothing before it");
        assert!(press(&primary), "the compositor kept the release of the first");
        assert!(press(&primary), "and of the second: the made-up release must not read as the page's own");
        assert!(press(&primary));
        assert!(!primary.is_closing());
    }

    #[test]
    fn a_release_of_the_pages_own_leaves_nothing_to_close() {
        let primary = PrimaryButton::default();
        press(&primary);
        primary.release();
        assert!(!press(&primary));
        primary.release();
        primary.release();
        assert!(!press(&primary), "a release with no press is no harm");
    }

    #[test]
    fn a_press_the_edge_took_is_never_counted() {
        let primary = PrimaryButton::default();
        // The edge's press never reaches `press`: the page's view of the button is as it was.
        primary.release();
        assert!(!press(&primary));
    }

    #[test]
    fn each_edge_names_its_own_cursor() {
        let edges = [
            WindowEdge::NorthWest, WindowEdge::North, WindowEdge::NorthEast, WindowEdge::West,
            WindowEdge::East, WindowEdge::SouthWest, WindowEdge::South, WindowEdge::SouthEast,
        ];
        let names: std::collections::HashSet<_> = edges.into_iter().map(cursor_name).collect();
        assert_eq!(names.len(), edges.len());
        assert!(!names.contains("default"));
    }
}
