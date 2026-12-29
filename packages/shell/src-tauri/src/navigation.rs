use tauri::Url;

#[derive(Debug, Eq, PartialEq)]
pub enum NavigationDecision {
    Local,
    External,
    Deny,
}

pub fn decide(url: &Url) -> NavigationDecision {
    // `tauri.localhost` is the shell's own address on Windows and Android only. Anywhere else it is an ordinary name
    // for this computer, and a page served there on any port must not take the window.
    let own_localhost = cfg!(any(windows, target_os = "android"))
        && matches!(url.scheme(), "http" | "https")
        && url.host_str() == Some("tauri.localhost");
    if own_localhost || (url.scheme(), url.host_str()) == ("tauri", Some("localhost")) {
        NavigationDecision::Local
    } else if matches!(url.scheme(), "http" | "https") {
        NavigationDecision::External
    } else {
        NavigationDecision::Deny
    }
}

#[cfg(test)]
mod tests {
    use super::{decide, NavigationDecision};
    use tauri::Url;

    #[test]
    fn a_loopback_name_takes_the_window_only_where_it_is_the_shell() {
        let expected = if cfg!(any(windows, target_os = "android")) {
            NavigationDecision::Local
        } else {
            NavigationDecision::External
        };
        for url in ["http://tauri.localhost/", "http://tauri.localhost:8080/pair"] {
            assert_eq!(decide(&Url::parse(url).unwrap()), expected, "{url}");
        }
    }

    #[test]
    fn only_bundled_routes_stay_in_the_webview() {
        assert_eq!(
            decide(&Url::parse("tauri://localhost/org").unwrap()),
            NavigationDecision::Local
        );
        assert_eq!(
            decide(&Url::parse("https://example.com/").unwrap()),
            NavigationDecision::External
        );
        assert_eq!(
            decide(&Url::parse("http://192.168.1.20:7779/").unwrap()),
            NavigationDecision::External
        );
        assert_eq!(
            decide(&Url::parse("javascript:alert(1)").unwrap()),
            NavigationDecision::Deny
        );
    }
}
