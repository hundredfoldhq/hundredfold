//! Which install on this computer is the paired gateway, and how to run it.
//!
//! An app started from the OS launcher does not have the shell's PATH, so the gateway leaves a record of the
//! Node and entry point that launched it (packages/hundredfold/src/gateway/launch-record.ts). Where those are
//! gone (an upgraded version manager), the usual install layouts of Node version managers and package managers
//! are searched.
//!
//! What to run never comes from the gateway's home: a container can share it, and what runs there must not
//! reach this computer through the app. The home only shows, by the mark in it, that its last launch is the one
//! recorded on this computer; a home that shows anything else is not started, and beyond its paired devices
//! nothing more of it is read.

use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

use super::files::{read_json, read_text, Links};
use serde::Deserialize;
use yaml_rust2::{Yaml, YamlLoader};

const PACKAGE: &str = "hundredfold";
const DEFAULT_PORT: u16 = 7777;
const VERSION_WAIT: Duration = Duration::from_secs(5);

/// The parts of this computer the search reads, so a test can stand in its own.
#[derive(Clone, Debug)]
pub struct Host {
    pub home: PathBuf,
    pub vars: BTreeMap<String, String>,
    /// System-wide install prefixes, not under the person's home.
    pub system_prefixes: Vec<PathBuf>,
}

impl Host {
    pub fn current(home: PathBuf) -> Self {
        let system_prefixes = if cfg!(windows) {
            Vec::new()
        } else {
            ["/opt/homebrew", "/usr/local", "/home/linuxbrew/.linuxbrew", "/usr"].iter().map(PathBuf::from).collect()
        };
        let vars = std::env::vars_os()
            .filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)))
            .collect();
        Self { home, vars, system_prefixes }
    }

    /// A variable that is set and not empty. Windows names are not case-sensitive.
    pub fn var(&self, name: &str) -> Option<&str> {
        self.vars
            .get(name)
            .or_else(|| {
                cfg!(windows)
                    .then(|| self.vars.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value))
                    .flatten()
            })
            .map(String::as_str)
            .filter(|value| !value.is_empty())
    }

    fn dir(&self, variable: &str, fallback: impl FnOnce() -> PathBuf) -> PathBuf {
        self.var(variable).map(PathBuf::from).unwrap_or_else(fallback)
    }

    /// Where the instances registry, and the launch records beside it, are kept (instances/directory.ts).
    fn registry(&self) -> PathBuf {
        if let Some(file) = self.var("HUNDREDFOLD_INSTANCES_REGISTRY") {
            return PathBuf::from(file);
        }
        let data = if cfg!(target_os = "macos") {
            self.home.join("Library/Application Support/Hundredfold")
        } else if cfg!(windows) {
            self.dir("APPDATA", || self.home.join("AppData/Roaming")).join("Hundredfold")
        } else {
            self.dir("XDG_CONFIG_HOME", || self.home.join(".config")).join(PACKAGE)
        };
        data.join("instances.json")
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LaunchRecord {
    home: PathBuf,
    node: PathBuf,
    node_version: String,
    entry: PathBuf,
    path: String,
    home_mark: String,
    recorded_at: String,
}

/// What the last launch of a home left in it, wherever that ran. Anything that can write the home can write
/// this, so it can stop a start and never shape one.
#[derive(Debug, Deserialize)]
pub struct HomeMark {
    mark: String,
    #[serde(default)]
    pub container: bool,
    /// The gateway that was launched, from the moment it begins to start.
    #[serde(default)]
    pub pid: Option<u32>,
}

/// The mark has to be in the home itself: a link could lead to a copy of the home, whose mark still matches.
pub fn home_mark(home: &Path) -> Option<HomeMark> {
    serde_json::from_str(&read_text(&home.join("launch.json"), Links::Refuse)?).ok()
}

/// The `hundredfold` command that acts on `home`, to type in a terminal.
pub fn command_for(host: &Host, home: &Path, arguments: &str) -> String {
    if same_dir(home, &host.home.join(format!(".{PACKAGE}"))) {
        return format!("{PACKAGE} {arguments}");
    }
    let home = home.to_string_lossy();
    if cfg!(windows) {
        return format!("$env:HUNDREDFOLD_HOME='{}'; {PACKAGE} {arguments}", home.replace('\'', "''"));
    }
    let plain = home.chars().all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c));
    let home = if plain { home.into_owned() } else { format!("'{}'", home.replace('\'', r"'\''")) };
    format!("HUNDREDFOLD_HOME={home} {PACKAGE} {arguments}")
}

