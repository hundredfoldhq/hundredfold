//! Saving a gateway file into the person's Downloads folder (desktop only).
//!
//! The phone shells hand a file to the OS share sheet; a desktop has a file system, so Download there means the
//! file lands in the Downloads folder, as it does from a browser. The shell does the whole job itself rather than
//! receiving the bytes from the page: it fetches the file with the pairing's credential (which never leaves Rust,
//! and is never in a URL) and streams it to disk. That also lifts the 32 MB cap `request` puts on a response, since
//! nothing is held in memory or sent across the bridge.
//!
//! A save never overwrites: the name is claimed with `create_new`, and a taken name gets ` (1)`, ` (2)` … before
//! its extension. The bytes go to a hidden `.part` file and replace the claimed name only once complete, so a
//! failed or interrupted download leaves nothing behind.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    time::Duration,
};

use futures_util::{Stream, StreamExt};
use reqwest::header;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tokio::sync::mpsc;

use crate::{
    commands::{confine, NativeError, NativeState},
    credentials::get_off_runtime,
    origin::{CanonicalOrigin, GatewayTarget},
};

/// The longest a saved file's name is, in bytes (file systems allow 255; the rest is room for ` (n)` and the
/// extension of a long name that was cut).
const NAME_MAX_BYTES: usize = 200;
const FALLBACK_NAME: &str = "download";
/// How many ` (n)` names are tried before the save gives up on finding a free one.
const MAX_SIBLINGS: u32 = 10_000;
/// How long the gateway may go without answering, or without sending the next piece, before the save is abandoned.
/// There is no limit on the whole transfer: a large file that keeps arriving is never cut off.
pub const STALL_TIMEOUT: Duration = Duration::from_secs(30);
/// Pieces buffered between the network and the disk writer.
const PIECES_IN_FLIGHT: usize = 8;

/// What a save reports back: the name the file was saved under (not always the one asked for) and the folder.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedDownload {
    pub file_name: String,
    pub directory: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveInput {
    pub target: GatewayTarget,
    /// Root-relative gateway path of the file.
    pub path: String,
    /// The name to save under, as the viewer shows it. Cleaned here: it is never trusted as a path.
    pub file_name: String,
}

/// Characters no file name may hold on at least one desktop OS.
fn reserved_char(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')
}

/// Bidirectional controls that make a name read differently from what it is (`photo\u{202e}gpj.exe`).
fn bidi_control(c: char) -> bool {
    matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// Whether `name` (the part before the first dot) is a Windows device: `CON`, `NUL`, `COM1`…`COM9` (also with the
/// superscript digits Windows reads as the same), `LPT1`…`LPT9`, `CONIN$` and `CONOUT$`, in any case, and with or
/// without spaces before the dot (`CON .txt` is `CON`).
fn is_windows_device_name(name: &str) -> bool {
    let upper: String = name
        .trim_end()
        .chars()
        .map(|c| match c {
            '\u{b9}' => '1',
            '\u{b2}' => '2',
            '\u{b3}' => '3',
            c => c.to_ascii_uppercase(),
        })
        .collect();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || ["COM", "LPT"].iter().any(|prefix| {
            upper
                .strip_prefix(prefix)
                .is_some_and(|n| matches!(n.as_bytes(), [b'1'..=b'9']))
        })
}

/// The name split into stem and extension (with its dot). A leading dot or a very long "extension" is part of the stem,
/// and `.tar` before the last extension belongs to it (`archive.tar.gz` is `archive` and `.tar.gz`), as a browser does.
fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 && name.len() - at <= 17 => {
            let before = &name[..at];
            let tar = before.len().saturating_sub(4);
            if tar > 0 && before.is_char_boundary(tar) && before[tar..].eq_ignore_ascii_case(".tar") {
                name.split_at(tar)
            } else {
                name.split_at(at)
            }
        }
        _ => (name, ""),
    }
}

