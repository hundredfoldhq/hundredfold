//! What the main window draws of its own, and what it leaves to the page.
//!
//! The page owns the top row of the window: its sidebar header and each pane's tab strip are the
//! title bar, so the operating system's is not drawn.
//!
//! - macOS keeps the native window buttons ("traffic lights") and lets the page draw under them:
//!   an overlay title bar with the title hidden, the buttons placed so they sit on the middle of
//!   the page's top row. The page keeps clear of them: the first pane is notched out where they overhang
//!   it, and a window too narrow for the rail gives them a row of their own.
//! - Windows and Linux draw no frame at all. The page draws minimise, maximise and close at the
//!   top right and moves the window by its empty top-row space. Windows keeps the sizing border of
//!   a window without a title bar; on Linux the shell answers the edges itself (`linux_resize.rs`).
//! - The corners of a window that is not maximised or snapped are rounded. macOS and Windows 11 round them; Linux
//!   leaves them to the window, so there it is transparent and the page clips itself (`page_rounds_corners`).
//!
//! The row's height is the page's `--window-top-row-height` (`window-chrome.css`); a shell test
//! keeps the two equal, so the buttons line up with the tabs.

/// The page's top row, in logical pixels: its panes' 34px bars sit 8px below the window's edge, so
/// the row is 42px and the tabs' middle is 25px down.
#[cfg_attr(not(test), allow(dead_code))]
pub const TOP_ROW_HEIGHT: f64 = 42.0;
pub const TOP_ROW_MIDDLE: f64 = 25.0;

/// Where the macOS window buttons go: the close button's left edge (the three buttons then end 54px
/// further right, a little past the page's 56px icon rail, into the first pane's corner, which the page
/// notches out for them: `--window-controls-notch` in `window-chrome.css`), and the vertical middle of the
/// buttons measured from the top of the window (tao's `traffic_light_position` takes that as its y).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const TRAFFIC_LIGHT_X: f64 = 10.0;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const TRAFFIC_LIGHT_CENTER_Y: f64 = TOP_ROW_MIDDLE;

/// How the platform's window frame is treated. The page reads the same split from the platform
/// the bridge names (`window-chrome.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settings {
    /// Whether the operating system draws the window's frame and title bar.
    pub decorations: bool,
    /// macOS only: the title bar is drawn over the page (buttons kept, title hidden).
    pub overlay_title_bar: bool,
}

pub const fn settings() -> Settings {
    Settings {
        // macOS needs decorations for its overlay title bar; Windows and Linux draw none. Other
        // targets (mobile) never ask: they have no window frame to configure.
        decorations: cfg!(target_os = "macos") || !cfg!(any(target_os = "windows", target_os = "linux")),
        overlay_title_bar: cfg!(target_os = "macos"),
    }
}

/// Whether the page rounds the window's corners: on Linux, where the screen can show what is behind a window.
/// Without a compositor (a bare X11 session) a transparent corner is drawn black, so the corners stay square.
#[cfg(desktop)]
pub fn page_rounds_corners() -> bool {
    #[cfg(target_os = "linux")]
    {
        gtk::is_initialized()
            && gtk::gdk::Screen::default().is_some_and(|screen| screen.is_composited() && screen.rgba_visual().is_some())
    }
    #[cfg(not(target_os = "linux"))]
    false
}

/// Keeps `is_fullscreen` true to the window on Linux. The toolkit remembers only the full screen the app asked for, so
/// one the person gets from the window manager (its menu, a shortcut) went unseen and the page left the corners round.
/// Asking for the state the window already has changes nothing but that record; the page then reads it again.
#[cfg(target_os = "linux")]
pub fn follow_full_screen<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use gtk::{gdk::WindowState, glib, prelude::*};
    let Ok(gtk_window) = window.gtk_window() else {
        eprintln!("The window's full screen state could not be followed");
        return;
    };
    let target = window.clone();
    gtk_window.connect_window_state_event(move |_, event| {
        if event.changed_mask().contains(WindowState::FULLSCREEN) {
            let full_screen = event.new_window_state().contains(WindowState::FULLSCREEN);
            if target.is_fullscreen().is_ok_and(|known| known != full_screen) {
                let followed = target
                    .set_fullscreen(full_screen)
                    .and_then(|()| target.eval("window.dispatchEvent(new Event('resize'))"));
                if let Err(error) = followed {
                    eprintln!("The window's full screen state could not be followed: {error}");
                }
            }
        }
        glib::Propagation::Proceed
    });
}

