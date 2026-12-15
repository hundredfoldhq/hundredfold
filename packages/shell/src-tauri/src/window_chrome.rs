//! What the main window draws of its own, and what it leaves to the page.
//!
//! The page owns the top row of the window: its sidebar header and each pane's tab strip are the
//! title bar, so the operating system's is not drawn.
//!
//! - macOS keeps the native window buttons ("traffic lights") and lets the page draw under them:
//!   an overlay title bar with the title hidden, the buttons placed so they sit on the middle of
//!   the page's top row. The page keeps clear of them: the icon rail widens past their right edge,
//!   and a window too narrow for the rail gives them a row of their own.
//! - Windows and Linux draw no frame at all. The page draws minimise, maximise and close at the
//!   top right and moves the window by its empty top-row space. Resizing from the edges stays
//!   with the toolkit: tao answers a press on the outer few pixels of an undecorated GTK window
//!   by starting a resize, and Windows keeps the sizing border of a window without a title bar.
//!
//! The row's height is the page's `--window-top-row-height` (`window-chrome.css`); a shell test
//! keeps the two equal, so the buttons line up with the tabs.

/// The page's top row, in logical pixels: its panes' 34px bars sit 8px below the window's edge, so
/// the row is 42px and the tabs' middle is 25px down.
#[cfg_attr(not(test), allow(dead_code))]
pub const TOP_ROW_HEIGHT: f64 = 42.0;
pub const TOP_ROW_MIDDLE: f64 = 25.0;

/// Where the macOS window buttons go: the close button's left edge (the three buttons then end
/// `TRAFFIC_LIGHTS_WIDTH` further right, a little past the page's 56px icon rail, which widens to keep
/// the first pane clear of them: `--window-controls-inset-left` in `window-chrome.css`), and the vertical
/// middle of the buttons measured from the top of the window (tao's `traffic_light_position` takes that
/// as its y).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const TRAFFIC_LIGHT_X: f64 = 10.0;
/// What the three buttons span, from the close button's left edge to the zoom button's right edge.
#[cfg_attr(not(test), allow(dead_code))]
pub const TRAFFIC_LIGHTS_WIDTH: f64 = 54.0;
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

#[cfg(desktop)]
pub fn apply<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::webview::WebviewWindowBuilder<'a, R, M>,
) -> tauri::webview::WebviewWindowBuilder<'a, R, M> {
    let builder = builder.decorations(settings().decorations);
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
        ))
        .build()
        .unwrap();
        assert_eq!(window.is_decorated().unwrap(), settings().decorations);
    }
}