fn cut_to(text: &str, max_bytes: usize) -> &str {
    let mut end = max_bytes.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// A name that is safe to create in a folder on any desktop OS: one path segment, no control, reserved or
/// direction-flipping characters, no leading dot (never a hidden file) or trailing dot or space, no Windows device
/// name, bounded in length with its extension kept. Never empty.
pub fn sanitize_file_name(raw: &str) -> String {
    let segment = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let cleaned: String = segment
        .chars()
        .filter(|c| !c.is_control() && !bidi_control(*c))
        .map(|c| if reserved_char(c) { '_' } else { c })
        .collect();
    let trimmed = cleaned
        .trim_start_matches(|c: char| c == '.' || c.is_whitespace())
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        return FALLBACK_NAME.to_owned();
    }
    let (stem, extension) = split_extension(trimmed);
    // A cut can leave the stem ending in a dot or a space, which Windows strips, so the name that is reported would not be the file's.
    let stem = cut_to(stem, NAME_MAX_BYTES - extension.len()).trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    // The stem of `CON.txt` is `CON`; so is everything before the first dot (`con.tar.gz`), which Windows also reads as a device.
    let device = stem.split('.').next().is_some_and(is_windows_device_name);
    let name = format!("{}{stem}{extension}", if device { "_" } else { "" });
    if name.trim_matches(|c: char| c == '.' || c.is_whitespace()).is_empty() {
        FALLBACK_NAME.to_owned()
    } else {
        name
    }
}

/// The `n`th spelling of `name`: itself for 0, then `stem (1).ext`, `stem (2).ext`.
fn sibling_name(name: &str, n: u32) -> String {
    if n == 0 {
        return name.to_owned();
    }
    let (stem, extension) = split_extension(name);
    format!("{stem} ({n}){extension}")
}

/// Creates the first free spelling of `name` in `dir`, empty, and returns its path. `create_new` is what makes two
/// saves of the same name at the same moment take two names, and never one over the other.
fn claim_name(dir: &Path, name: &str) -> io::Result<PathBuf> {
    for n in 0..=MAX_SIBLINGS {
        let path = dir.join(sibling_name(name, n));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => return Ok(path),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "no free name"))
}

fn part_path(claimed: &Path) -> PathBuf {
    let name = claimed.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    claimed.with_file_name(format!(".{name}.part"))
}

/// Writes `stream` to `file`, off the async workers, and returns how many bytes it wrote. A stalled or broken
/// stream is an error (`transport`), a failing disk another (`download_failed`).
async fn write_stream<S, B, E>(mut stream: S, file: File, stall: Duration) -> Result<u64, NativeError>
where
    S: Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let (pieces, mut queue) = mpsc::channel::<Vec<u8>>(PIECES_IN_FLIGHT);
    let writer = tauri::async_runtime::spawn_blocking(move || -> io::Result<u64> {
        let mut file = file;
        let mut written = 0u64;
        while let Some(piece) = queue.blocking_recv() {
            file.write_all(&piece)?;
            written += piece.len() as u64;
        }
        file.sync_all()?;
        Ok(written)
    });
    let mut network_failed = false;
    loop {
        match tokio::time::timeout(stall, stream.next()).await {
            Ok(None) => break,
            Ok(Some(Ok(piece))) => {
                // The writer is gone only after a disk error, which its result reports below.
                if pieces.send(piece.as_ref().to_vec()).await.is_err() {
                    break;
                }
            }
            Ok(Some(Err(_))) | Err(_) => {
                network_failed = true;
                break;
            }
        }
    }
    drop(pieces);
    let written = writer
        .await
        .map_err(|_| NativeError::download_failed())?
        .map_err(|_| NativeError::download_failed())?;
    if network_failed {
        return Err(NativeError::transport());
    }
    Ok(written)
}

