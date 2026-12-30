//! Opening a link in the user's default browser.
//!
//! The opener plugin starts `xdg-open` for a URL. A launcher run from a click that way carries no
//! activation token, so on Linux the desktop (KDE, GNOME, sway) will not let the browser it reaches take
//! the focus and the page loads behind the app. On Linux the link goes through GTK instead, which asks
//! the display server for a token from the click that is being handled (a startup-notification id on
//! X11, an `xdg-activation` token on Wayland) and hands it to the browser with the URL. macOS and
//! Windows already bring the browser forward when they launch it, so they keep the plugin.
//!
//! On Android a plain request to open an address this app handles comes straight back to the app, so that
//! one is sent to a browser (android_browser.rs). That does not go through the plugin, which must not be called here on
//! Android: it waits for an answer given on the main thread, where the web view asks whether to follow a link, and the
//! app froze.

use tauri::{AppHandle, Runtime, Url};
#[cfg(not(target_os = "android"))]
use tauri_plugin_opener::OpenerExt;

pub fn open<R: Runtime>(app: &AppHandle<R>, url: &Url) {
    // The address is left out of the log: it may hold something private.
    if launch(app, url).is_err() {
        eprintln!("The link could not be opened");
    }
}

/// Hands the address to a browser, and says whether something took it.
pub fn launch<R: Runtime>(app: &AppHandle<R>, url: &Url) -> Result<(), ()> {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        crate::android_browser::open(url.as_str())
    }
    #[cfg(not(target_os = "android"))]
    {
        #[cfg(target_os = "linux")]
        if open_with_activation(app, url) {
            return Ok(());
        }
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|_| ())
    }
}

/// Hands the URL to the default handler with the activation token of the click in progress.
/// False when GTK could not do it (not on its thread, or no handler answered), so the caller falls back.
#[cfg(target_os = "linux")]
fn open_with_activation<R: Runtime>(app: &AppHandle<R>, url: &Url) -> bool {
    use crate::MAIN_WINDOW;
    use tauri::Manager;

    // Every caller runs on the GTK thread (the web view's navigation callbacks and a command that is not
    // `async`); anything else must not touch GTK.
    if !gtk::is_initialized_main_thread() {
        return false;
    }
    // The window the click came from: the token is requested for its input.
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .and_then(|window| window.gtk_window().ok());
    match gtk::show_uri_on_window(window.as_ref(), url.as_str(), gtk::current_event_time()) {
        Ok(()) => true,
        Err(error) => {
            eprintln!("The link could not be opened with an activation token: {error}");
            false
        }
    }
}
