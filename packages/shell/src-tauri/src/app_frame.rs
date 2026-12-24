//! The page custom apps run in (docs/internals/desktop-app-frames.md).
//!
//! An app's code is nobody's but its author's, and the dashboard holds the shell's bridge, so the code runs in a
//! frame of `app-frame.html` instead. That page alone is served with a policy of its own, in place of the dashboard's:
//! it may load app code from a `blob:`, and it may reach nothing. The policy sandboxes it too, so it has an origin of
//! its own even if it is ever opened outside a frame.
//!
//! The shell's bridge and its IPC key are injected into the top frame only (Tauri's initialization scripts), so a
//! frame has neither; `frame-src` of the dashboard's policy keeps a frame on the app's own pages.

use tauri::http::header::{HeaderMap, HeaderValue, ACCESS_CONTROL_ALLOW_ORIGIN, CONTENT_SECURITY_POLICY};

pub const PAGE_PATH: &str = "/app-frame.html";

/// Where the shell's own pages are served from: `tauri://localhost`, and on Windows the `.localhost` address.
/// Named one by one because `'self'` matches nothing in a sandboxed page in WebKit.
macro_rules! shell {
    ($path:literal) => {
        concat!(
            "tauri://localhost", $path, " ",
            "http://tauri.localhost", $path, " ",
            "https://tauri.localhost", $path
        )
    };
}

/// `'unsafe-eval'` costs nothing here: the page exists to run the app's code, and what holds it is what it cannot
/// reach. `connect-src 'none'` leaves it no network, so what it asks of the gateway goes through the dashboard.
pub const POLICY: &str = concat!(
    "sandbox allow-scripts allow-forms allow-modals; ",
    "default-src 'none'; ",
    "script-src ", shell!("/app-frame.js"), " blob: 'unsafe-eval'; ",
    "style-src ", shell!(""), " 'unsafe-inline'; ",
    "img-src ", shell!(""), " data: blob:; ",
    "media-src data: blob:; ",
    "font-src ", shell!(""), " data:; ",
    "worker-src blob:; ",
    "connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; ",
    "frame-ancestors ", shell!("")
);

/// Adjusts the headers of one of the shell's own files as it is served.
pub fn serve(path: &str, headers: &mut HeaderMap) {
    if path == PAGE_PATH {
        headers.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(POLICY));
    } else if path.ends_with(".woff2") {
        // A font is fetched with CORS, and the frame's origin is its own: these are the app's bundled faces.
        headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    }
}

#[cfg(test)]
mod tests {
    use super::{serve, PAGE_PATH, POLICY};
    use tauri::http::header::{HeaderMap, HeaderValue, ACCESS_CONTROL_ALLOW_ORIGIN, CONTENT_SECURITY_POLICY};

    fn served(path: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'self'"));
        serve(path, &mut headers);
        headers
    }

    #[test]
    fn only_the_frame_page_takes_the_frame_policy() {
        assert_eq!(served(PAGE_PATH)[CONTENT_SECURITY_POLICY], POLICY);
        for path in ["/", "/index.html", "/apps/app-frame.html", "/app-frame.html/x", "/app-frame.js"] {
            assert_eq!(served(path)[CONTENT_SECURITY_POLICY], "default-src 'self'", "{path}");
        }
    }

    #[test]
    fn the_frame_is_sandboxed_without_an_origin_and_reaches_no_network() {
        let directives: Vec<&str> = POLICY.split("; ").collect();
        assert!(directives.contains(&"sandbox allow-scripts allow-forms allow-modals"));
        assert!(!POLICY.contains("allow-same-origin"));
        assert!(!POLICY.contains("allow-top-navigation"));
        assert!(!POLICY.contains("allow-popups"));
        assert!(directives.contains(&"default-src 'none'"));
        assert!(directives.contains(&"connect-src 'none'"));
        assert!(directives.contains(&"frame-src 'none'"));
        // The dashboard's own policy names no `blob:` script; only the frame's does.
        let dashboard = include_str!("../tauri.conf.json");
        assert!(dashboard.contains("script-src 'self';"));
    }

    #[test]
    fn a_font_is_readable_from_the_frame_and_nothing_else_is() {
        assert_eq!(served("/assets/inter.woff2")[ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert!(!served("/assets/index.js").contains_key(ACCESS_CONTROL_ALLOW_ORIGIN));
        assert!(!served(PAGE_PATH).contains_key(ACCESS_CONTROL_ALLOW_ORIGIN));
    }
}
