//! The page custom apps run in (docs/internals/app-frames.md).
//!
//! An app's code is nobody's but its author's, and the dashboard holds the shell's bridge, so the code runs in a
//! frame of `app-frame.html` instead. That page alone is served with a policy of its own, in place of the dashboard's:
//! it may load app code from a `blob:`, and it may reach nothing. The policy sandboxes it too, so it has an origin of
//! its own even if it is ever opened outside a frame.
//!
//! The shell's bridge and its IPC key reach the shell's own page only (`APP_FRAME_ENTRY` in lib.rs), so a frame has
//! neither; the dashboard's policy keeps a frame on the app's own pages.

use tauri::http::header::{HeaderMap, HeaderValue, ACCESS_CONTROL_ALLOW_ORIGIN, CONTENT_SECURITY_POLICY};

pub const PAGE_PATH: &str = "/app-frame.html";

/// The frame page's policy, for a shell whose own pages are served from `$shell`. Named because `'self'` matches nothing
/// in a sandboxed page in WebKit.
///
/// `'unsafe-eval'` costs nothing here: the page exists to run the app's code, and what holds it is what it cannot
/// reach. `connect-src 'none'` leaves it no network, so what it asks of the gateway goes through the dashboard.
macro_rules! policy {
    ($shell:literal) => {
        concat!(
            "sandbox allow-scripts allow-forms allow-modals; ",
            "default-src 'none'; ",
            "script-src ", $shell, "/app-frame.js blob: 'unsafe-eval'; ",
            "style-src ", $shell, " 'unsafe-inline'; ",
            "img-src ", $shell, " data: blob:; ",
            "media-src data: blob:; ",
            "font-src ", $shell, " data:; ",
            "worker-src blob:; ",
            "connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; ",
            "frame-ancestors ", $shell
        )
    };
}

/// Android's web view has no custom schemes, so there the shell's pages are at an address of its own on this device
/// (`OwnPage.ORIGIN` in the Android project).
#[cfg(any(target_os = "android", test))]
const ANDROID_POLICY: &str = policy!("http://tauri.localhost");
/// Linux, iPhone and iPad: WebKit, with the shell's pages on its own scheme.
#[cfg(any(target_os = "linux", target_os = "ios", test))]
const WEBKIT_POLICY: &str = policy!("tauri://localhost");

#[cfg(target_os = "android")]
pub const POLICY: &str = ANDROID_POLICY;
#[cfg(any(target_os = "linux", target_os = "ios"))]
pub const POLICY: &str = WEBKIT_POLICY;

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
    use super::{serve, ANDROID_POLICY, PAGE_PATH, POLICY, WEBKIT_POLICY};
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
        for (policy, shell) in [(WEBKIT_POLICY, "tauri://localhost"), (ANDROID_POLICY, "http://tauri.localhost")] {
            let directives: Vec<&str> = policy.split("; ").collect();
            assert!(directives.contains(&"sandbox allow-scripts allow-forms allow-modals"));
            assert!(!policy.contains("allow-same-origin"));
            assert!(!policy.contains("allow-top-navigation"));
            assert!(!policy.contains("allow-popups"));
            assert!(directives.contains(&"default-src 'none'"));
            assert!(directives.contains(&"connect-src 'none'"));
            assert!(directives.contains(&"frame-src 'none'"));
            assert!(directives.contains(&format!("script-src {shell}/app-frame.js blob: 'unsafe-eval'").as_str()));
            assert!(directives.contains(&format!("frame-ancestors {shell}").as_str()));
        }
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