/// Saves `stream` into `dir` as `name` (or `name (1)` … if taken) and returns the name it took. `expected` is the
/// length the gateway announced: a stream that ends short of it is a failed save, never a truncated file.
/// On any failure, or if the save is dropped before it ends, no file is left in `dir`.
pub async fn save_stream<S, B, E>(
    dir: &Path,
    name: &str,
    expected: Option<u64>,
    stream: S,
    stall: Duration,
) -> Result<String, NativeError>
where
    S: Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let claimed = claim_name(dir, &sanitize_file_name(name)).map_err(|_| NativeError::download_failed())?;
    let part = part_path(&claimed);
    // Takes the files away again unless the save completes: on an error, and also when the save is dropped
    // part-way (the app is closing, the page went away). The `.part` joins once this save has created it, so a
    // stale one left by a killed process is never removed here.
    let mut cleanup = Cleanup { paths: vec![claimed.clone()], armed: true };
    // `create_new`: a link planted at this name is never followed.
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&part)
        .map_err(|_| NativeError::download_failed())?;
    cleanup.paths.push(part.clone());
    let written = write_stream(stream, file, stall).await?;
    if expected.is_some_and(|length| length != written) {
        return Err(NativeError::transport());
    }
    // Replaces the empty claim: a rename over an existing file is atomic on every desktop OS.
    fs::rename(&part, &claimed).map_err(|_| NativeError::download_failed())?;
    cleanup.armed = false;
    Ok(claimed.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
}

/// Removes a save's two files when it ends without completing (see `save_stream`). A process killed outright cannot
/// run it, and leaves an empty claimed name and its `.part` behind.
struct Cleanup {
    paths: Vec<PathBuf>,
    armed: bool,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if self.armed {
            for path in &self.paths {
                let _ = fs::remove_file(path);
            }
        }
    }
}

/// The Downloads folder, created when it does not exist yet. The OS's own answer wins (the user-dirs setting on Linux,
/// the known folder on Windows, `~/Downloads` on macOS); a Linux account that never ran the user-dirs setup has none,
/// and there it is `~/Downloads`, which is where a browser puts a download in that case too.
fn ensure_downloads_dir<E, F>(resolved: Result<PathBuf, E>, home: Result<PathBuf, F>) -> Result<PathBuf, NativeError> {
    let dir = resolved
        .or_else(|_| home.map(|home| home.join("Downloads")))
        .map_err(|_| NativeError::downloads_unavailable())?;
    fs::create_dir_all(&dir).map_err(|_| NativeError::downloads_unavailable())?;
    Ok(dir)
}

#[tauri::command]
pub async fn save_to_downloads(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, NativeState>,
    input: SaveInput,
) -> Result<SavedDownload, NativeError> {
    confine(&window)?;
    let origin = CanonicalOrigin::parse(&input.target.origin)?;
    let url = origin.request_url(&input.path)?;
    let dir = ensure_downloads_dir(app.path().download_dir(), app.path().home_dir())?;
    let credential = get_off_runtime(&state.credentials, &origin)
        .await?
        .ok_or_else(NativeError::not_paired)?;
    let file_name = fetch_into(&state.download_client, url, &credential.cookie_header, &dir, &input.file_name, STALL_TIMEOUT).await?;
    Ok(SavedDownload { file_name, directory: dir.to_string_lossy().into_owned() })
}

/// Fetches `url` with the pairing's cookie (a header: never part of the address) and saves the body into `dir`.
/// A redirect or any answer but a success is not the file, and nothing is written for it.
async fn fetch_into(
    client: &reqwest::Client,
    url: url::Url,
    cookie: &str,
    dir: &Path,
    name: &str,
    stall: Duration,
) -> Result<String, NativeError> {
    // A gateway that accepts the connection and never answers is given up on, as one that stops sending is.
    let response = tokio::time::timeout(stall, client.get(url).header(header::COOKIE, cookie).send())
        .await
        .map_err(|_| NativeError::transport())?
        .map_err(|_| NativeError::transport())?;
    if response.status().is_redirection() {
        return Err(NativeError::redirect_denied());
    }
    if !response.status().is_success() {
        return Err(NativeError::download_refused());
    }
    let expected = response.content_length();
    save_stream(dir, name, expected, response.bytes_stream(), stall).await
}

#[cfg(test)]
mod tests {
    use super::{
        claim_name, ensure_downloads_dir, fetch_into, part_path, sanitize_file_name, save_stream, sibling_name,
        NAME_MAX_BYTES,
    };
    use futures_util::{stream, StreamExt};
    use std::{fs, path::PathBuf, time::Duration};

