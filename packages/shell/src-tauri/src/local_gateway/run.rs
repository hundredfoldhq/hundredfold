//! Running `hundredfold start --daemon` and waiting for the gateway to answer.

use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    net::{TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

use super::install::{Host, Install};

const POLL: Duration = Duration::from_millis(200);
/// How long a daemon may be missing before it is taken to have died.
const GONE_AFTER: Duration = Duration::from_secs(2);

pub struct Limits {
    /// For `start --daemon` itself, which only spawns the daemon.
    pub command: Duration,
    /// For the daemon to listen.
    pub ready: Duration,
    /// For a gateway someone else is already starting.
    pub booting: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self { command: Duration::from_secs(30), ready: Duration::from_secs(60), booting: Duration::from_secs(20) }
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
    fs::read_to_string(home.join("gateway.pid")).ok()?.trim().parse().ok().filter(|pid| *pid > 0)
}

fn wait_for_listener(address: &str, port: u16, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    while Instant::now() < deadline {
        if listening(address, port) {
            return true;
        }
        sleep(POLL);
    }
    listening(address, port)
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
    // Another instance's home, port or token, when the app was started from one of its sessions.
    vars.retain(|name, _| {
        !name.eq_ignore_ascii_case("PATH")
            && (!name.starts_with("HUNDREDFOLD_") || name == "HUNDREDFOLD_INSTANCES_REGISTRY")
    });
    vars.insert("PATH".to_owned(), daemon_path(host, install, &inherited));
    vars.insert("HUNDREDFOLD_HOME".to_owned(), install.home.to_string_lossy().into_owned());
    vars
}

/// The lines of `file` from `offset` that `keep` takes, without terminal colours.
fn lines_of(file: &Path, offset: u64, keep: impl Fn(&str) -> bool) -> Vec<String> {
    let mut bytes = Vec::new();
    if let Ok(mut handle) = File::open(file) {
        let length = handle.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        // A log rotated since `offset` was read starts again.
        let from = if offset > length { 0 } else { offset.max(length.saturating_sub(16 * 1024)) };
        if handle.seek(SeekFrom::Start(from)).is_ok() {
            let _ = handle.read_to_end(&mut bytes);
        }
    }
    let text = String::from_utf8_lossy(&bytes);
    text.lines().map(plain).filter(|line| !line.is_empty() && keep(line)).collect()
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
    let output = File::create(log).map_err(|error| format!("Could not write {}: {error}", log.display()))?;
    let errors = output.try_clone().map_err(|error| error.to_string())?;
    let mut command = Command::new(&install.node);
    command
        .arg(&install.entry)
        .args(["start", "--daemon"])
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
                let mut said = lines_of(log, 0, |_| true);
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
    // `start` restarts a gateway it finds running, so one still booting (started at login, say) is waited for.
    if daemon_pid(&install.home).is_some_and(alive) && wait_for_listener(address, port, limits.booting) {
        return Ok(Ran::AlreadyStarting);
    }
    let logs = install.home.join("logs");
    fs::create_dir_all(&logs).map_err(|error| format!("Could not write to {}: {error}", logs.display()))?;
    let gateway_log = logs.join("gateway.log");
    let offset = fs::metadata(&gateway_log).map(|metadata| metadata.len()).unwrap_or(0);
    run_command(host, install, &logs.join("app-start.log"), limits.command)?;

    let why = |summary: String| {
        let mut errors = lines_of(&gateway_log, offset, |line| line.contains("[ERROR]"));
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
        if daemon_pid(&install.home).is_some_and(|pid| !alive(pid)) {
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
