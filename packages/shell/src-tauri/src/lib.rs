//! The bundled Hundredfold shell shared by desktop, iOS, and Android.

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
mod android_browser;
#[cfg(any(target_os = "linux", target_os = "android", target_os = "ios"))]
mod app_frame;
mod commands;
mod credentials;
mod deep_link;
#[cfg(desktop)]
mod display;
#[cfg(desktop)]
mod download;
mod external_link;
#[cfg(target_os = "ios")]
mod ios;
#[cfg(target_os = "linux")]
mod linux_keys;
#[cfg(target_os = "linux")]
mod linux_media;
#[cfg(target_os = "linux")]
mod linux_resize;
#[cfg(target_os = "linux")]
mod linux_snap;
#[cfg(target_os = "linux")]
mod linux_zoom;
#[cfg(desktop)]
mod local_gateway;
#[cfg(desktop)]
mod menu;
mod navigation;
mod origin;
#[cfg(desktop)]
mod probe;
#[cfg(desktop)]
mod shortcuts;
mod stream;
mod voice;
mod window_chrome;
mod workspace_state;

#[cfg(desktop)]
use tauri::webview::PageLoadEvent;
use tauri::{
    utils::config::WebviewUrl,
    webview::{NewWindowResponse, WebviewWindowBuilder},
};

const MAIN_WINDOW: &str = "main";

const BRIDGE_SCRIPT: &str = r#"
(() => {
  const internals = window.__TAURI_INTERNALS__;
  if (!internals || window.__HUNDREDFOLD_NATIVE__) return;
  /*corners*/
  /*drops*/
  // A Tauri channel numbers what it sends, and a message over 8 KB (a terminal snapshot) reaches the page by
  // a fetch that finishes after the small messages sent behind it. Tauri's own JS channel puts them back in
  // order by that number; this one has to, or a console's `ready` and first output would arrive ahead of the
  // snapshot they follow, and the snapshot would then overwrite them.
  class Channel {
    constructor(onmessage) {
      let next = 0;
      const pending = new Map();
      const deliver = (event) => {
        if (Object.prototype.hasOwnProperty.call(event, 'message')) onmessage(event.message);
        if (Object.prototype.hasOwnProperty.call(event, 'end')) internals.unregisterCallback(this.id);
      };
      this.id = internals.transformCallback((event) => {
        // Without a number (a shell older than the numbering) the message is delivered as it arrives.
        if (typeof event.index !== 'number') { deliver(event); return; }
        pending.set(event.index, event);
        while (pending.has(next)) {
          const ready = pending.get(next);
          pending.delete(next);
          next += 1;
          deliver(ready);
        }
      });
    }
    toJSON() { return `__CHANNEL__:${this.id}`; }
  }
  const invoke = (command, input) => internals.invoke(command, { input });
  Object.defineProperty(window, '__HUNDREDFOLD_NATIVE__', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({
      runtime: 'tauri',
      platform: '/*platform*/',
      pair: (input) => invoke('pair', input),
      request: (input) => invoke('request', input),
      stream: (input, onEvent) => {
        const on_event = new Channel(onEvent);
        return internals.invoke('stream', { input, onEvent: on_event });
      },
      forget: (input) => invoke('forget', input),
      links: Object.freeze({
        take: () => internals.invoke('app_link_take', {}),
        onWaiting: async (callback) => {
          const event = 'app-link://waiting';
          const target = { kind: 'Window', label: internals.metadata.currentWindow.label };
          const handler = internals.transformCallback(() => { callback(); });
          const eventId = await internals.invoke('plugin:event|listen', { event, target, handler });
          return () => {
            internals.unregisterCallback(handler);
            internals.invoke('plugin:event|unlisten', { event, eventId }).catch(() => {});
          };
        },
        openInBrowser: (input) => invoke('app_link_open_in_browser', input),
      }),
      credentialStoreStatus: () => internals.invoke('credential_store_status', {}),
      readWorkspaceState: () => internals.invoke('workspace_state_read', {}),
      writeWorkspaceState: (input) => invoke('workspace_state_write', input),
      /*download*/
      /*appFrames*/
      /*localGateway*/
      /*voice*/
      /*notices*/
      /*window*/
    }),
  });
})();
"#;

/// Saving a gateway file to the person's Downloads folder (download.rs). Desktop only: the phone shells have no
/// folder of their own to save into and use the share sheet, so the page reads this method's absence as "share".
/// The shell fetches the file itself with the pairing's credential, so the page sends an address and a name and
/// no bytes. Resolves to `{ fileName, directory }`, the name it was saved under (a taken name gets ` (1)`).
#[cfg(desktop)]
const DOWNLOAD_METHODS: &str = "saveToDownloads: (input) => invoke('save_to_downloads', input),";
#[cfg(not(desktop))]
const DOWNLOAD_METHODS: &str = "";

