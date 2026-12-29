//! Running `hundredfold start --daemon` and waiting for the gateway to answer.

use std::{
    fs::{self, OpenOptions},
    io::{Read, Seek, SeekFrom},
    net::{TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::OnceLock,
    thread::sleep,
    time::{Duration, Instant},
};

use super::{
    files::{open_regular, read_json, read_text, Links},
    install::{command_for, home_mark, same_dir, Host, Install},
};

const POLL: Duration = Duration::from_millis(200);
/// How long a daemon may be missing before it is taken to have died.
const GONE_AFTER: Duration = Duration::from_secs(2);

pub struct Limits {
    /// For `start --daemon` itself, which only spawns the daemon.
    pub command: Duration,
    /// For the daemon to listen.
    pub ready: Duration,
    /// For a gateway that is already running or starting to answer.
    pub booting: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self { command: Duration::from_secs(30), ready: Duration::from_secs(60), booting: Duration::from_secs(60) }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Ran {
    Started,
    AlreadyStarting,
}

pub fn listening(address: &str, port: u16) -> bool {
    (address, port)
        .to_socket_addrs()
        .into_iter()
        .flatten()
        .any(|socket| TcpStream::connect_timeout(&socket, Duration::from_millis(500)).is_ok())
}

/// Windows opens a console window for a console program started from a window.
pub fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

fn alive(pid: u32) -> bool {
    let mut command = if cfg!(windows) {
        let mut command = Command::new("tasklist");
        command.args(["/NH", "/FO", "CSV", "/FI", &format!("PID eq {pid}")]);
        command
    } else {
        let mut command = Command::new("kill");
        command.args(["-0", &pid.to_string()]);
        command
    };
    command.stdin(Stdio::null()).stderr(Stdio::null());
    hide_console(&mut command);
    command.output().is_ok_and(|output| {
        if cfg!(windows) {
            String::from_utf8_lossy(&output.stdout).contains(&format!("\"{pid}\""))
        } else {
            output.status.success()
        }
    })
}

fn daemon_pid(home: &Path) -> Option<u32> {
    read_text(&home.join("gateway.pid"), Links::Follow)?.trim().parse().ok().filter(|pid| *pid > 0)
}

/// What a process was started as, where the OS will say.
fn command_line(pid: u32) -> Option<String> {
    if cfg!(target_os = "linux") {
        let raw = fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        return Some(String::from_utf8_lossy(&raw).replace('\0', " "));
    }
    let mut command = if cfg!(windows) {
        let mut command = Command::new("powershell");
        let query = format!("(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').CommandLine");
        command.args(["-NoProfile", "-NonInteractive", "-Command", &query]);
        command
    } else {
        let mut command = Command::new("ps");
        command.args(["-p", &pid.to_string(), "-o", "command="]);
        command
    };
    command.stdin(Stdio::null()).stderr(Stdio::null());
    hide_console(&mut command);
    let output = command.output().ok().filter(|output| output.status.success())?;
    Some(String::from_utf8_lossy(&output.stdout).trim().to_owned()).filter(|line| !line.is_empty())
}

/// The names an install made before the rename carries: its command, and the prefixes of its variables.
struct Legacy {
    command: String,
    prefixes: Vec<String>,
}

fn legacy() -> &'static Legacy {
    static LEGACY: OnceLock<Legacy> = OnceLock::new();
    LEGACY.get_or_init(|| {
        let names: serde_json::Value =
            serde_json::from_str(include_str!("../../../../hundredfold/src/shared/legacy/names.json")).unwrap_or_default();
        let prefixes = names["envPrefixes"].as_array().into_iter().flatten();
        Legacy {
            command: names["codename"].as_str().unwrap_or_default().to_owned(),
            prefixes: prefixes.filter_map(|prefix| Some(format!("{}_", prefix.as_str()?))).collect(),
        }
    })
}

/// A daemon runs `daemon-entry.js`; a gateway in a terminal is `hundredfold ... start`, or the same by the
/// old command name, which the package still installs.
fn gateway_command(line: &str) -> bool {
    let named = |word: &str| word.rsplit(['/', '\\']).next() == Some(legacy().command.as_str());
    line.contains("daemon-entry")
        || (line.split_whitespace().any(|word| word == "start")
            && (line.contains("hundredfold") || line.split_whitespace().any(named)))
}

/// Whether process `pid` is alive and is this home's gateway rather than a reused id. A command line the
/// OS will not give up counts as a gateway: waiting costs less than killing one.
fn is_gateway_of(home: &Path, pid: u32) -> bool {
    if !alive(pid) || command_line(pid).is_some_and(|line| !gateway_command(&line)) {
        return false;
    }
    // Where the environment can be read, a daemon says whose it is.
    let environ = cfg!(target_os = "linux").then(|| fs::read(format!("/proc/{pid}/environ")).ok()).flatten();
    let other = environ.is_some_and(|environ| {
        environ
            .split(|byte| *byte == 0)
            .filter_map(|entry| std::str::from_utf8(entry).ok())
            .filter_map(|entry| entry.strip_prefix("HUNDREDFOLD_HOME="))
            .any(|theirs| !same_dir(Path::new(theirs), home))
    });
    !other
}

/// A gateway process of one home, and the port it says it serves.
pub struct Live {
    pub pid: u32,
    pub port: Option<u16>,
}

/// The gateway of `home`, if one is running or starting: a daemon leaves `gateway.pid`, and any gateway names
/// itself in its launch mark as it begins to start and in `gateway.json` once it is nearly up.
pub fn live_gateway(home: &Path) -> Option<Live> {
    let info = read_json(&home.join("gateway.json"));
    // A record copied along with another home names that home's gateway.
    let info = info.filter(|info| {
        info.get("home").and_then(|home| home.as_str()).is_none_or(|theirs| same_dir(Path::new(theirs), home))
    });
    let number = |key: &str| info.as_ref().and_then(|info| info.get(key)).and_then(|value| value.as_u64());
    let info_pid = number("pid").and_then(|pid| u32::try_from(pid).ok()).filter(|pid| *pid > 0);
    // A process id from inside a container means nothing here.
    let launched_pid = home_mark(home).filter(|mark| !mark.container).and_then(|mark| mark.pid).filter(|pid| *pid > 0);
    let pid = [daemon_pid(home), info_pid, launched_pid].into_iter().flatten().find(|pid| is_gateway_of(home, *pid))?;
    let port = number("port").and_then(|port| u16::try_from(port).ok()).filter(|_| info_pid == Some(pid));
    Some(Live { pid, port })
}

/// Why nothing can be done for a home whose gateway serves another port.
pub fn serving_elsewhere(host: &Host, home: &Path, live: &Live, address: &str, port: u16) -> Option<String> {
    let theirs = live.port.filter(|theirs| *theirs != port && listening(address, *theirs))?;
    Some(format!(
        "The gateway of this install is running on port {theirs} (process {}), not on port {port}. \
         Pair this app with port {theirs}, or stop it from a terminal and try again.\n{}",
        live.pid,
        command_for(host, home, "stop")
    ))
}

/// Waits for a gateway that is already there. `true`: it answers. `false`: there is none, so start one.
/// A live one is never handed to `start`, which would restart it, however long it takes.
fn wait_for_existing(host: &Host, home: &Path, address: &str, port: u16, limit: Duration) -> Result<bool, String> {
    let deadline = Instant::now() + limit;
    let mut seen = false;
    loop {
        if listening(address, port) {
            return Ok(true);
        }
        let Some(live) = live_gateway(home) else {
            if !std::mem::take(&mut seen) {
                return Ok(false);
            }
            // It has just gone: a restart puts its successor there a moment later.
            sleep(GONE_AFTER);
            continue;
        };
        seen = true;
        if let Some(reason) = serving_elsewhere(host, home, &live, address, port) {
            return Err(reason);
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "A gateway for this install is already running or still starting (process {}), but is not \
                 answering on port {port}. Try again in a moment, or stop it from a terminal.\n{}",
                live.pid,
                command_for(host, home, "stop")
            ));
        }
        sleep(POLL);
    }
}