/// Everything needed to run `hundredfold start --daemon` for one home.
#[derive(Debug, PartialEq, Eq)]
pub struct Install {
    pub home: PathBuf,
    pub node: PathBuf,
    pub entry: PathBuf,
    /// The PATH the gateway was last launched with, which its engine CLIs are found on.
    pub path: Option<String>,
}

pub fn same_dir(a: &Path, b: &Path) -> bool {
    let real = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    real(a) == real(b)
}

fn launch_records(host: &Host) -> Vec<LaunchRecord> {
    let Some(dir) = host.registry().parent().map(|parent| parent.join("launches")) else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.path().extension().is_some_and(|extension| extension == "json"))
        .filter_map(|entry| serde_json::from_str(&read_text(&entry.path(), Links::Follow)?).ok())
        .collect()
}

/// Every home on this computer that might be a gateway's.
fn candidate_homes(host: &Host, records: &[LaunchRecord]) -> Vec<PathBuf> {
    let mut homes: Vec<PathBuf> = Vec::new();
    let mut add = |home: PathBuf| {
        if home.join("config.yaml").is_file() && !homes.iter().any(|known| same_dir(known, &home)) {
            homes.push(home);
        }
    };
    if let Some(home) = host.var("HUNDREDFOLD_HOME") {
        add(PathBuf::from(home));
    }
    add(host.home.join(format!(".{PACKAGE}")));
    let registry = read_json(&host.registry());
    let instances = registry.as_ref().and_then(|file| file.get("instances")).and_then(|list| list.as_array());
    for instance in instances.into_iter().flatten() {
        if let Some(home) = instance.get("home").and_then(|home| home.as_str()) {
            add(PathBuf::from(home));
        }
    }
    for record in records {
        add(record.home.clone());
    }
    homes
}

fn has_device(home: &Path, device_id: &str) -> bool {
    let devices = read_json(&home.join("auth-devices.json"));
    devices
        .as_ref()
        .and_then(|file| file.get("devices"))
        .and_then(|list| list.as_array())
        .is_some_and(|list| list.iter().any(|device| device.get("id").and_then(|id| id.as_str()) == Some(device_id)))
}

/// The port and bind address `start` will use, from the home's config.yaml. A port that cannot be read
/// (an environment reference, a file that does not parse) is `None`, and `start` says what is wrong with it.
fn configured(home: &Path) -> (Option<u16>, String) {
    let text = read_text(&home.join("config.yaml"), Links::Follow).unwrap_or_default();
    let Ok(documents) = YamlLoader::load_from_str(&text) else {
        return (None, "127.0.0.1".to_owned());
    };
    let document = documents.into_iter().next();
    let gateway = document.as_ref().map(|document| &document["gateway"]);
    let port = match gateway.map(|gateway| &gateway["port"]) {
        Some(Yaml::Integer(port)) => u16::try_from(*port).ok().filter(|port| *port != 0).or(Some(DEFAULT_PORT)),
        Some(Yaml::String(text)) => text.parse().ok(),
        _ => Some(DEFAULT_PORT),
    };
    let address = gateway.and_then(|gateway| gateway["host"].as_str()).unwrap_or("127.0.0.1").to_owned();
    (port, address)
}

fn reachable_on_loopback(address: &str) -> bool {
    matches!(address, "" | "localhost" | "0.0.0.0" | "::")
        || address.parse::<std::net::IpAddr>().is_ok_and(|address| address.is_loopback())
}