/// Custom apps run in the sandboxed frame this shell serves (app_frame.rs); the page reads the entry's absence, or
/// `false`, as "apps do not run here". The frame holds because it has neither the bridge nor the IPC key. On Linux, iPhone
/// and iPad WebKit injects both into the top frame alone. On Android wry injects them in every frame, so the Android project
/// scopes them, and the IPC itself, to the shell's own origin (`OwnPage.kt`). It does that where the web view can, and then
/// `window.ipc` is a message listener, which unlike a JavaScript interface is an event target. Not offered elsewhere:
/// Windows' WebView2 runs initialization scripts in every frame whatever is asked, so the frame would hold both there; macOS
/// has not been run.
#[cfg(any(target_os = "linux", target_os = "ios"))]
const APP_FRAME_ENTRY: &str = "appFrames: true,";
#[cfg(target_os = "android")]
const APP_FRAME_ENTRY: &str = "appFrames: typeof window.ipc?.addEventListener === 'function',";
#[cfg(not(any(target_os = "linux", target_os = "android", target_os = "ios")))]
const APP_FRAME_ENTRY: &str = "";

/// Starting the gateway on this computer when it is not running (local_gateway). Desktop only: a phone has no
/// gateway of its own. The page reads the entry's absence as "cannot start one".
#[cfg(desktop)]
const LOCAL_GATEWAY_METHODS: &str = r#"localGateway: Object.freeze({
        check: (input) => invoke('local_gateway_check', input),
        start: (input) => invoke('local_gateway_start', input),
      }),"#;
#[cfg(not(desktop))]
const LOCAL_GATEWAY_METHODS: &str = "";

/// The native voice entries. Mobile only: the web client picks the native voice session
/// whenever `voiceStart` exists, and the desktop shell has no native audio, so it must
/// leave the browser path in charge there.
#[cfg(mobile)]
const VOICE_METHODS: &str = r#"voiceStart: (input, onFrame) => {
        const on_event = new Channel(onFrame);
        return internals.invoke('voice_start', { input, onEvent: on_event });
      },
      voiceStop: (input) => internals.invoke('voice_stop', input ? { input } : {}),
      voicePtt: (input) => invoke('voice_ptt', input),
      voiceDecisionReply: (input) => invoke('voice_decision_reply', input),
      voicePause: () => internals.invoke('voice_pause', {}),
      voiceResume: () => internals.invoke('voice_resume', {}),
      voiceStatus: () => internals.invoke('voice_status', {}),"#;
#[cfg(not(mobile))]
const VOICE_METHODS: &str = "";

/// Phone notifications the phone holds for itself, set ahead from what the app has read of the calendar (no push
/// service: nothing outside the phone is told anything). Mobile only, through the notification plugin's own commands,
/// of which the main window's mobile capability (capabilities/phone-notices.json) grants exactly the ones used here.
/// `permission` is `granted`, `denied` or `prompt`; `pending` lists what is scheduled, so a refresh can take it back;
/// `onOpen` calls back when a notification is tapped, with the `extra` it was scheduled with, and resolves to the
/// function that stops listening.
#[cfg(mobile)]
const NOTICE_METHODS: &str = r#"phoneNotices: Object.freeze({
        permission: async () => {
          const granted = await internals.invoke('plugin:notification|is_permission_granted', {});
          return granted === true ? 'granted' : granted === false ? 'denied' : 'prompt';
        },
        requestPermission: async () => {
          const state = await internals.invoke('plugin:notification|request_permission', {});
          return state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'prompt';
        },
        createChannel: (channel) => internals.invoke('plugin:notification|create_channel', channel),
        pending: () => internals.invoke('plugin:notification|get_pending', {}),
        schedule: (options) => internals.invoke('plugin:notification|notify', { options }),
        cancel: (ids) => ids.length === 0 ? Promise.resolve() : internals.invoke('plugin:notification|cancel', { notifications: ids }),
        removeShown: (ids) => ids.length === 0 ? Promise.resolve() : internals.invoke('plugin:notification|remove_active', { notifications: ids.map((id) => ({ id })) }),
        onOpen: async (onTap) => {
          // The plugin keeps a listener until the page goes; stopping is the page not acting on it.
          let listening = true;
          const channel = new Channel((event) => { if (listening) onTap(event); });
          await internals.invoke('plugin:notification|register_listener', { event: 'actionPerformed', handler: channel });
          return () => { listening = false; };
        },
      }),"#;
