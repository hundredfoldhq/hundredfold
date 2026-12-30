//! Pinch-zoom on Linux.
//!
//! WebKitGTK puts a zoom gesture of its own on every web view: two fingers on a trackpad or a
//! touchscreen magnify the whole page, which pushes the app's fixed layout off the window. It is a page
//! scale, not the zoom level, so neither Tauri's zoom setting nor the page's viewport tag governs it
//! (macOS and Windows leave pinch-zoom off without help). The view keeps the gesture under a data key;
//! taking it out of event delivery leaves a pinch doing nothing to the page.

use gtk::{glib, prelude::*};
use tauri::{Runtime, WebviewWindow};
use webkit2gtk::WebView;

/// The key WebKitGTK stores its zoom gesture under on the web view.
const ZOOM_GESTURE_KEY: &str = "wk-view-zoom-gesture";

/// The web view's own zoom gesture, if this WebKitGTK has one where it is expected.
fn zoom_gesture(webview: &WebView) -> Option<gtk::EventController> {
    // SAFETY: WebKitGTK stores a `GtkGesture*`, which is a `GtkEventController*`, under this key and keeps
    // it alive as long as the view. The pointer is read as that type, and the wrapper takes its own reference.
    unsafe {
        let stored = webview.data::<gtk::ffi::GtkEventController>(ZOOM_GESTURE_KEY)?;
        Some(glib::translate::from_glib_none(stored.as_ptr()))
    }
}

/// Stops the view's zoom gesture from receiving events. `false` when there is no gesture to stop.
fn disable_pinch_zoom(webview: &WebView) -> bool {
    let Some(gesture) = zoom_gesture(webview) else {
        return false;
    };
    gesture.set_propagation_phase(gtk::PropagationPhase::None);
    true
}

pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let installed = window.with_webview(|platform| {
        if !disable_pinch_zoom(&platform.inner()) {
            eprintln!("The web view's zoom gesture was not found; pinch-zoom stays on");
        }
    });
    if let Err(error) = installed {
        eprintln!("The window's pinch-zoom could not be turned off: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Holds the key against the installed WebKitGTK: an upgrade that renamed it would turn pinch-zoom back on.
    #[test]
    #[ignore = "needs a display: xvfb-run cargo test -- --ignored"]
    fn takes_the_web_views_zoom_gesture_out_of_delivery() {
        gtk::init().expect("a display");
        let webview = WebView::new();
        assert!(disable_pinch_zoom(&webview), "WebKitGTK keeps no zoom gesture under {ZOOM_GESTURE_KEY}");
        let gesture = zoom_gesture(&webview).expect("the gesture is still the view's");
        assert_eq!(gesture.propagation_phase(), gtk::PropagationPhase::None);
    }
}
