//! Opening a link in the user's default browser.
//!
//! The opener plugin starts `xdg-open` for a URL. A launcher run from a click that way carries no
//! activation token, so on Linux the desktop (KDE, GNOME, sway) will not let the browser it reaches take
//! the focus and the page loads behind the app. On Linux the link goes through GTK instead, which asks
//! the display server for a token from the click that is being handled (a startup-notification id on
//! X11, an `xdg-activation` token on Wayland) and hands it to the browser with the URL. macOS and
//! Windows already bring the browser forward when they launch it, so they keep the plugin.
//!
//! On Android the plugin waits for an answer that is given on the main thread, which is where the web view asks whether
//! to follow a link: called there, it waited for ever and the app froze. So there the link is opened from another thread.

use tauri::{AppHandle, Runtime, Url};
use tauri_plugin_opener::OpenerExt;

pub fn open<R: Runtime>(app: &AppHandle<R>, url: &Url) {
    #[cfg(target_os = "linux")]
    if open_with_activation(app, url) {
        return;
    }
    #[cfg(target_os = "android")]
    {
        let (app, url) = (app.clone(), url.clone());
        std::thread::spawn(move || open_with_plugin(&app, &url));
    }
    #[cfg(not(target_os = "android"))]
    open_with_plugin(app, url);
}

fn open_with_plugin<R: Runtime>(app: &AppHandle<R>, url: &Url) {
    if let Err(error) = app.opener().open_url(url.as_str(), None::<&str>) {
        eprintln!("The link could not be opened: {error}");
    }
}

/// Hands the URL to the default handler with the activation token of the click in progress.
/// False when GTK could not do it (not on its thread, or no handler answered), so the caller falls back.
#[cfg(target_os = "linux")]
fn open_with_activation<R: Runtime>(app: &AppHandle<R>, url: &Url) -> bool {
    use crate::MAIN_WINDOW;
    use tauri::Manager;

    // Both callers run inside the web view's own navigation callbacks, on the GTK thread; anything else
    // must not touch GTK.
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