    const STALL: Duration = Duration::from_millis(200);

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hf-download-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn pieces(parts: &[&[u8]]) -> impl futures_util::Stream<Item = Result<Vec<u8>, ()>> + Unpin {
        stream::iter(parts.iter().map(|p| Ok(p.to_vec())).collect::<Vec<_>>())
    }

    fn listing(dir: &PathBuf) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_plain_name_is_kept() {
        assert_eq!(sanitize_file_name("Quarterly report.docx"), "Quarterly report.docx");
        assert_eq!(sanitize_file_name("archive.tar.gz"), "archive.tar.gz");
        assert_eq!(sanitize_file_name("résumé – 日本語.pdf"), "résumé – 日本語.pdf");
    }

    #[test]
    fn a_name_cannot_leave_the_folder_or_hide() {
        assert_eq!(sanitize_file_name("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_file_name("..\\..\\Windows\\win.ini"), "win.ini");
        assert_eq!(sanitize_file_name("/abs/path/report.pdf"), "report.pdf");
        assert_eq!(sanitize_file_name(".bashrc"), "bashrc");
        assert_eq!(sanitize_file_name(".."), "download");
        assert_eq!(sanitize_file_name("name. . "), "name");
    }

    #[test]
    fn characters_a_desktop_refuses_are_replaced_or_dropped() {
        assert_eq!(sanitize_file_name("a<b>c:d\"e|f?g*h.txt"), "a_b_c_d_e_f_g_h.txt");
        assert_eq!(sanitize_file_name("tab\there\u{0}nul\n.txt"), "tabherenul.txt");
        assert_eq!(sanitize_file_name("photo\u{202e}gpj.exe"), "photogpj.exe");
    }

    #[test]
    fn a_windows_device_name_is_not_used_as_it_is() {
        for name in ["CON", "con.txt", "Nul.tar.gz", "COM1.log", "lpt9", "CONIN$", "conout$.txt", "COM\u{b9}.txt", "LPT\u{b3}", "CON .txt"] {
            assert!(sanitize_file_name(name).starts_with('_'), "{name}");
        }
        assert_eq!(sanitize_file_name("COM10.txt"), "COM10.txt");
        assert_eq!(sanitize_file_name("console.txt"), "console.txt");
    }

    #[test]
    fn a_cut_name_never_ends_in_a_dot_or_space() {
        let name = format!("{}.{}", "a".repeat(199), "b".repeat(30));
        let cleaned = sanitize_file_name(&name);
        assert!(cleaned.len() <= NAME_MAX_BYTES);
        assert!(!cleaned.ends_with('.') && !cleaned.ends_with(' '), "{cleaned:?}");
    }

    #[test]
    fn nothing_usable_falls_back_to_a_default_name() {
        for name in ["", "   ", "...", "/", "\u{0}\u{1}", "a/", "dir/\\"] {
            let cleaned = sanitize_file_name(name);
            assert!(!cleaned.is_empty() && !cleaned.starts_with('.'), "{name:?} -> {cleaned:?}");
        }
        assert_eq!(sanitize_file_name(""), "download");
    }

    #[test]
    fn a_long_name_is_cut_on_a_character_boundary_and_keeps_its_extension() {
        let name = format!("{}.docx", "é".repeat(400));
        let cleaned = sanitize_file_name(&name);
        assert!(cleaned.len() <= NAME_MAX_BYTES, "{}", cleaned.len());
        assert!(cleaned.ends_with(".docx"));
        assert!(cleaned.starts_with('é'));
    }

    #[test]
    fn a_taken_name_gets_a_number_before_its_extension() {
        assert_eq!(sibling_name("report.docx", 0), "report.docx");
        assert_eq!(sibling_name("report.docx", 2), "report (2).docx");
        assert_eq!(sibling_name("archive.tar.gz", 1), "archive (1).tar.gz");
        assert_eq!(sibling_name("data.v2.gz", 1), "data.v2 (1).gz");
        assert_eq!(sibling_name("README", 1), "README (1)");
        assert_eq!(sibling_name("bashrc", 3), "bashrc (3)");
    }

    #[test]
    fn claiming_never_takes_a_name_that_exists() {
        let dir = scratch("claim");
        fs::write(dir.join("a.txt"), "mine").unwrap();
        fs::write(dir.join("a (1).txt"), "mine too").unwrap();
        let claimed = claim_name(&dir, "a.txt").unwrap();
        assert_eq!(claimed.file_name().unwrap(), "a (2).txt");
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "mine");
        assert_eq!(fs::read_to_string(dir.join("a (1).txt")).unwrap(), "mine too");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_writes_the_bytes_under_the_name_and_leaves_nothing_else() {
        let dir = scratch("save");
        let saved = tauri::async_runtime::block_on(save_stream(&dir, "spec.pdf", Some(11), pieces(&[b"hello ", b"world"]), STALL)).unwrap();
        assert_eq!(saved, "spec.pdf");
        assert_eq!(fs::read(dir.join("spec.pdf")).unwrap(), b"hello world");
        assert_eq!(listing(&dir), vec!["spec.pdf"], "no .part file stays");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saving_the_same_name_twice_keeps_both_files() {
        let dir = scratch("twice");
        let first = tauri::async_runtime::block_on(save_stream(&dir, "spec.pdf", None, pieces(&[b"one"]), STALL)).unwrap();
        let second = tauri::async_runtime::block_on(save_stream(&dir, "spec.pdf", None, pieces(&[b"two"]), STALL)).unwrap();
        assert_eq!((first.as_str(), second.as_str()), ("spec.pdf", "spec (1).pdf"));
        assert_eq!(fs::read(dir.join("spec.pdf")).unwrap(), b"one");
        assert_eq!(fs::read(dir.join("spec (1).pdf")).unwrap(), b"two");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hostile_name_is_saved_inside_the_folder_under_a_clean_one() {
        let dir = scratch("hostile");
        let saved = tauri::async_runtime::block_on(save_stream(&dir, "../../escape.txt", None, pieces(&[b"x"]), STALL)).unwrap();
        assert_eq!(saved, "escape.txt");
        assert_eq!(listing(&dir), vec!["escape.txt"]);
        assert!(!dir.parent().unwrap().join("escape.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_bigger_than_the_bridge_response_cap_is_saved_whole() {
        let dir = scratch("big");
        let piece = vec![7u8; 1024 * 1024];
        let count = 40; // 40 MiB: past the 32 MiB `request` refuses
        let source = stream::iter((0..count).map(|_| Ok::<_, ()>(piece.clone())).collect::<Vec<_>>());
        let total = (count * piece.len()) as u64;
        tauri::async_runtime::block_on(save_stream(&dir, "big.bin", Some(total), source, STALL)).unwrap();
        assert_eq!(fs::metadata(dir.join("big.bin")).unwrap().len(), total);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stream_that_breaks_leaves_no_file_and_reports_a_transport_failure() {
        let dir = scratch("broken");
        fs::write(dir.join("spec.pdf"), "earlier").unwrap();
        let source = stream::iter(vec![Ok(b"par".to_vec()), Err(())]);
        let error = tauri::async_runtime::block_on(save_stream(&dir, "spec.pdf", None, source, STALL)).unwrap_err();
        assert_eq!(error.code, "transport-failed");
        assert_eq!(listing(&dir), vec!["spec.pdf"], "the earlier file is untouched and nothing new is left");
        assert_eq!(fs::read_to_string(dir.join("spec.pdf")).unwrap(), "earlier");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stream_that_ends_short_of_its_announced_length_is_not_kept() {
        let dir = scratch("short");
        let error = tauri::async_runtime::block_on(save_stream(&dir, "a.bin", Some(10), pieces(&[b"1234"]), STALL)).unwrap_err();
        assert_eq!(error.code, "transport-failed");
        assert!(listing(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stream_that_stalls_is_given_up_on() {
        let dir = scratch("stall");
        let source = Box::pin(stream::once(async {
            tokio::time::sleep(Duration::from_secs(5)).await;
            Ok::<_, ()>(b"late".to_vec())
        }));
        let error = tauri::async_runtime::block_on(save_stream(&dir, "a.bin", None, source, Duration::from_millis(50))).unwrap_err();
        assert_eq!(error.code, "transport-failed");
        assert!(listing(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_folder_that_cannot_be_written_is_a_failed_save() {
        let dir = scratch("gone").join("missing");
        let error = tauri::async_runtime::block_on(save_stream(&dir, "a.bin", None, pieces(&[b"x"]), STALL)).unwrap_err();
        assert_eq!(error.code, "download-failed");
        let _ = fs::remove_dir_all(dir.parent().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn a_read_only_folder_is_a_failed_save_that_leaves_nothing() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("readonly");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o500)).unwrap();
        let writable = fs::write(dir.join("probe"), "x").is_ok(); // root ignores the mode
        if !writable {
            let error = tauri::async_runtime::block_on(save_stream(&dir, "a.bin", None, pieces(&[b"x"]), STALL)).unwrap_err();
            assert_eq!(error.code, "download-failed");
        }
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_part_file_is_hidden_and_beside_the_final_name() {
        assert_eq!(part_path(&PathBuf::from("/d/Downloads/a (1).pdf")), PathBuf::from("/d/Downloads/.a (1).pdf.part"));
    }

    #[test]
    fn the_downloads_folder_is_created_when_missing_and_its_absence_reported() {
        let base = scratch("dl-dir");
        let dir = base.join("Downloads");
        assert_eq!(ensure_downloads_dir::<(), ()>(Ok(dir.clone()), Err(())).unwrap(), dir);
        assert!(dir.is_dir());
        assert_eq!(ensure_downloads_dir::<(), ()>(Err(()), Err(())).unwrap_err().code, "downloads-unavailable");
        // A file where the folder belongs cannot be made into one.
        fs::write(base.join("File"), "x").unwrap();
        assert_eq!(ensure_downloads_dir::<(), ()>(Ok(base.join("File").join("Downloads")), Err(())).unwrap_err().code, "downloads-unavailable");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn with_no_downloads_setting_the_folder_is_downloads_in_the_home_folder() {
        let home = scratch("dl-home");
        let dir = ensure_downloads_dir::<(), ()>(Err(()), Ok(home.clone())).unwrap();
        assert_eq!(dir, home.join("Downloads"));
        assert!(dir.is_dir());
        // The OS's own answer still wins over the fallback.
        let other = home.join("Elsewhere");
        assert_eq!(ensure_downloads_dir::<(), ()>(Ok(other.clone()), Ok(home.clone())).unwrap(), other);
        let _ = fs::remove_dir_all(&home);
    }

    /// A one-answer HTTP server on a loopback port: replies `raw` to the first request and returns what it was sent.
    fn serve_once(raw: Vec<u8>) -> (url::Url, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = url::Url::parse(&format!("http://{}/api/files/doc-1", listener.local_addr().unwrap())).unwrap();
        let handle = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 1024];
            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                let n = socket.read(&mut buffer).unwrap();
                if n == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..n]);
            }
            socket.write_all(&raw).unwrap();
            String::from_utf8_lossy(&request).into_owned()
        });
        (url, handle)
    }

    fn http_ok(body: &[u8]) -> Vec<u8> {
        let mut raw = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).into_bytes();
        raw.extend_from_slice(body);
        raw
    }

    #[test]
    fn a_fetched_file_is_saved_and_the_credential_travels_in_a_header_only() {
        let dir = scratch("fetch");
        let (url, server) = serve_once(http_ok(b"the file's bytes"));
        let saved = tauri::async_runtime::block_on(fetch_into(&reqwest::Client::new(), url, "hundredfold_auth=secret", &dir, "report.docx", STALL)).unwrap();
        let request = server.join().unwrap();
        assert_eq!(saved, "report.docx");
        assert_eq!(fs::read(dir.join("report.docx")).unwrap(), b"the file's bytes");
        let first_line = request.lines().next().unwrap();
        assert_eq!(first_line, "GET /api/files/doc-1 HTTP/1.1");
        assert!(!first_line.contains("secret"), "never in the address");
        assert!(request.to_ascii_lowercase().contains("cookie: hundredfold_auth=secret"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_answer_that_is_not_the_file_saves_nothing() {
        let dir = scratch("refused");
        let cases: [(&str, &str); 3] = [
            ("HTTP/1.1 404 Not Found\r\ncontent-length: 2\r\nconnection: close\r\n\r\nno", "download-refused"),
            ("HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nconnection: close\r\n\r\n", "download-refused"),
            ("HTTP/1.1 302 Found\r\nlocation: http://elsewhere.invalid/\r\ncontent-length: 0\r\nconnection: close\r\n\r\n", "redirect-denied"),
        ];
        let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
        for (raw, code) in cases {
            let (url, server) = serve_once(raw.as_bytes().to_vec());
            let error = tauri::async_runtime::block_on(fetch_into(&client, url, "c=1", &dir, "a.bin", STALL)).unwrap_err();
            server.join().unwrap();
            assert_eq!(error.code, code, "{raw}");
        }
        assert!(listing(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_connection_cut_mid_file_saves_nothing() {
        let dir = scratch("cut");
        // Announces ten bytes, sends four, hangs up.
        let (url, server) = serve_once(b"HTTP/1.1 200 OK\r\ncontent-length: 10\r\nconnection: close\r\n\r\n1234".to_vec());
        let error = tauri::async_runtime::block_on(fetch_into(&reqwest::Client::new(), url, "c=1", &dir, "a.bin", STALL)).unwrap_err();
        server.join().unwrap();
        assert_eq!(error.code, "transport-failed");
        assert!(listing(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_that_is_dropped_part_way_leaves_nothing() {
        let dir = scratch("dropped");
        // A stream that sends a piece and then waits for ever, polled until the piece is on disk, then dropped.
        let source = Box::pin(stream::iter(vec![Ok::<_, ()>(b"part".to_vec())]).chain(stream::pending()));
        tauri::async_runtime::block_on(async {
            let save = save_stream(&dir, "a.bin", None, source, Duration::from_secs(60));
            let _ = tokio::time::timeout(Duration::from_millis(300), save).await;
        });
        assert!(listing(&dir).is_empty(), "{:?}", listing(&dir));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_planted_part_file_is_not_followed() {
        let dir = scratch("planted");
        // The name the next save will claim is `a.bin`; its `.part` is already a link to somewhere else.
        #[cfg(unix)]
        {
            let target = dir.join("elsewhere");
            fs::write(&target, "keep").unwrap();
            std::os::unix::fs::symlink(&target, dir.join(".a.bin.part")).unwrap();
            let error = tauri::async_runtime::block_on(save_stream(&dir, "a.bin", None, pieces(&[b"x"]), STALL)).unwrap_err();
            assert_eq!(error.code, "download-failed");
            assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stale_part_file_is_left_alone_and_only_the_claim_is_removed() {
        let dir = scratch("stale");
        fs::write(dir.join(".a.bin.part"), "left by a killed save").unwrap();
        let error = tauri::async_runtime::block_on(save_stream(&dir, "a.bin", None, pieces(&[b"x"]), STALL)).unwrap_err();
        assert_eq!(error.code, "download-failed");
        assert_eq!(listing(&dir), vec![".a.bin.part"]);
        assert_eq!(fs::read_to_string(dir.join(".a.bin.part")).unwrap(), "left by a killed save");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_gateway_that_never_answers_is_given_up_on() {
        let dir = scratch("silent");
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = url::Url::parse(&format!("http://{}/api/files/doc-1", listener.local_addr().unwrap())).unwrap();
        let error = tauri::async_runtime::block_on(fetch_into(&reqwest::Client::new(), url, "c=1", &dir, "a.bin", Duration::from_millis(200))).unwrap_err();
        assert_eq!(error.code, "transport-failed");
        assert!(listing(&dir).is_empty());
        drop(listener);
        let _ = fs::remove_dir_all(&dir);
    }
}
