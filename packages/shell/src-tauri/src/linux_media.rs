//! Microphone access for the page on Linux.
//!
//! WebKitGTK refuses every `getUserMedia` request the embedder does not answer, and the shell's web view
//! is not told to answer them: the page asked for the microphone and always got `NotAllowedError`, which
//! voice mode reported as a denied microphone however the system was set up. The web view also ships with
//! media capture switched off in some builds, so the page may not see `navigator.mediaDevices` at all.
//! This turns capture on and answers an audio-only request from the bundled page with a yes. The window
//! only ever shows the bundled page (`navigation::decide` sends every other address out to the browser),
//! so the page asking is always the app itself. Camera and screen requests stay refused.

use tauri::{Runtime, WebviewWindow};
use webkit2gtk::{
    glib::object::Cast, PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
    UserMediaPermissionRequestExt, WebViewExt,
};

/// Whether a media request is one the shell answers with a yes: a microphone alone, never a camera.
pub fn allows_capture(audio: bool, video: bool) -> bool {
    audio && !video
}

pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let installed = window.with_webview(|platform| {
        let webview = platform.inner();
        if let Some(settings) = WebViewExt::settings(&webview) {
            settings.set_enable_media_stream(true);
        }
        webview.connect_permission_request(|_, request| {
            let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else {
                // Not a media request (location, notifications and the rest): WebKit's own answer stands.
                return false;
            };
            if allows_capture(media.is_for_audio_device(), media.is_for_video_device()) {
                request.allow();
            } else {
                request.deny();
            }
            true
        });
    });
    if let Err(error) = installed {
        eprintln!("The window's microphone permission could not be set up: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_yes_to_a_microphone_alone() {
        assert!(allows_capture(true, false));
    }

    #[test]
    fn refuses_a_camera_with_or_without_a_microphone() {
        assert!(!allows_capture(true, true));
        assert!(!allows_capture(false, true));
    }

    #[test]
    fn refuses_a_request_for_nothing() {
        assert!(!allows_capture(false, false));
    }
}