/// The home of the gateway this app is paired with on `port` and its last launch, or why there is none to start.
fn paired_home<'a>(
    host: &Host,
    records: &'a [LaunchRecord],
    device_id: &str,
    port: u16,
) -> Result<(PathBuf, &'a LaunchRecord), String> {
    let mut refusal = None;
    let mut paired = Vec::new();
    for home in candidate_homes(host, records) {
        if device_id.is_empty() || !has_device(&home, device_id) {
            continue;
        }
        match last_launched_here(host, records, &home) {
            Ok(record) => paired.push((home, record)),
            Err(reason) => refusal = refusal.or(Some(reason)),
        }
    }
    let Some((first, _)) = paired.first() else {
        return Err(refusal.unwrap_or_else(|| {
            format!(
                "No Hundredfold install on this computer is paired with this app, so nothing was started. \
                 If the gateway on port {port} is on another machine, reached through a tunnel, check the tunnel."
            )
        }));
    };
    let (configured_port, address) = configured(first);
    let configured_port = configured_port.map_or_else(|| "?".to_owned(), |port| port.to_string());
    let elsewhere = format!(
        "The install at {} is configured for {address} port {configured_port}, not this address on port {port}.",
        first.display()
    );
    paired
        .into_iter()
        .filter(|(home, _)| {
            let (configured_port, address) = configured(home);
            configured_port.is_none_or(|configured| configured == port) && reachable_on_loopback(&address)
        })
        // The home launched most recently, when two installs hold the same pairing (a copied home).
        .max_by(|(_, a), (_, b)| a.recorded_at.cmp(&b.recorded_at))
        .ok_or(elsewhere)
}

/// The latest launch of `home` on this computer.
fn record_for<'a>(records: &'a [LaunchRecord], home: &Path) -> Option<&'a LaunchRecord> {
    records
        .iter()
        .filter(|record| same_dir(&record.home, home))
        .max_by(|a, b| a.recorded_at.cmp(&b.recorded_at))
}

/// The record of the last launch of `home`, if that was on this computer, or why it is not started.
fn last_launched_here<'a>(host: &Host, records: &'a [LaunchRecord], home: &Path) -> Result<&'a LaunchRecord, String> {
    let mark = home_mark(home);
    let record = record_for(records, home);
    if let Some(record) = record {
        if mark.as_ref().is_some_and(|mark| mark.mark == record.home_mark) {
            return Ok(record);
        }
    }
    let why = if mark.is_some_and(|mark| mark.container) {
        "This gateway last ran in a container. Start the container (docker compose up -d)."
    } else if record.is_some() {
        "The app cannot tell that this gateway last ran on this computer, so it does not start it."
    } else {
        "The app does not know yet how this gateway is started on this computer."
    };
    Err(format!("{why}\n{}", start_once(host, home)))
}

fn start_once(host: &Host, home: &Path) -> String {
    format!(
        "To run it here, start it once from a terminal. The app can start it after that.\n{}",
        command_for(host, home, "start --daemon")
    )
}

pub fn find(host: &Host, device_id: &str, port: u16) -> Result<Install, String> {
    let records = launch_records(host);
    let (home, record) = paired_home(host, &records, device_id, port)?;
    let (node, entry) = if record.node.is_file() && record.entry.is_file() {
        (record.node.clone(), record.entry.clone())
    } else {
        discover(host, record)?
    };
    Ok(Install { home, node, entry, path: Some(record.path.clone()).filter(|path| !path.is_empty()) })
}

type Version = (u32, u32, u32);

fn parse_version(text: &str) -> Option<Version> {
    let core = text.trim().trim_start_matches('v').split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|part| part.parse::<u32>().ok());
    Some((parts.next()??, parts.next()??, parts.next()??))
}

/// Whether the gateway runs on this Node: its package.json `engines`, `^22.14 || >=23.6`.
fn runs_gateway((major, minor, _): Version) -> bool {
    match major {
        22 => minor >= 14,
        23 => minor >= 6,
        _ => major > 23,
    }
}

/// What `node --version` says, for a Node the gateway can run on.
fn node_version(node: &Path) -> Option<Version> {
    if !node.is_file() {
        return None;
    }
    let mut command = Command::new(node);
    command.arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    crate::local_gateway::run::hide_console(&mut command);
    let mut child = command.spawn().ok()?;
    let deadline = Instant::now() + VERSION_WAIT;
    while child.try_wait().ok()?.is_none() {
        // A shim that hangs (waiting to download a version, say) must not hold the app.
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        sleep(Duration::from_millis(20));
    }
    let mut said = String::new();
    child.stdout.take()?.read_to_string(&mut said).ok()?;
    parse_version(&said).filter(|version| runs_gateway(*version))
}

/// The entry point and version of the Hundredfold package in `package`, if it is one.
fn package_at(package: &Path) -> Option<(PathBuf, Version)> {
    let manifest = read_json(&package.join("package.json"))?;
    if manifest.get("name").and_then(|name| name.as_str()) != Some(PACKAGE) {
        return None;
    }
    let version = manifest.get("version").and_then(|version| version.as_str()).and_then(parse_version)?;
    let entry = package.join("dist/bin/hundredfold.js");
    entry.is_file().then_some((entry, version))
}