/// An AppImage points library and data paths into its own mount, which is gone once the app closes.
fn without_bundle_paths(vars: &mut std::collections::BTreeMap<String, String>) {
    let Some(root) = vars.get("APPDIR").filter(|root| !root.is_empty()).cloned() else {
        return;
    };
    for name in ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] {
        vars.remove(name);
    }
    vars.retain(|_, value| {
        if !value.contains(&root) {
            return true;
        }
        *value = value.split(':').filter(|part| !part.is_empty() && !part.starts_with(&root)).collect::<Vec<_>>().join(":");
        !value.is_empty()
    });
}

/// The PATH the daemon, and so its engine CLIs, gets: the one it was last launched with, or the usual places,
/// then whatever the app has. The Node running it is always on it.
fn daemon_path(host: &Host, install: &Install, inherited: &str) -> String {
    let mut dirs: Vec<PathBuf> = Vec::new();
    match &install.path {
        Some(path) => dirs.extend(std::env::split_paths(path)),
        None => {
            dirs.push(host.home.join(".local/bin"));
            dirs.push(host.home.join(".npm-global/bin"));
            dirs.push(host.home.join(".bun/bin"));
            dirs.extend(host.system_prefixes.iter().map(|prefix| prefix.join("bin")));
        }
    }
    dirs.extend(std::env::split_paths(inherited));
    if let Some(node_dir) = install.node.parent() {
        if !dirs.iter().any(|dir| dir == node_dir) {
            dirs.insert(0, node_dir.to_path_buf());
        }
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| !dir.as_os_str().is_empty() && seen.insert(dir.clone()));
    std::env::join_paths(dirs).ok().and_then(|path| path.into_string().ok()).unwrap_or_else(|| inherited.to_owned())
}