/// Clears the corners a window had while they were square, once the page has rounded them.
///
/// The page rounds them with the resize itself (window-chrome-state.ts), but the web view can put its last square frame
/// on screen at the new size first (seen at a display scale of 1.5). It never clears what the page then leaves out, and
/// only a new size gives it a fresh surface. So the web view, not the window, is a pixel shorter for a moment.
#[cfg(target_os = "linux")]
pub fn clear_corners<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use gtk::{glib, prelude::*};
    use std::time::Duration;
    const PAINTED: Duration = Duration::from_millis(300);
    const FRESH: Duration = Duration::from_millis(50);
    let asked = window.with_webview(|platform| {
        let webview = platform.inner();
        glib::timeout_add_local_once(PAINTED, move || {
            webview.set_margin_bottom(1);
            glib::timeout_add_local_once(FRESH, move || webview.set_margin_bottom(0));
        });
    });
    if let Err(error) = asked {
        eprintln!("The window's corners could not be cleared: {error}");
    }
}

/// Clears the corners each time the window stops being maximised or full screen (`linux_snap` does for a snapped one).
#[cfg(target_os = "linux")]
pub fn clear_corners_after_filling<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use gtk::{gdk::WindowState, glib, prelude::*};
    let Ok(gtk_window) = window.gtk_window() else {
        eprintln!("The window's maximised state could not be followed");
        return;
    };
    let target = window.clone();
    gtk_window.connect_window_state_event(move |_, event| {
        let filled = WindowState::MAXIMIZED | WindowState::FULLSCREEN;
        if event.changed_mask().intersects(filled) && !event.new_window_state().intersects(filled) {
            clear_corners(&target);
        }
        glib::Propagation::Proceed
    });
}

#[cfg(desktop)]
pub fn apply<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::webview::WebviewWindowBuilder<'a, R, M>,
    page_rounds_corners: bool,
) -> tauri::webview::WebviewWindowBuilder<'a, R, M> {
    let builder = builder.decorations(settings().decorations);
    #[cfg(target_os = "linux")]
    let builder = builder.transparent(page_rounds_corners);
    #[cfg(not(target_os = "linux"))]
    let _ = page_rounds_corners;
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(
            TRAFFIC_LIGHT_X,
            TRAFFIC_LIGHT_CENTER_Y,
        ));
    builder
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_desktop_target_gets_its_frame_treatment() {
        let settings = settings();
        if cfg!(target_os = "macos") {
            assert!(settings.decorations, "the overlay title bar needs the native frame");
            assert!(settings.overlay_title_bar);
        } else if cfg!(any(target_os = "windows", target_os = "linux")) {
            assert!(!settings.decorations, "the page draws the title bar here");
            assert!(!settings.overlay_title_bar);
        } else {
            assert!(settings.decorations, "mobile windows are not ours to restyle");
            assert!(!settings.overlay_title_bar);
        }
    }

    #[test]
    fn the_traffic_lights_sit_on_the_middle_of_the_pane_bars() {
        const PANE_INSET: f64 = 8.0;
        const PANE_BAR: f64 = 34.0;
        assert_eq!(TOP_ROW_HEIGHT, PANE_INSET + PANE_BAR);
        assert_eq!(TRAFFIC_LIGHT_CENTER_Y, PANE_INSET + PANE_BAR / 2.0);
    }

    /// The builder is the part that reaches the window: a window built through `apply` must carry
    /// the treatment the table above names, on whichever desktop the tests run.
    #[cfg(desktop)]
    #[test]
    fn apply_reaches_the_window_builder() {
        use tauri::{
            test::{mock_builder, mock_context, noop_assets},
            webview::WebviewWindowBuilder,
            WebviewUrl,
        };
        let app = mock_builder().build(mock_context(noop_assets())).unwrap();
        let window = apply(WebviewWindowBuilder::new(
            &app,
            "chrome-test",
            WebviewUrl::App("index.html".into()),
        ), false)
        .build()
        .unwrap();
        assert_eq!(window.is_decorated().unwrap(), settings().decorations);
    }
}