fn node_in(prefix: &Path) -> PathBuf {
    if cfg!(windows) {
        prefix.join("node.exe")
    } else {
        prefix.join("bin/node")
    }
}

fn package_in(prefix: &Path) -> PathBuf {
    if cfg!(windows) {
        prefix.join("node_modules").join(PACKAGE)
    } else {
        prefix.join("lib/node_modules").join(PACKAGE)
    }
}

fn children(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .map(|entries| entries.filter_map(|entry| entry.ok()).map(|entry| entry.path()).collect())
        .unwrap_or_default()
}

/// One install prefix per Node version a version manager holds, and the system-wide ones.
fn node_prefixes(host: &Host) -> Vec<PathBuf> {
    let home = &host.home;
    let local = host.dir("LOCALAPPDATA", || home.join("AppData/Local"));
    let roaming = host.dir("APPDATA", || home.join("AppData/Roaming"));
    let mut prefixes = Vec::new();
    // nvm, asdf, mise, nodenv: a directory per version.
    prefixes.extend(children(&host.dir("NVM_DIR", || home.join(".nvm")).join("versions/node")));
    prefixes.extend(children(&host.dir("ASDF_DATA_DIR", || home.join(".asdf")).join("installs/nodejs")));
    prefixes.extend(children(&host.dir("MISE_DATA_DIR", || home.join(".local/share/mise")).join("installs/node")));
    prefixes.extend(children(&home.join(".nodenv/versions")));
    // fnm keeps each version under `installation`.
    let mut fnm = vec![home.join(".local/share/fnm"), home.join("Library/Application Support/fnm"), home.join(".fnm"), roaming.join("fnm")];
    fnm.extend(host.var("FNM_DIR").map(PathBuf::from));
    for root in fnm {
        prefixes.extend(children(&root.join("node-versions")).into_iter().map(|version| version.join("installation")));
    }
    // volta's Node images.
    prefixes.extend(children(&volta_home(host).join("tools/image/node")));
    if cfg!(windows) {
        prefixes.extend(children(&host.dir("NVM_HOME", || roaming.join("nvm"))));
        prefixes.extend(children(&local.join("mise/installs/node")));
        prefixes.extend(host.var("ProgramFiles").map(|dir| Path::new(dir).join("nodejs")));
    }
    prefixes.extend(host.var("N_PREFIX").map(PathBuf::from));
    prefixes.extend(host.system_prefixes.iter().cloned());
    // Homebrew's versioned Nodes are keg-only: nothing links them into `bin`.
    for brew in &host.system_prefixes {
        prefixes.extend(children(&brew.join("opt")).into_iter().filter(|keg| {
            keg.file_name().and_then(|name| name.to_str()).is_some_and(|name| name == "node" || name.starts_with("node@"))
        }));
    }
    // Whatever PATH the app did get: useful when it was started from a shell.
    for dir in std::env::split_paths(host.var("PATH").unwrap_or_default()) {
        let prefix = if cfg!(windows) { Some(dir.as_path()) } else { dir.parent() };
        prefixes.extend(prefix.map(Path::to_path_buf));
    }
    prefixes
}

fn volta_home(host: &Host) -> PathBuf {
    host.dir("VOLTA_HOME", || {
        if cfg!(windows) {
            host.dir("LOCALAPPDATA", || host.home.join("AppData/Local")).join("Volta")
        } else {
            host.home.join(".volta")
        }
    })
}

/// Global installs kept apart from the Node that runs them: npm prefixes, pnpm, volta, Homebrew's formula.
fn detached_packages(host: &Host) -> Vec<PathBuf> {
    let home = &host.home;
    let mut packages = vec![
        package_in(&home.join(".npm-global")),
        package_in(&home.join(".local")),
    ];
    if let Ok(npmrc) = fs::read_to_string(home.join(".npmrc")) {
        for line in npmrc.lines() {
            if let Some((key, value)) = line.split_once('=') {
                if key.trim() == "prefix" {
                    let value = value.trim().trim_matches('"');
                    let prefix = value.strip_prefix("~/").map_or_else(|| PathBuf::from(value), |rest| home.join(rest));
                    packages.push(package_in(&prefix));
                }
            }
        }
    }
    if cfg!(windows) {
        packages.push(package_in(&host.dir("APPDATA", || home.join("AppData/Roaming")).join("npm")));
    }
    let mut pnpm = vec![home.join(".local/share/pnpm"), home.join("Library/pnpm")];
    pnpm.extend(host.var("PNPM_HOME").map(PathBuf::from));
    pnpm.extend(host.var("LOCALAPPDATA").map(|dir| Path::new(dir).join("pnpm")));
    for root in pnpm {
        for layout in children(&root.join("global")) {
            packages.push(layout.join("node_modules").join(PACKAGE));
        }
    }
    let volta = volta_home(host).join("tools/image/packages").join(PACKAGE);
    packages.push(volta.join("lib/node_modules").join(PACKAGE));
    packages.push(volta.join("node_modules").join(PACKAGE));
    for prefix in &host.system_prefixes {
        packages.push(package_in(&prefix.join("opt").join(PACKAGE).join("libexec")));
    }
    packages
}