#[cfg(not(mobile))]
const NOTICE_METHODS: &str = "";

/// The main window's controls and state, which the page needs where it draws its own title bar
/// (window_chrome.rs). Desktop only, and through the window plugin's own commands: the main
/// window's capability grants exactly the ones used here. `state()` reads the real maximised and
/// fullscreen state; `onState` calls back whenever the window is resized, which is every time either
/// changes, and resolves to the function that stops listening. `roundedCorners` asks the page to round the
/// window's corners, where the OS does not (window_chrome.rs).
#[cfg(desktop)]
const WINDOW_METHODS: &str = r#"windowControls: Object.freeze({
        minimize: () => internals.invoke('plugin:window|minimize'),
        toggleMaximize: () => internals.invoke('plugin:window|toggle_maximize'),
        close: () => internals.invoke('plugin:window|close'),
        roundedCorners: /*rounded*/,
        state: async () => ({
          maximized: await internals.invoke('plugin:window|is_maximized'),
          fullscreen: await internals.invoke('plugin:window|is_fullscreen'),
        }),
        onState: async (onChange) => {
          const event = 'tauri://resize';
          const target = { kind: 'Window', label: internals.metadata.currentWindow.label };
          const handler = internals.transformCallback(() => { onChange(); });
          const eventId = await internals.invoke('plugin:event|listen', { event, target, handler });
          return () => {
            internals.unregisterCallback(handler);
            internals.invoke('plugin:event|unlisten', { event, eventId }).catch(() => {});
          };
        },
      }),"#;
#[cfg(not(desktop))]
const WINDOW_METHODS: &str = "";

/// Cancels a drag that no drop zone of the page took. The page does its own drag and drop, so the native handler is off
/// (`disable_drag_drop_handler`, below), and WebKit's default for a drop nothing took is to open what was dropped:
/// a link dragged in from another app would navigate the window, which `navigation::decide` turns into opening it in
/// the browser. A drop zone cancels the event itself before it reaches the window, and a text field keeps its own drop.
#[cfg(desktop)]
const DROP_GUARD: &str = r#"
  for (const type of ['dragover', 'drop']) {
    window.addEventListener(type, (event) => {
      if (event.defaultPrevented) return;
      if (event.target?.closest?.('input, textarea, [contenteditable]:not([contenteditable="false"])')) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    });
  }"#;
#[cfg(not(desktop))]
const DROP_GUARD: &str = "";

/// Marks the document rounded before its first paint: WebKitGTK keeps a corner that was once painted on screen, so the
/// page cannot add the clip later (window-chrome-state.ts follows the window from there).
const ROUND_FROM_THE_START: &str = "document.documentElement?.setAttribute('data-window-corners', 'rounded');";

/// The OS the shell runs on, which the page reads to decide Command or Control as the primary modifier
/// (a WebView's user agent names its engine, not always the OS). One of `macos`, `windows`, `linux`, `ios`, `android`.
const PLATFORM: &str = std::env::consts::OS;

/// Everything the window-state plugin saves and restores except the window frame.
#[cfg(desktop)]
fn window_state_flags() -> tauri_plugin_window_state::StateFlags {
    tauri_plugin_window_state::StateFlags::all() - tauri_plugin_window_state::StateFlags::DECORATIONS
}

