//! Links the shell is opened with. It holds the newest one and tells the page it is waiting; the page takes it and
//! decides what it means (specs/023-app-links/design.md).
//!
//! The link stays in the slot until it is taken, so one that arrives before the page listens, or while the page is
//! starting again, is not lost. A link is never logged: its query may hold something private.

use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Url, WebviewWindow};
use tauri_plugin_deep_link::DeepLinkExt;

use crate::{
    commands::{confine, NativeError},
    external_link, MAIN_WINDOW,
};

/// The longest link the shell keeps or opens.
const MAX_LINK_BYTES: usize = 8 * 1024;
/// What the page listens for (the bridge's `links.onWaiting`).
const WAITING_EVENT: &str = "app-link://waiting";

/// The newest link not yet taken.
#[derive(Default)]
pub struct PendingLink(Mutex<Option<String>>);

impl PendingLink {
    fn slot(&self) -> MutexGuard<'_, Option<String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps `link`, over any not yet taken. False for one too long to keep.
    fn put(&self, link: &str) -> bool {
        if link.len() > MAX_LINK_BYTES {
            return false;
        }
        *self.slot() = Some(link.to_owned());
        true
    }

    fn take(&self) -> Option<String> {
        self.slot().take()
    }
}

pub fn watch<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    app.deep_link()
        .on_open_url(move |event| receive(&handle, &event.urls()));

    // A cold start delivers the URL before any handler can exist, so the
    // pending one is asked for as well as subscribed to.
    match app.deep_link().get_current() {
        Ok(Some(urls)) => receive(app, &urls),
        Ok(None) => {}
        // The error is left out: it can quote the link.
        Err(_) => eprintln!("could not read the link that started the shell"),
    }
}

fn receive<R: Runtime>(app: &AppHandle<R>, urls: &[Url]) {
    let Some(link) = urls.first() else { return };
    if !app.state::<PendingLink>().put(link.as_str()) {
        eprintln!("a link longer than {MAX_LINK_BYTES} bytes was ignored");
        return;
    }
    if app.emit_to(MAIN_WINDOW, WAITING_EVENT, ()).is_err() {
        eprintln!("the page could not be told that a link is waiting");
    }
}

#[tauri::command]
pub fn app_link_take<R: Runtime>(
    window: WebviewWindow<R>,
    pending: State<'_, PendingLink>,
) -> Result<Option<String>, NativeError> {
    confine(&window)?;
    Ok(pending.take())
}

#[derive(Deserialize)]
pub struct OpenInput {
    url: String,
}

/// The address `open_in_browser` may hand on: `https` and nothing else.
fn browser_address(raw: &str) -> Result<Url, NativeError> {
    if raw.len() > MAX_LINK_BYTES {
        return Err(NativeError::invalid_request());
    }
    Url::parse(raw)
        .ok()
        .filter(|url| url.scheme() == "https")
        .ok_or_else(NativeError::invalid_request)
}

/// Not `async`: on Linux the hand-off to the browser has to run on the GTK thread.
#[tauri::command]
pub fn app_link_open_in_browser<R: Runtime>(
    window: WebviewWindow<R>,
    input: OpenInput,
) -> Result<(), NativeError> {
    confine(&window)?;
    let url = browser_address(&input.url)?;
    external_link::launch(window.app_handle(), &url).map_err(|_| NativeError::open_failed())
}

#[cfg(test)]
mod tests {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    use super::{
        app_link_open_in_browser, app_link_take, browser_address, OpenInput, PendingLink,
        MAX_LINK_BYTES,
    };
    use crate::commands::NativeError;

    #[test]
    fn the_slot_keeps_only_the_newest_link_and_forgets_a_taken_one() {
        let pending = PendingLink::default();
        assert_eq!(pending.take(), None);
        assert!(pending.put("hundredfold://org"));
        assert!(pending.put("hundredfold://logs"));
        assert_eq!(pending.take().as_deref(), Some("hundredfold://logs"));
        assert_eq!(pending.take(), None);
    }

    #[test]
    fn a_link_over_the_cap_is_not_kept() {
        let pending = PendingLink::default();
        let longest = "a".repeat(MAX_LINK_BYTES);
        assert!(pending.put(&longest));
        assert!(!pending.put(&"b".repeat(MAX_LINK_BYTES + 1)));
        assert_eq!(pending.take(), Some(longest));
    }

    #[test]
    fn both_commands_are_confined_to_the_local_main_window() {
        let app = tauri::test::mock_builder()
            .manage(PendingLink::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        assert!(app.state::<PendingLink>().put("hundredfold://org"));
        let window = |label: &str, url: &str| {
            WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url.parse().expect("URL")))
                .build()
                .expect("window")
        };
        let denied = |error: Option<NativeError>| error.is_some_and(|error| error.code == "denied");
        for window in [
            window("main", "https://example.com/"),
            window("other", "tauri://localhost/"),
        ] {
            assert!(denied(
                app_link_take(window.clone(), app.state::<PendingLink>()).err()
            ));
            let input = OpenInput {
                url: "https://example.com/".into(),
            };
            assert!(denied(app_link_open_in_browser(window, input).err()));
        }
        assert_eq!(
            app.state::<PendingLink>().take().as_deref(),
            Some("hundredfold://org"),
            "a refused take leaves the link"
        );
    }

    #[test]
    fn only_https_goes_to_the_browser() {
        assert!(browser_address("https://gateway.example/chat/1?q=2").is_ok());
        assert!(browser_address("HTTPS://gateway.example").is_ok());
        for refused in [
            "http://gateway.example/",
            "javascript:alert(1)",
            "file:///etc/hosts",
            "intent://gateway.example/#Intent;end",
            "hundredfold://org",
            "//gateway.example/",
            "not an address",
            "",
        ] {
            assert!(browser_address(refused).is_err(), "{refused}");
        }
        let long = format!("https://gateway.example/{}", "a".repeat(MAX_LINK_BYTES));
        assert!(browser_address(&long).is_err());
    }
}
