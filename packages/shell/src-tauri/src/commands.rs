use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use futures_util::StreamExt;
use reqwest::{header, Method};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{State, WebviewWindow};
use url::Url;

use crate::{
    credentials::{
        blocking, get_off_runtime, put_off_runtime, DeferredStore, GatewayCredential,
        SharedCredentialStore,
    },
    origin::{CanonicalOrigin, GatewayTarget},
    stream::{close_origin_streams, StreamRegistry},
};

/// The largest file the native bridge uploads. The web app refuses a bigger attachment when it is attached, naming this
/// number (`NATIVE_MAX_UPLOAD_BYTES` in `native-bridge.ts`; a test keeps the two equal). It is below the gateway's own
/// 50 MB because the body crosses to this side as one base64 string in one IPC message, so the whole file is held in
/// memory more than once, which a phone cannot afford.
const MAX_UPLOAD_BYTES: usize = 8 * 1024 * 1024;
/// Room for the multipart framing around an upload (boundaries, field names, the file name), so a file of exactly
/// `MAX_UPLOAD_BYTES` still fits in the request.
const MAX_REQUEST_FRAMING_BYTES: usize = 64 * 1024;
const MAX_REQUEST_BYTES: usize = MAX_UPLOAD_BYTES + MAX_REQUEST_FRAMING_BYTES;
const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;

fn append_bounded(body: &mut Vec<u8>, chunk: &[u8], limit: usize) -> Result<(), NativeError> {
    if body
        .len()
        .checked_add(chunk.len())
        .is_none_or(|next| next > limit)
    {
        return Err(NativeError::response_too_large());
    }
    body.extend_from_slice(chunk);
    Ok(())
}

async fn read_response_bounded(
    response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, NativeError> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(NativeError::response_too_large());
    }
    let mut body = Vec::new();
    let mut chunks = response.bytes_stream();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(|_| NativeError::transport())?;
        append_bounded(&mut body, &chunk, limit)?;
    }
    Ok(body)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeError {
    pub code: &'static str,
    pub message: &'static str,
}

impl NativeError {
    fn new(code: &'static str, message: &'static str) -> Self {
        Self { code, message }
    }
    pub fn invalid_origin() -> Self {
        Self::new("invalid-origin", "The gateway origin is invalid")
    }
    pub fn insecure_origin() -> Self {
        Self::new(
            "insecure-origin",
            "HTTP gateways are allowed only on literal loopback addresses",
        )
    }
    pub fn invalid_path() -> Self {
        Self::new(
            "invalid-path",
            "Gateway paths must be safe and root-relative",
        )
    }
    pub fn credential_store() -> Self {
        Self::new("credential-store", "The OS credential store is unavailable")
    }
    pub(crate) fn state_store() -> Self {
        Self::new(
            "state-store",
            "The workspace record could not be read or written",
        )
    }
    pub(crate) fn not_paired() -> Self {
        Self::new("not-paired", "This gateway profile is not paired")
    }
    pub(crate) fn transport() -> Self {
        Self::new("transport-failed", "The gateway request failed")
    }
    pub(crate) fn denied() -> Self {
        Self::new(
            "denied",
            "This document cannot use the native gateway bridge",
        )
    }
    pub(crate) fn invalid_request() -> Self {
        Self::new("invalid-request", "The gateway request is not allowed")
    }
    fn request_too_large() -> Self {
        Self::new(
            "request-too-large",
            "The request body is larger than the native bridge sends",
        )
    }
    fn response_too_large() -> Self {
        Self::new(
            "response-too-large",
            "The gateway response exceeded the native limit",
        )
    }
    fn pair_failed() -> Self {
        Self::new(
            "pair-failed",
            "The gateway did not return a valid pairing receipt",
        )
    }
    fn pair_rejected() -> Self {
        Self::new("pair-rejected", "The pairing code is invalid or expired")
    }
    pub(crate) fn open_failed() -> Self {
        Self::new("open-failed", "No browser could open the link")
    }
    pub(crate) fn redirect_denied() -> Self {
        Self::new("redirect-denied", "Gateway redirects are not followed")
    }
    pub(crate) fn permission_denied() -> Self {
        Self::new(
            "permission-denied",
            "Voice mode needs microphone and notification access",
        )
    }
    pub(crate) fn unsupported() -> Self {
        Self::new(
            "unsupported",
            "Native voice is not available on this platform",
        )
    }
    pub(crate) fn voice_busy() -> Self {
        Self::new("voice-busy", "Voice mode is already running")
    }
    /// The audio calls of an earlier run never returned (the platform audio is stuck), so a new run
    /// cannot bring the audio up; only restarting the app clears it.
    pub(crate) fn voice_audio_stuck() -> Self {
        Self::new(
            "voice-audio-stuck",
            "Voice audio stopped responding; restart the app to use voice mode again",
        )
    }
    /// A start that was waiting for the run before it was cancelled because the person stopped.
    pub(crate) fn voice_cancelled() -> Self {
        Self::new(
            "voice-cancelled",
            "Voice mode was stopped before it started",
        )
    }
    /// The OS has no Downloads folder for this person, or it cannot be made.
    #[cfg(desktop)]
    pub(crate) fn downloads_unavailable() -> Self {
        Self::new("downloads-unavailable", "The Downloads folder is not available")
    }
    /// The gateway answered the file's address with something other than the file.
    #[cfg(desktop)]
    pub(crate) fn download_refused() -> Self {
        Self::new("download-refused", "The gateway did not serve the file")
    }
    /// The file could not be written to the Downloads folder.
    #[cfg(desktop)]
    pub(crate) fn download_failed() -> Self {
        Self::new("download-failed", "The file could not be saved to the Downloads folder")
    }
    pub(crate) fn unknown_stream() -> Self {
        Self::new("unknown-stream", "The native gateway stream is not open")
    }
}