fn environment(host: &Host, install: &Install) -> std::collections::BTreeMap<String, String> {
    let mut vars = host.vars.clone();
    without_bundle_paths(&mut vars);
    let inherited = vars
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| value.clone())
        .unwrap_or_default();
    // Another instance's home, port or token, when the app was started from one of its sessions. The gateway
    // also takes them under the old names.
    vars.retain(|name, _| {
        let upper = name.to_ascii_uppercase();
        let unprefixed = upper.trim_start_matches('_');
        let ours = unprefixed.starts_with("HUNDREDFOLD_") || legacy().prefixes.iter().any(|old| unprefixed.starts_with(old));
        upper != "PATH" && (!ours || upper == "HUNDREDFOLD_INSTANCES_REGISTRY")
    });
    vars.insert("PATH".to_owned(), daemon_path(host, install, &inherited));
    vars.insert("HUNDREDFOLD_HOME".to_owned(), install.home.to_string_lossy().into_owned());
    vars
}

/// The bytes of `file` from `from`, at most `limit` of them.
fn read_from(file: &Path, from: u64, limit: u64) -> Vec<String> {
    let mut bytes = Vec::new();
    if let Some(mut handle) = open_regular(file, Links::Follow) {
        if handle.seek(SeekFrom::Start(from)).is_ok() {
            let _ = handle.take(limit).read_to_end(&mut bytes);
        }
    }
    String::from_utf8_lossy(&bytes).lines().map(plain).filter(|line| !line.is_empty()).collect()
}

const WINDOW: u64 = 16 * 1024;

/// The latest lines a log gained since it was `offset` long.
fn added_to(log: &Path, offset: u64) -> Vec<String> {
    let length = fs::metadata(log).map(|metadata| metadata.len()).unwrap_or(0);
    // A log rotated since `offset` was read starts again.
    let from = if offset > length { 0 } else { offset.max(length.saturating_sub(WINDOW)) };
    read_from(log, from, WINDOW)
}

fn plain(line: &str) -> String {
    let mut out = String::new();
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            chars.by_ref().find(char::is_ascii_alphabetic);
        } else {
            out.push(c);
        }
    }
    out.trim().chars().take(400).collect()
}

fn run_command(host: &Host, install: &Install, log: &Path, limit: Duration) -> Result<(), String> {
    // A new file each time: whatever stands there, a link included, is replaced rather than written through.
    let _ = fs::remove_file(log);
    let output = OpenOptions::new().write(true).create_new(true).open(log).map_err(|error| format!("Could not write {}: {error}", log.display()))?;
    let errors = output.try_clone().map_err(|error| error.to_string())?;
    let mut command = Command::new(&install.node);
    command
        .arg(&install.entry)
        // Loading takes the command a while, and a gateway that came up meanwhile must not be restarted.
        .args(["start", "--daemon", "--if-stopped"])
        .current_dir(&install.home)
        .env_clear()
        .envs(environment(host, install))
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(errors);
    hide_console(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not run Node at {}: {error}", install.node.display()))?;
    let deadline = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => {
                // From the top: the CLI's reports and Node's errors both lead with what is wrong.
                let mut said = read_from(log, 0, WINDOW);
                said.truncate(10);
                return Err(format!("hundredfold start --daemon failed ({status}).\n{}", said.join("\n")));
            }
            Ok(None) if Instant::now() < deadline => sleep(POLL),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "hundredfold start --daemon did not finish within {} seconds. See {}.",
                    limit.as_secs(),
                    log.display()
                ));
            }
        }
    }
}

pub fn start(host: &Host, install: &Install, address: &str, port: u16, limits: &Limits) -> Result<Ran, String> {
    if wait_for_existing(host, &install.home, address, port, limits.booting)? {
        return Ok(Ran::AlreadyStarting);
    }
    let logs = install.home.join("logs");
    fs::create_dir_all(&logs).map_err(|error| format!("Could not write to {}: {error}", logs.display()))?;
    let gateway_log = logs.join("gateway.log");
    let offset = fs::metadata(&gateway_log).map(|metadata| metadata.len()).unwrap_or(0);
    run_command(host, install, &logs.join("app-start.log"), limits.command)?;

    let why = |summary: String| {
        let mut errors = added_to(&gateway_log, offset);
        errors.retain(|line| line.contains("[ERROR]"));
        errors.drain(..errors.len().saturating_sub(4));
        let errors = errors.join("\n");
        let see = format!("See {}.", gateway_log.display());
        if errors.is_empty() {
            format!("{summary} {see}")
        } else {
            format!("{summary} {see}\n{errors}")
        }
    };
    let deadline = Instant::now() + limits.ready;
    let mut gone_since: Option<Instant> = None;
    while Instant::now() < deadline {
        if listening(address, port) {
            return Ok(Ran::Started);
        }
        // One that found another gateway starting has left it to that one.
        if daemon_pid(&install.home).is_none_or(|pid| !alive(pid)) && live_gateway(&install.home).is_none() {
            if gone_since.get_or_insert_with(Instant::now).elapsed() >= GONE_AFTER {
                return Err(why("The gateway stopped while starting.".to_owned()));
            }
        } else {
            gone_since = None;
        }
        sleep(POLL);
    }
    Err(why(format!("The gateway did not answer on port {port} within {} seconds.", limits.ready.as_secs())))
}