fn bridge_script(page_rounds_corners: bool) -> String {
    BRIDGE_SCRIPT
        .replace("/*platform*/", PLATFORM)
        .replace("/*download*/", DOWNLOAD_METHODS)
        .replace("/*appFrames*/", APP_FRAME_ENTRY)
        .replace("/*localGateway*/", LOCAL_GATEWAY_METHODS)
        .replace("/*voice*/", VOICE_METHODS)
        .replace("/*notices*/", NOTICE_METHODS)
        .replace("/*window*/", WINDOW_METHODS)
        .replace("/*rounded*/", if page_rounds_corners { "true" } else { "false" })
        .replace("/*corners*/", if page_rounds_corners { ROUND_FROM_THE_START } else { "" })
        .replace("/*drops*/", DROP_GUARD)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let native_state =
        commands::NativeState::new().expect("the native gateway client could not be initialized");
    let builder = tauri::Builder::default()
        .manage(native_state)
        .manage(deep_link::PendingLink::default())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_notification::init());

    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_window_state::Builder::default()
            // The frame is the shell's to set (window_chrome.rs): a saved `decorated: true` from
            // before the page drew its own title bar must not put the native one back.
            .with_state_flags(window_state_flags())
            .build(),
    );
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::pair,
        commands::request,
        stream::stream,
        commands::forget,
        commands::credential_store_status,
        workspace_state::workspace_state_read,
        workspace_state::workspace_state_write,
        deep_link::app_link_take,
        deep_link::app_link_open_in_browser,
        download::save_to_downloads,
        local_gateway::local_gateway_check,
        local_gateway::local_gateway_start,
        voice::voice_start,
        voice::voice_stop,
        voice::voice_ptt,
        voice::voice_decision_reply,
        voice::voice_pause,
        voice::voice_resume,
        voice::voice_status,
        probe::report
    ]);
    #[cfg(mobile)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::pair,
        commands::request,
        stream::stream,
        commands::forget,
        commands::credential_store_status,
        workspace_state::workspace_state_read,
        workspace_state::workspace_state_write,
        deep_link::app_link_take,
        deep_link::app_link_open_in_browser,
        voice::voice_start,
        voice::voice_stop,
        voice::voice_ptt,
        voice::voice_decision_reply,
        voice::voice_pause,
        voice::voice_resume,
        voice::voice_status
    ]);

    builder
        .on_page_load(|window, payload| {
            #[cfg(desktop)]
            match payload.event() {
                PageLoadEvent::Started => display::announce_refresh_rate(window),
                PageLoadEvent::Finished if window.label() == probe::LABEL => probe::run(window),
                PageLoadEvent::Finished => {
                    #[cfg(not(target_os = "macos"))]
                    if window.label() == MAIN_WINDOW {
                        menu::hide_bar(&window.window());
                    }
                    #[cfg(target_os = "linux")]
                    if window.label() == MAIN_WINDOW {
                        linux_snap::announce(window);
                    }
                }
            }
            #[cfg(mobile)]
            let _ = (window, payload);
        })
        .setup(|app| {
            let navigation_handle = app.handle().clone();
            let popup_handle = app.handle().clone();
            let builder =
                WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))
                    .title("Hundredfold")
                    // The page does its own drag and drop (tabs, splits, rail items, files) with the HTML
                    // drag events. Tauri's native handler would answer every drag over the web view itself
                    // to report dropped file paths, which nothing here listens for: on macOS that means
                    // WebKit never sees a drag go over or drop, so no tab could be moved or dropped.
                    .disable_drag_drop_handler();
            // Fixed sizes are desktop-only: on iOS the window frame is taken from them, so a
            // 1280x860 request lays the page out far wider than the phone screen.
            #[cfg(desktop)]
            let builder = builder
                .inner_size(1280.0, 860.0)
                .min_inner_size(390.0, 480.0);
            #[cfg(desktop)]
            let page_rounds_corners = window_chrome::page_rounds_corners();
            #[cfg(not(desktop))]
            let page_rounds_corners = false;
            #[cfg(desktop)]
            let builder = window_chrome::apply(builder, page_rounds_corners);
            // Linux: the window-state plugin restores the saved size while the window is built, so the window
            // is built hidden and the size lands as it does for the first one. Under Wayland, the header bar
            // tao drew before 0.38 made a size set on a window already on screen come out 52px short each way;
            // tao now gives an undecorated window an empty titlebar instead. The plugin shows the window once
            // it has restored it, and the `show` below is for a saved state that says it was hidden.
            #[cfg(target_os = "linux")]
            let builder = builder.visible(false);
            #[cfg(any(target_os = "linux", target_os = "android", target_os = "ios"))]
            let builder = builder.on_web_resource_request(|request, response| {
                app_frame::serve(request.uri().path(), response.headers_mut());
            });
            let window = builder
                .initialization_script(bridge_script(page_rounds_corners))
                .on_navigation(move |url| match navigation::decide(url) {
                    navigation::NavigationDecision::Local => true,
                    navigation::NavigationDecision::External => {
                        external_link::open(&navigation_handle, url);
                        false
                    }
                    navigation::NavigationDecision::Deny => false,
                })
                .on_new_window(move |url, _| {
                    if navigation::decide(&url) == navigation::NavigationDecision::External {
                        external_link::open(&popup_handle, &url);
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            #[cfg(target_os = "linux")]
            window.show()?;
            #[cfg(desktop)]
            {
                menu::install(app.handle(), &window)?;
                #[cfg(target_os = "linux")]
                {
                    linux_keys::install(&window);
                    linux_media::install(&window);
                    linux_resize::install(&window);
                    linux_zoom::install(&window);
                    window_chrome::follow_full_screen(&window);
                    linux_snap::follow(&window);
                    if page_rounds_corners {
                        window_chrome::clear_corners_after_filling(&window);
                    }
                }
                if probe::requested() {
                    probe::open(app.handle())?;
                }
            }
            deep_link::watch(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the Hundredfold shell failed to start");
}

#[cfg(test)]
mod tests {
    use super::bridge_script;

    #[test]
    fn the_bridge_exposes_voice_on_mobile_only() {
        let script = bridge_script(false);
        assert!(
            script.contains("stream:"),
            "the common entries are always there"
        );
        assert_eq!(script.contains("voiceStart"), cfg!(mobile));
        assert_eq!(script.contains("voiceStatus"), cfg!(mobile));
        assert_eq!(script.contains("voicePause"), cfg!(mobile));
        assert_eq!(script.contains("voiceResume"), cfg!(mobile));
        assert_eq!(script.contains("phoneNotices"), cfg!(mobile));
        assert!(!script.contains("/*voice*/"));
    }

    #[test]
    fn the_bridge_offers_links_on_every_platform() {
        let script = bridge_script(false);
        assert!(script.contains("links: Object.freeze({"));
        for command in ["app_link_take", "app_link_open_in_browser"] {
            assert!(script.contains(command), "{command}");
        }
    }

    #[test]
    fn the_bridge_guards_drops_on_desktop_only() {
        let script = bridge_script(false);
        assert_eq!(script.contains("'dragover', 'drop'"), cfg!(desktop));
        assert!(!script.contains("/*drops*/"));
    }

    #[test]
    fn the_bridge_saves_to_downloads_on_desktop_only() {
        let script = bridge_script(false);
        assert_eq!(script.contains("saveToDownloads"), cfg!(desktop));
        assert_eq!(script.contains("invoke('save_to_downloads', input)"), cfg!(desktop));
        assert!(!script.contains("/*download*/"));
    }

    #[test]
    fn the_bridge_offers_app_frames_on_linux_and_the_phones_only() {
        let script = bridge_script(false);
        assert_eq!(script.contains("appFrames: true,"), cfg!(any(target_os = "linux", target_os = "ios")));
        assert_eq!(script.contains("appFrames: typeof window.ipc"), cfg!(target_os = "android"));
        assert!(!script.contains("/*appFrames*/"));
    }

    #[test]
    fn the_bridge_exposes_window_controls_on_desktop_only() {
        let script = bridge_script(false);
        assert_eq!(script.contains("windowControls"), cfg!(desktop));
        assert_eq!(script.contains("plugin:window|toggle_maximize"), cfg!(desktop));
        assert!(!script.contains("/*window*/"));
    }

    #[test]
    fn the_bridge_starts_a_local_gateway_on_desktop_only() {
        let script = bridge_script(false);
        assert_eq!(script.contains("localGateway:"), cfg!(desktop));
        assert_eq!(script.contains("invoke('local_gateway_start', input)"), cfg!(desktop));
        assert!(!script.contains("/*localGateway*/"));
    }

    #[cfg(desktop)]
    #[test]
    fn the_bridge_says_whether_the_page_rounds_the_corners() {
        let (rounded, square) = (bridge_script(true), bridge_script(false));
        assert!(rounded.contains("roundedCorners: true,"));
        assert!(rounded.contains(super::ROUND_FROM_THE_START), "before the page's first paint");
        assert!(square.contains("roundedCorners: false,"));
        assert!(!square.contains("data-window-corners"));
        assert!(!rounded.contains("/*corners*/") && !square.contains("/*corners*/"));
    }

    #[cfg(desktop)]
    #[test]
    fn a_saved_window_frame_is_never_restored() {
        // The plugin applies and records `decorated` only when DECORATIONS is in the flags it is
        // given (checked against tauri-plugin-window-state's restore and save paths), so a file from
        // an older build holding `decorated: true` is never applied. The mock window cannot report a
        // frame change, so the flags are what this test can pin.
        use tauri_plugin_window_state::StateFlags;
        let flags = super::window_state_flags();
        assert!(!flags.contains(StateFlags::DECORATIONS));
        assert!(flags.contains(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN));
    }

    #[test]
    fn the_bridge_names_the_os_the_page_reads_its_modifier_from() {
        let script = bridge_script(false);
        assert!(
            script.contains(&format!("platform: '{}'", std::env::consts::OS)),
            "the bridge carries the OS"
        );
        assert!(!script.contains("/*platform*/"));
        assert!(["macos", "windows", "linux", "ios", "android"].contains(&super::PLATFORM));
    }
}