pub struct NativeState {
    pub client: reqwest::Client,
    /// For saving a file to disk (download.rs): no limit on the whole transfer, which the 15 s of `client` would cut,
    /// only on how long the gateway may stay silent, so a large file that keeps arriving is never abandoned.
    #[cfg(desktop)]
    pub download_client: reqwest::Client,
    pub credentials: SharedCredentialStore,
    /// The same store as `credentials`, kept to ask whether it survives the app being
    /// closed. Chosen off the startup path: see [`DeferredStore`].
    pub credential_choice: Arc<DeferredStore>,
    pub streams: StreamRegistry,
}

impl NativeState {
    pub fn new() -> Result<Self, NativeError> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(3))
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(|_| NativeError::transport())?;
        #[cfg(desktop)]
        let download_client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(3))
            .read_timeout(crate::download::STALL_TIMEOUT)
            .build()
            .map_err(|_| NativeError::transport())?;
        let credential_choice = Arc::new(DeferredStore::start(crate::credentials::os_store()));
        Ok(Self {
            client,
            #[cfg(desktop)]
            download_client,
            credentials: credential_choice.clone(),
            credential_choice,
            streams: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
        })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairInput {
    pub target: GatewayTarget,
    pub code: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSummary {
    pub id: String,
    pub name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairReceipt {
    pub origin: String,
    pub device: DeviceSummary,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderPair {
    pub name: String,
    pub value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestInput {
    pub target: GatewayTarget,
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub headers: Vec<HeaderPair>,
    pub body_base64: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponsePayload {
    pub status: u16,
    pub headers: Vec<HeaderPair>,
    pub body_base64: String,
}

#[derive(Deserialize)]
pub struct ForgetInput {
    pub target: GatewayTarget,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgetReceipt {
    pub local_removed: bool,
    pub remote_revoked: bool,
}

pub fn trusted_document(label: &str, url: &Url) -> bool {
    if label != "main" {
        return false;
    }
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost"))
            | ("http", Some("tauri.localhost"))
            | ("https", Some("tauri.localhost"))
    )
}

pub(crate) fn confine<R: tauri::Runtime>(window: &WebviewWindow<R>) -> Result<(), NativeError> {
    let url = window.url().map_err(|_| NativeError::denied())?;
    trusted_document(window.label(), &url)
        .then_some(())
        .ok_or_else(NativeError::denied)
}

#[tauri::command]
pub async fn pair(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    input: PairInput,
) -> Result<PairReceipt, NativeError> {
    confine(&window)?;
    let origin = CanonicalOrigin::parse(&input.target.origin)?;
    if input.code.trim().is_empty() || input.code.len() > 256 {
        return Err(NativeError::invalid_request());
    }
    let response = state
        .client
        .post(origin.request_url("/api/auth/pair")?)
        .header(header::CONTENT_TYPE, "application/json")
        .json(&serde_json::json!({ "code": input.code.trim() }))
        .send()
        .await
        .map_err(|_| NativeError::transport())?;
    if response.status().is_redirection() {
        return Err(NativeError::redirect_denied());
    }
    if !response.status().is_success() {
        return Err(pair_status_error(response.status()));
    }
    let headers = response.headers().clone();
    let body = read_response_bounded(response, MAX_RESPONSE_BYTES).await?;
    // Preserve the parsing rule in one helper without retaining the response.
    let (credential, device) = parse_pair_parts(&headers, &body)?;
    if put_off_runtime(&state.credentials, &origin, &credential)
        .await
        .is_err()
    {
        let _ = revoke_with_credential(&state.client, &origin, &credential).await;
        return Err(NativeError::credential_store());
    }
    Ok(PairReceipt {
        origin: origin.as_str().to_owned(),
        device,
    })
}

fn parse_pair_parts(
    headers: &header::HeaderMap,
    body: &[u8],
) -> Result<(GatewayCredential, DeviceSummary), NativeError> {
    let mut cookies = Vec::new();
    for value in headers.get_all(header::SET_COOKIE) {
        let raw = value.to_str().map_err(|_| NativeError::pair_failed())?;
        let cookie =
            cookie::Cookie::parse(raw.to_owned()).map_err(|_| NativeError::pair_failed())?;
        if cookie.http_only() == Some(true) && !cookie.value().is_empty() {
            cookies.push(format!("{}={}", cookie.name(), cookie.value()));
        }
    }
    cookies.sort();
    cookies.dedup();
    if cookies.len() != 2 {
        return Err(NativeError::pair_failed());
    }
    #[derive(Deserialize)]
    struct PairBody {
        device: DeviceSummary,
    }
    let pair: PairBody = serde_json::from_slice(body).map_err(|_| NativeError::pair_failed())?;
    Ok((
        GatewayCredential {
            cookie_header: cookies.join("; "),
            device_id: pair.device.id.clone(),
        },
        pair.device,
    ))
}

/// A refused pairing code is the one failure the person can fix, so it gets its own code.
fn pair_status_error(status: reqwest::StatusCode) -> NativeError {
    if status == reqwest::StatusCode::UNAUTHORIZED {
        NativeError::pair_rejected()
    } else {
        NativeError::pair_failed()
    }
}

fn decode_request(input: &RequestInput) -> Result<(Method, Vec<u8>), NativeError> {
    let method =
        Method::from_bytes(input.method.as_bytes()).map_err(|_| NativeError::invalid_request())?;
    if !matches!(
        method,
        Method::GET | Method::HEAD | Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    ) {
        return Err(NativeError::invalid_request());
    }
    let body = input
        .body_base64
        .as_deref()
        .map(|value| {
            BASE64
                .decode(value)
                .map_err(|_| NativeError::invalid_request())
        })
        .transpose()?
        .unwrap_or_default();
    if body.len() > MAX_REQUEST_BYTES {
        return Err(NativeError::request_too_large());
    }
    Ok((method, body))
}

fn forbidden_header(name: &str) -> bool {
    matches!(
        name,
        "authorization" | "cookie" | "host" | "origin" | "referer" | "connection" | "upgrade"
    ) || name.starts_with("proxy-")
        || name.starts_with("sec-")
}

#[tauri::command]
pub async fn request(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    input: RequestInput,
) -> Result<ResponsePayload, NativeError> {
    confine(&window)?;
    let origin = CanonicalOrigin::parse(&input.target.origin)?;
    let credential = get_off_runtime(&state.credentials, &origin)
        .await?
        .ok_or_else(NativeError::not_paired)?;
    let (method, body) = decode_request(&input)?;
    let mut request = state
        .client
        .request(method, origin.request_url(&input.path)?)
        .header(header::COOKIE, credential.cookie_header);
    for pair in input.headers {
        let name = pair.name.to_ascii_lowercase();
        if forbidden_header(&name) {
            return Err(NativeError::invalid_request());
        }
        let parsed_name = header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| NativeError::invalid_request())?;
        let parsed_value = header::HeaderValue::from_str(&pair.value)
            .map_err(|_| NativeError::invalid_request())?;
        request = request.header(parsed_name, parsed_value);
    }
    if !body.is_empty() {
        request = request.body(body);
    }
    let response = request.send().await.map_err(|_| NativeError::transport())?;
    if response.status().is_redirection() {
        return Err(NativeError::redirect_denied());
    }
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter(|(name, _)| *name != header::SET_COOKIE)
        .filter_map(|(name, value)| {
            value.to_str().ok().map(|value| HeaderPair {
                name: name.as_str().to_owned(),
                value: value.to_owned(),
            })
        })
        .collect();
    let body = read_response_bounded(response, MAX_RESPONSE_BYTES).await?;
    Ok(ResponsePayload {
        status,
        headers,
        body_base64: BASE64.encode(body),
    })
}

async fn revoke_with_credential(
    client: &reqwest::Client,
    origin: &CanonicalOrigin,
    credential: &GatewayCredential,
) -> bool {
    let Ok(url) = origin.request_url(&format!(
        "/api/auth/devices/{}",
        url::form_urlencoded::byte_serialize(credential.device_id.as_bytes()).collect::<String>()
    )) else {
        return false;
    };
    client
        .delete(url)
        .header(header::COOKIE, &credential.cookie_header)
        .send()
        .await
        .is_ok_and(|response| response.status().is_success())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStoreStatus {
    pub persistent: bool,
}

/// Whether pairings outlive the app. False means they are held in memory only, so the
/// person pairs again after a restart; the pairing screen says so.
#[tauri::command]
pub async fn credential_store_status(
    window: WebviewWindow,
    state: State<'_, NativeState>,
) -> Result<CredentialStoreStatus, NativeError> {
    confine(&window)?;
    // The answer may have to wait for the keyring probe, so it is asked off the UI thread
    // and the async runtime's workers.
    let choice = state.credential_choice.clone();
    let persistent = tauri::async_runtime::spawn_blocking(move || choice.persistent())
        .await
        .map_err(|_| NativeError::credential_store())?;
    Ok(CredentialStoreStatus { persistent })
}

#[tauri::command]
pub async fn forget(
    window: WebviewWindow,
    state: State<'_, NativeState>,
    input: ForgetInput,
) -> Result<ForgetReceipt, NativeError> {
    confine(&window)?;
    let origin = CanonicalOrigin::parse(&input.target.origin)?;
    close_origin_streams(&state.streams, &origin);
    // Local removal is the authoritative operation. An unreachable gateway
    // must not retain a keychain credential merely because best-effort remote
    // revocation could not finish.
    // A failed read only costs the remote revocation; the removal is still attempted.
    let (credential, local_removed) = {
        let (store, origin) = (state.credentials.clone(), origin.clone());
        blocking(move || {
            let credential = store.get(&origin).ok().flatten();
            Ok((credential, store.delete(&origin)?))
        })
        .await?
    };
    // A stream that read the credential before the removal and registered after the first
    // close is closed here; one that registers later finds the credential gone and closes
    // itself (see `open_gateway_stream`).
    close_origin_streams(&state.streams, &origin);
    let remote_revoked = match credential {
        Some(credential) => revoke_with_credential(&state.client, &origin, &credential).await,
        None => false,
    };
    Ok(ForgetReceipt {
        local_removed,
        remote_revoked,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        append_bounded, decode_request, forbidden_header, pair_status_error, parse_pair_parts,
        trusted_document, CredentialStoreStatus, HeaderPair, RequestInput, BASE64,
        MAX_REQUEST_FRAMING_BYTES, MAX_UPLOAD_BYTES,
    };
    use crate::origin::GatewayTarget;
    use base64::Engine as _;
    use reqwest::header::{HeaderMap, HeaderValue, SET_COOKIE};
    use url::Url;

    #[test]
    fn only_the_local_main_document_can_call_native_commands() {
        assert!(trusted_document(
            "main",
            &Url::parse("tauri://localhost/todos").unwrap()
        ));
        assert!(trusted_document(
            "main",
            &Url::parse("http://tauri.localhost/settings").unwrap()
        ));
        assert!(!trusted_document(
            "probe",
            &Url::parse("tauri://localhost/probe.html").unwrap()
        ));
        assert!(!trusted_document(
            "main",
            &Url::parse("http://127.0.0.1:7779/todos").unwrap()
        ));
        assert!(!trusted_document(
            "main",
            &Url::parse("https://example.com/").unwrap()
        ));
    }

    #[test]
    fn pair_receipts_require_two_http_only_cookies_and_never_expose_them() {
        let mut headers = HeaderMap::new();
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("hundredfold_auth=secret; Path=/; HttpOnly; SameSite=Lax"),
        );
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("hundredfold_device=device-1; Path=/; HttpOnly; SameSite=Lax"),
        );
        let body = br#"{"device":{"id":"device-1","name":"Mac app"}}"#;
        let (credential, receipt) = parse_pair_parts(&headers, body).unwrap();
        assert!(credential.cookie_header.contains("secret"));
        assert_eq!(receipt.id, "device-1");
        assert!(!serde_json::to_string(&receipt).unwrap().contains("secret"));
    }

    #[test]
    fn a_refused_pairing_code_is_told_apart_from_a_broken_reply() {
        assert_eq!(
            pair_status_error(reqwest::StatusCode::UNAUTHORIZED).code,
            "pair-rejected"
        );
        assert_eq!(
            pair_status_error(reqwest::StatusCode::INTERNAL_SERVER_ERROR).code,
            "pair-failed"
        );
    }

    #[test]
    fn requests_reject_privileged_headers_and_oversized_or_unknown_methods() {
        for name in [
            "cookie",
            "authorization",
            "origin",
            "sec-fetch-site",
            "proxy-authenticate",
        ] {
            assert!(forbidden_header(name));
        }
        let request = |method: &str, body_base64: Option<String>| RequestInput {
            target: GatewayTarget {
                origin: "http://127.0.0.1:7779".into(),
            },
            method: method.into(),
            path: "/api/sessions".into(),
            headers: vec![HeaderPair {
                name: "accept".into(),
                value: "application/json".into(),
            }],
            body_base64,
        };
        assert!(decode_request(&request("GET", None)).is_ok());
        assert!(decode_request(&request("CONNECT", None)).is_err());
        assert!(decode_request(&request("POST", Some("not-base64".into()))).is_err());
    }

    #[test]
    fn a_request_body_over_the_upload_limit_is_refused_with_its_own_code() {
        let request = |bytes: usize| RequestInput {
            target: GatewayTarget {
                origin: "http://127.0.0.1:7779".into(),
            },
            method: "POST".into(),
            path: "/api/files".into(),
            headers: vec![],
            body_base64: Some(BASE64.encode(vec![0u8; bytes])),
        };
        // A file of exactly the limit fits with its multipart framing; one byte past the framing room does not.
        let at_limit = MAX_UPLOAD_BYTES + MAX_REQUEST_FRAMING_BYTES;
        assert!(decode_request(&request(at_limit)).is_ok());
        let error = decode_request(&request(at_limit + 1)).unwrap_err();
        assert_eq!(error.code, "request-too-large");
    }

    #[test]
    fn response_chunks_are_rejected_before_the_buffer_exceeds_its_limit() {
        let mut body = b"1234".to_vec();
        append_bounded(&mut body, b"56", 6).unwrap();
        assert_eq!(body, b"123456");
        assert!(append_bounded(&mut body, b"7", 6).is_err());
        assert_eq!(body, b"123456");
    }

    /// `credential_store_status` tells the page one fact and carries nothing of any
    /// credential: the page never sees a token.
    #[test]
    fn the_credential_store_status_carries_only_whether_it_persists() {
        let json = serde_json::to_string(&CredentialStoreStatus { persistent: true }).unwrap();
        assert_eq!(json, r#"{"persistent":true}"#);
    }
}