/// The Node volta pinned the package to when it was installed.
fn volta_node(host: &Host) -> Option<PathBuf> {
    let record = read_json(&volta_home(host).join("tools/user/packages").join(format!("{PACKAGE}.json")))?;
    let version = record.get("platform")?.get("node")?.as_str()?;
    Some(node_in(&volta_home(host).join("tools/image/node").join(version)))
}

/// The Node to run a package kept apart from any: the major it was last run on, else the one volta pinned it
/// to, else the newest.
fn node_for(host: &Host, entry: &Path, nodes: &[(Version, PathBuf)], major: Option<u32>) -> Option<(Version, PathBuf)> {
    let same_major = nodes.iter().rev().find(|(version, _)| Some(version.0) == major);
    let volta = volta_node(host).filter(|_| entry.starts_with(volta_home(host)));
    let pinned = volta.and_then(|pinned| nodes.iter().find(|(_, node)| *node == pinned));
    same_major.or(pinned).or(nodes.last()).cloned()
}

/// Finds a Node and entry point. The newest Hundredfold wins, wherever it is; one installed beside a Node
/// runs on that Node, the one it was installed under.
fn discover(host: &Host, record: &LaunchRecord) -> Result<(PathBuf, PathBuf), String> {
    let prefixes = node_prefixes(host);
    let mut found: Vec<(PathBuf, Version)> = Vec::new();
    for prefix in &prefixes {
        let node = node_in(prefix);
        if found.iter().any(|(known, _)| *known == node) {
            continue;
        }
        if let Some(version) = node_version(&node) {
            found.push((node, version));
        }
    }
    let mut nodes: Vec<(Version, PathBuf)> = found.into_iter().map(|(node, version)| (version, node)).collect();
    nodes.sort();
    let major = parse_version(&record.node_version).map(|version| version.0);

    // The recorded entry point is still there but its Node is gone (an upgraded version manager).
    if record.entry.is_file() {
        if let Some((_, node)) = node_for(host, &record.entry, &nodes, major) {
            return Ok((node, record.entry.clone()));
        }
    }

    let beside = prefixes.iter().filter_map(|prefix| {
        let (entry, package) = package_at(&package_in(prefix))?;
        let (version, node) = nodes.iter().find(|(_, node)| *node == node_in(prefix))?;
        Some(((package, true, *version), node.clone(), entry))
    });
    let detached: Vec<(PathBuf, Version)> = detached_packages(host).iter().filter_map(|package| package_at(package)).collect();
    let apart = detached.iter().filter_map(|(entry, package)| {
        let (version, node) = node_for(host, entry, &nodes, major)?;
        Some(((*package, false, version), node, entry.clone()))
    });
    if let Some((_, node, entry)) = beside.chain(apart).max_by(|a, b| a.0.cmp(&b.0)) {
        return Ok((node, entry));
    }
    let installed = record.entry.is_file()
        || !detached.is_empty()
        || prefixes.iter().any(|prefix| package_at(&package_in(prefix)).is_some());
    Err(if !installed {
        format!(
            "Hundredfold is no longer where it last ran on this computer, and no other install was found.\n{}",
            start_once(host, &record.home)
        )
    } else if nodes.is_empty() {
        "Could not find Node.js 22.14 or newer (23.6 on version 23) to run Hundredfold.".to_owned()
    } else {
        // There is a Node that would do, but the only installs are under others.
        "Hundredfold is not installed under a Node.js that can run it. Install it again under Node.js 22.14 or newer (23.6 on version 23).".to_owned()
    })
}
