use std::{
    fs,
    net::TcpListener,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

use super::{check, install, run::Limits, start, Host, Outcome};
use crate::origin::CanonicalOrigin;

/// A script written while another test forks can be "text file busy", so these run one at a time.
static SERIAL: Mutex<()> = Mutex::new(());

const DEVICE: &str = "dev_paired";

/// A computer with nothing on it but what a test puts there.
struct Computer {
    root: PathBuf,
    host: Host,
    _serial: MutexGuard<'static, ()>,
}

impl Drop for Computer {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn computer(name: &str) -> Computer {
    let serial = SERIAL.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let root = std::env::temp_dir().join(format!("hf-local-gateway-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("user")).unwrap();
    let host = Host {
        home: root.join("user"),
        // What a launcher gives an app: a bare PATH without any version manager on it.
        vars: [
            ("PATH".to_owned(), "/usr/bin:/bin".to_owned()),
            // The same place on every OS the tests run on.
            ("HUNDREDFOLD_INSTANCES_REGISTRY".to_owned(), root.join("user/registry/instances.json").display().to_string()),
        ]
        .into(),
        system_prefixes: Vec::new(),
    };
    Computer { root, host, _serial: serial }
}

fn write(file: &Path, text: &str) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, text).unwrap();
}

/// A stand-in for node: answers `--version`, and runs `start` as `body` says.
fn fake_node(file: &Path, version: &str, body: &str) {
    write(
        file,
        &format!("#!/bin/sh\nif [ \"$1\" = --version ]; then echo v{version}; exit 0; fi\n{body}\n"),
    );
    fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
}

const SAYS_WHAT_IT_GOT: &str = r#"printf '%s\n' "$0" "$@" > "$HUNDREDFOLD_HOME/seen-args"
/usr/bin/env > "$HUNDREDFOLD_HOME/seen-env""#;

fn unlaunched_home(home: &Path, port: u16, device: &str) {
    write(&home.join("config.yaml"), &format!("gateway:\n  port: {port}\n  host: 127.0.0.1\n"));
    write(&home.join("auth-devices.json"), &format!(r#"{{"devices":[{{"id":"{device}"}}]}}"#));
}

/// A home last launched on this computer, by an install that has gone since, so the search has to find one.
fn gateway_home(computer: &Computer, home: &Path, port: u16, device: &str) {
    unlaunched_home(home, port, device);
    let gone = computer.root.join("gone");
    launched(computer, home, &gone.join("node"), "0.0.0", &gone.join("hundredfold.js"), "");
}

fn package(dir: &Path, version: &str) -> PathBuf {
    write(&dir.join("package.json"), &format!(r#"{{"name":"hundredfold","version":"{version}"}}"#));
    let entry = dir.join("dist/bin/hundredfold.js");
    write(&entry, "");
    entry
}

/// An nvm install: a Node version with Hundredfold installed under it.
fn nvm_install(user: &Path, node: &str, hundredfold: &str, body: &str) -> (PathBuf, PathBuf) {
    let prefix = user.join(".nvm/versions/node").join(format!("v{node}"));
    fake_node(&prefix.join("bin/node"), node, body);
    let entry = package(&prefix.join("lib/node_modules/hundredfold"), hundredfold);
    (prefix.join("bin/node"), entry)
}

const MARK: &str = "mark-of-the-launch-here";

/// What a launch on this computer leaves: the record beside the registry, and its mark in the home.
fn launched(computer: &Computer, home: &Path, node: &Path, node_version: &str, entry: &Path, path: &str) {
    let record = serde_json::json!({
        "version": 1, "home": home, "node": node, "nodeVersion": node_version, "entry": entry, "path": path,
        "homeMark": MARK, "recordedAt": "2026-01-01T00:00:00.000Z",
    });
    write(&record_file(computer), &record.to_string());
    write(&home.join("launch.json"), &serde_json::json!({"version": 1, "mark": MARK, "container": false}).to_string());
}

fn record_file(computer: &Computer) -> PathBuf {
    computer.host.home.join("registry/launches/one.json")
}

const RECORDED_PATH: &str = "/recorded/bin:/usr/bin";

fn launch_record(computer: &Computer, home: &Path, node: &Path, entry: &Path) {
    launched(computer, home, node, "24.1.0", entry, RECORDED_PATH);
}

/// A port nothing listens on.
fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn origin(port: u16) -> CanonicalOrigin {
    CanonicalOrigin::parse(&format!("http://127.0.0.1:{port}")).unwrap()
}

fn quick() -> Limits {
    Limits {
        command: Duration::from_secs(5),
        ready: Duration::from_secs(8),
        booting: Duration::from_millis(600),
    }
}

/// Listens on `port` once the fake start has run, as the daemon would.
fn daemon_listens_after_start(home: &Path, port: u16) -> thread::JoinHandle<Option<TcpListener>> {
    let marker = home.join("seen-env");
    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            if marker.exists() {
                thread::sleep(Duration::from_millis(300));
                return TcpListener::bind(("127.0.0.1", port)).ok();
            }
            thread::sleep(Duration::from_millis(50));
        }
        None
    })
}

#[test]
fn a_remote_gateway_is_left_alone() {
    let computer = computer("remote");
    let remote = CanonicalOrigin::parse("https://gateway.example.com").unwrap();
    assert_eq!(check(&computer.host, &remote, DEVICE), Outcome::Remote);
    assert_eq!(start(&computer.host, &remote, DEVICE, &quick()), Outcome::Remote);
}

#[test]
fn a_running_gateway_is_not_started_again() {
    let computer = computer("running");
    let home = computer.host.home.join(".hundredfold");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    gateway_home(&computer, &home, port, DEVICE);
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", SAYS_WHAT_IT_GOT);
    assert_eq!(check(&computer.host, &origin(port), DEVICE), Outcome::Running);
    assert_eq!(start(&computer.host, &origin(port), DEVICE, &quick()), Outcome::Running);
    assert!(!home.join("seen-args").exists(), "nothing was run");
}

#[test]
fn a_loopback_address_with_no_install_of_this_pairing_starts_nothing() {
    // A tunnel to another machine looks like this: an install here, but not the one this app is paired with.
    let computer = computer("tunnel");
    let home = computer.host.home.join(".hundredfold");
    let port = free_port();
    gateway_home(&computer, &home, port, "dev_someone_else");
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", SAYS_WHAT_IT_GOT);
    for outcome in [check(&computer.host, &origin(port), DEVICE), start(&computer.host, &origin(port), DEVICE, &quick())] {
        let Outcome::Unavailable { reason } = outcome else { panic!("{outcome:?}") };
        assert!(reason.contains("paired with this app"), "{reason}");
    }
    assert!(!home.join("seen-args").exists());
}

#[test]
fn the_configured_port_must_be_the_one_the_app_is_paired_on() {
    let computer = computer("port");
    let home = computer.host.home.join(".hundredfold");
    gateway_home(&computer, &home, 4001, DEVICE);
    let outcome = check(&computer.host, &origin(free_port()), DEVICE);
    let Outcome::Unavailable { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("configured for 127.0.0.1 port 4001"), "{reason}");
}

#[test]
fn a_config_that_does_not_parse_is_left_for_start_to_report() {
    let computer = computer("broken-config");
    let home = computer.host.home.join(".hundredfold");
    let port = free_port();
    gateway_home(&computer, &home, port, DEVICE);
    write(&home.join("config.yaml"), "gateway: [unclosed\n");
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", "echo 'Error: config.yaml line 1'; seq 1 9000; exit 1");
    let outcome = start(&computer.host, &origin(port), DEVICE, &quick());
    let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("Error: config.yaml line 1"), "the first line survives a long report: {reason}");
    assert_eq!(reason.lines().count(), 11, "{reason}");
}

#[test]
fn it_starts_the_recorded_node_and_entry_for_the_home_and_waits_for_it() {
    let computer = computer("recorded");
    // A custom home only the launch record knows about.
    let home = computer.root.join("elsewhere/hf");
    let port = free_port();
    gateway_home(&computer, &home, port, DEVICE);
    let node = computer.root.join("odd place/node");
    fake_node(&node, "24.1.0", SAYS_WHAT_IT_GOT);
    let entry = package(&computer.root.join("odd place/pkg"), "1.0.0");
    launch_record(&computer, &home, &node, &entry);
    let mut host = computer.host.clone();
    host.vars.insert("HUNDREDFOLD_PORT".to_owned(), "1".to_owned());
    host.vars.insert("HUNDREDFOLD_HOME".to_owned(), "/another/instance".to_owned());
    assert_eq!(check(&host, &origin(port), DEVICE), Outcome::Stopped);

    let daemon = daemon_listens_after_start(&home, port);
    assert_eq!(start(&host, &origin(port), DEVICE, &quick()), Outcome::Started);
    drop(daemon.join().unwrap());

    let args = fs::read_to_string(home.join("seen-args")).unwrap();
    assert_eq!(args.lines().collect::<Vec<_>>(), [node.to_str().unwrap(), entry.to_str().unwrap(), "start", "--daemon", "--if-stopped"]);
    let env = fs::read_to_string(home.join("seen-env")).unwrap();
    assert!(env.contains(&format!("HUNDREDFOLD_HOME={}", home.display())), "{env}");
    assert!(!env.contains("HUNDREDFOLD_PORT"), "{env}");
    let path = env.lines().find_map(|line| line.strip_prefix("PATH=")).unwrap();
    let node_dir = node.parent().unwrap().display();
    assert_eq!(path, format!("{node_dir}:/recorded/bin:/usr/bin:/bin"), "the recorded PATH, then the app's");
}

#[test]
fn when_the_recorded_install_is_gone_it_finds_the_one_a_version_manager_holds() {
    let computer = computer("discover");
    let home = computer.host.home.join(".hundredfold");
    gateway_home(&computer, &home, 4002, DEVICE);
    nvm_install(&computer.host.home, "22.3.0", "1.0.0", "");
    let (node, entry) = nvm_install(&computer.host.home, "24.1.0", "1.2.0", "");
    nvm_install(&computer.host.home, "25.0.0", "1.1.0", "");
    // Too old to run the gateway, whatever it has installed.
    nvm_install(&computer.host.home, "18.0.0", "9.0.0", "");
    let found = install::find(&computer.host, DEVICE, 4002).unwrap();
    assert_eq!((found.node, found.entry, found.path), (node, entry, None), "the newest Hundredfold, on its own Node");
}

#[test]
fn it_only_picks_a_node_the_gateway_runs_on() {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../hundredfold/package.json");
    let manifest: serde_json::Value = serde_json::from_str(&fs::read_to_string(manifest).unwrap()).unwrap();
    assert_eq!(manifest["engines"]["node"], "^22.14 || >=23.6", "the range `runs_gateway` and its message follow");

    let computer = computer("engines");
    let user = computer.host.home.clone();
    gateway_home(&computer, &user.join(".hundredfold"), 4011, DEVICE);
    let entry = package(&user.join(".npm-global/lib/node_modules/hundredfold"), "1.0.0");
    let add_node = |version: &str| {
        let node = user.join(format!(".nvm/versions/node/v{version}/bin/node"));
        fake_node(&node, version, "");
        node
    };
    for refused in ["18.20.0", "22.13.1", "23.5.0"] {
        add_node(refused);
    }
    let reason = install::find(&computer.host, DEVICE, 4011).unwrap_err();
    assert!(reason.contains("Could not find Node.js 22.14 or newer"), "{reason}");
    // Each is the newest so far that will do. 22.14 is picked over the newer 23.5, which will not.
    for accepted in ["22.14.0", "23.6.0", "24.0.0"] {
        let node = add_node(accepted);
        let found = install::find(&computer.host, DEVICE, 4011).unwrap();
        assert_eq!((found.node, &found.entry), (node, &entry));
    }
}

#[test]
fn a_recorded_entry_left_with_only_an_old_node_is_not_reported_as_gone() {
    let computer = computer("old-node-left");
    let user = computer.host.home.clone();
    let home = user.join(".hundredfold");
    unlaunched_home(&home, 4012, DEVICE);
    // Somewhere the search does not look, like a source checkout.
    let entry = package(&computer.root.join("pkg"), "1.0.0");
    launch_record(&computer, &home, &computer.root.join("removed/bin/node"), &entry);
    fake_node(&user.join(".nvm/versions/node/v22.9.0/bin/node"), "22.9.0", "");
    let reason = install::find(&computer.host, DEVICE, 4012).unwrap_err();
    assert!(reason.contains("Could not find Node.js 22.14 or newer"), "{reason}");
}

#[test]
fn an_install_under_an_old_node_is_not_reported_as_a_missing_node() {
    let computer = computer("old-node-beside");
    let user = computer.host.home.clone();
    gateway_home(&computer, &user.join(".hundredfold"), 4013, DEVICE);
    nvm_install(&user, "22.9.0", "1.0.0", "");
    let reason = install::find(&computer.host, DEVICE, 4013).unwrap_err();
    assert!(reason.contains("Could not find Node.js 22.14 or newer"), "{reason}");
    fake_node(&user.join(".nvm/versions/node/v24.0.0/bin/node"), "24.0.0", "");
    let reason = install::find(&computer.host, DEVICE, 4013).unwrap_err();
    assert!(reason.contains("Install it again under Node.js 22.14 or newer"), "{reason}");
}

#[test]
fn a_package_kept_apart_from_node_runs_on_the_newest_node_found() {
    let computer = computer("detached");
    let user = computer.host.home.clone();
    gateway_home(&computer, &user.join(".hundredfold"), 4003, DEVICE);
    let node = user.join(".local/share/fnm/node-versions/v24.2.0/installation/bin/node");
    fake_node(&node, "24.2.0", "");
    let entry = package(&user.join(".local/share/pnpm/global/5/node_modules/hundredfold"), "1.0.0");
    let found = install::find(&computer.host, DEVICE, 4003).unwrap();
    assert_eq!((found.node, found.entry), (node, entry));
}

#[test]
fn volta_runs_the_package_on_the_node_it_pinned() {
    let computer = computer("volta");
    let user = computer.host.home.clone();
    gateway_home(&computer, &user.join(".hundredfold"), 4004, DEVICE);
    fake_node(&user.join(".volta/tools/image/node/22.14.0/bin/node"), "22.14.0", "");
    fake_node(&user.join(".volta/tools/image/node/24.0.0/bin/node"), "24.0.0", "");
    let entry = package(&user.join(".volta/tools/image/packages/hundredfold/lib/node_modules/hundredfold"), "1.0.0");
    write(&user.join(".volta/tools/user/packages/hundredfold.json"), r#"{"platform":{"node":"22.14.0"}}"#);
    let found = install::find(&computer.host, DEVICE, 4004).unwrap();
    assert_eq!((found.node, found.entry), (user.join(".volta/tools/image/node/22.14.0/bin/node"), entry));
}

#[test]
fn a_recorded_node_that_is_gone_is_replaced_by_one_of_the_same_major() {
    let computer = computer("upgraded");
    let user = computer.host.home.clone();
    let home = user.join(".hundredfold");
    gateway_home(&computer, &home, 4005, DEVICE);
    let entry = package(&computer.root.join("pkg"), "1.0.0");
    launch_record(&computer, &home, &computer.root.join("removed/bin/node"), &entry);
    let same_major = user.join(".nvm/versions/node/v24.9.0/bin/node");
    fake_node(&same_major, "24.9.0", "");
    fake_node(&user.join(".nvm/versions/node/v26.0.0/bin/node"), "26.0.0", "");
    let found = install::find(&computer.host, DEVICE, 4005).unwrap();
    assert_eq!((found.node, found.entry, found.path.as_deref()), (same_major, entry, Some("/recorded/bin:/usr/bin")));
}

#[test]
fn it_says_when_node_or_hundredfold_cannot_be_found() {
    let computer = computer("missing");
    let user = computer.host.home.clone();
    gateway_home(&computer, &user.join(".hundredfold"), 4006, DEVICE);
    let reason = install::find(&computer.host, DEVICE, 4006).unwrap_err();
    assert!(reason.contains("no other install was found"), "{reason}");
    package(&user.join(".npm-global/lib/node_modules/hundredfold"), "1.0.0");
    let reason = install::find(&computer.host, DEVICE, 4006).unwrap_err();
    assert!(reason.contains("Could not find Node.js 22.14 or newer (23.6 on version 23)"), "{reason}");
}

#[test]
fn a_start_that_fails_says_what_it_printed() {
    let computer = computer("fails");
    let port = free_port();
    gateway_home(&computer, &computer.host.home.join(".hundredfold"), port, DEVICE);
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", "printf '\\033[31mError: the config is broken\\033[0m\\n' >&2; exit 1");
    let outcome = start(&computer.host, &origin(port), DEVICE, &quick());
    let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("Error: the config is broken") && !reason.contains('\u{1b}'), "{reason}");
}

#[test]
fn a_start_command_that_hangs_is_given_up_on() {
    let computer = computer("hangs");
    let port = free_port();
    gateway_home(&computer, &computer.host.home.join(".hundredfold"), port, DEVICE);
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", "exec /bin/sleep 30");
    let limits = Limits { command: Duration::from_millis(700), ..quick() };
    let outcome = start(&computer.host, &origin(port), DEVICE, &limits);
    let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("did not finish"), "{reason}");
}

#[test]
fn a_daemon_that_dies_while_starting_is_reported_with_its_errors() {
    let computer = computer("dies");
    let port = free_port();
    let home = computer.host.home.join(".hundredfold");
    gateway_home(&computer, &home, port, DEVICE);
    write(&home.join("logs/gateway.log"), "2026 [ERROR] an old failure\n");
    // A process id above the kernel's limit is never alive.
    nvm_install(
        &computer.host.home,
        "24.1.0",
        "1.0.0",
        "echo 999999999 > \"$HUNDREDFOLD_HOME/gateway.pid\"; echo '2026 [ERROR] no room' >> \"$HUNDREDFOLD_HOME/logs/gateway.log\"",
    );
    let outcome = start(&computer.host, &origin(port), DEVICE, &quick());
    let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("stopped while starting") && reason.contains("no room"), "{reason}");
    assert!(!reason.contains("an old failure"), "{reason}");
}

#[test]
fn a_daemon_that_never_listens_times_out() {
    let computer = computer("silent");
    let port = free_port();
    gateway_home(&computer, &computer.host.home.join(".hundredfold"), port, DEVICE);
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", "exit 0");
    let limits = Limits { ready: Duration::from_millis(700), ..quick() };
    let outcome = start(&computer.host, &origin(port), DEVICE, &limits);
    let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("did not answer on port"), "{reason}");
}

/// A process that looks like `script` of `home`'s gateway to anyone reading the process list.
struct FakeProcess(std::process::Child);

impl Drop for FakeProcess {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn process(computer: &Computer, script: &str, args: &[&str], home: &Path) -> FakeProcess {
    let file = computer.root.join("run").join(script);
    write(&file, "while :; do /bin/sleep 0.2; done\n");
    let child = std::process::Command::new("/bin/sh")
        .arg(file)
        .args(args)
        .env_clear()
        .env("HUNDREDFOLD_HOME", home)
        .spawn()
        .unwrap();
    thread::sleep(Duration::from_millis(100));
    FakeProcess(child)
}

/// A home with a pairing and a working install, on a port nothing listens on.
fn stopped(computer: &Computer) -> (PathBuf, u16) {
    let home = computer.host.home.join(".hundredfold");
    let port = free_port();
    gateway_home(computer, &home, port, DEVICE);
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", SAYS_WHAT_IT_GOT);
    (home, port)
}

#[test]
fn a_gateway_already_starting_is_waited_for_not_restarted() {
    let computer = computer("booting");
    let (home, port) = stopped(&computer);
    let booting = process(&computer, "daemon-entry.js", &[], &home);
    write(&home.join("gateway.pid"), &booting.0.id().to_string());
    let listener = thread::spawn(move || {
        thread::sleep(Duration::from_millis(300));
        TcpListener::bind(("127.0.0.1", port)).ok()
    });
    let limits = Limits { booting: Duration::from_secs(4), ..quick() };
    assert_eq!(start(&computer.host, &origin(port), DEVICE, &limits), Outcome::Running);
    assert!(!home.join("seen-args").exists(), "start was not run");
    drop(listener.join().unwrap());
}

#[test]
fn a_gateway_that_takes_longer_than_the_wait_is_still_never_restarted() {
    let computer = computer("slow-boot");
    let (home, port) = stopped(&computer);
    let booting = process(&computer, "daemon-entry.js", &[], &home);
    write(&home.join("gateway.pid"), &booting.0.id().to_string());
    // Twice: the retry the person presses must not restart it either.
    for _ in 0..2 {
        let outcome = start(&computer.host, &origin(port), DEVICE, &quick());
        let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
        assert!(reason.contains("still starting") && reason.contains(&booting.0.id().to_string()), "{reason}");
    }
    assert!(!home.join("seen-args").exists(), "start was not run");
}

#[test]
fn a_gateway_running_on_another_port_is_reported_not_restarted() {
    for (name, script, args, pid_file) in [
        ("other-port-daemon", "daemon-entry.js", &[][..], true),
        // One run in a terminal writes gateway.json and no gateway.pid.
        ("other-port-terminal", "hundredfold", &["start", "-p", "1"][..], false),
    ] {
        let computer = computer(name);
        let (home, port) = stopped(&computer);
        let running = process(&computer, script, args, &home);
        let other = TcpListener::bind("127.0.0.1:0").unwrap();
        let theirs = other.local_addr().unwrap().port();
        if pid_file {
            write(&home.join("gateway.pid"), &running.0.id().to_string());
        }
        write(&home.join("gateway.json"), &format!(r#"{{"pid":{},"port":{theirs}}}"#, running.0.id()));
        for outcome in [check(&computer.host, &origin(port), DEVICE), start(&computer.host, &origin(port), DEVICE, &quick())] {
            let (Outcome::Unavailable { reason } | Outcome::Failed { reason }) = outcome else { panic!("{outcome:?}") };
            assert!(reason.contains(&format!("running on port {theirs}")), "{name}: {reason}");
        }
        assert!(!home.join("seen-args").exists(), "{name}: start was not run");
    }
}

fn mark_names(home: &Path, pid: u32) {
    write(&home.join("launch.json"), &format!(r#"{{"version":1,"mark":"{MARK}","pid":{pid},"container":false}}"#));
}

#[test]
fn a_gateway_starting_in_a_terminal_is_waited_for() {
    // It has no gateway.pid, and no gateway.json until it is nearly up: only its launch mark names it.
    let computer = computer("terminal-boot");
    let (home, port) = stopped(&computer);
    let booting = process(&computer, "hundredfold", &["start"], &home);
    mark_names(&home, booting.0.id());
    let outcome = start(&computer.host, &origin(port), DEVICE, &quick());
    let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("still starting") && reason.ends_with("\nhundredfold stop"), "{reason}");
    assert!(!home.join("seen-args").exists(), "start was not run");
}

#[test]
fn a_gateway_run_by_the_old_command_name_is_recognised() {
    let names: serde_json::Value =
        serde_json::from_str(include_str!("../../../../hundredfold/src/shared/legacy/names.json")).unwrap();
    let computer = computer("old-command");
    let (home, port) = stopped(&computer);
    let running = process(&computer, names["codename"].as_str().unwrap(), &["start", "-p", "1"], &home);
    let other = TcpListener::bind("127.0.0.1:0").unwrap();
    let theirs = other.local_addr().unwrap().port();
    write(&home.join("gateway.json"), &format!(r#"{{"pid":{},"port":{theirs}}}"#, running.0.id()));
    let outcome = start(&computer.host, &origin(port), DEVICE, &quick());
    let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains(&format!("running on port {theirs}")), "{reason}");
    assert!(!home.join("seen-args").exists(), "start was not run");
}

#[test]
fn a_daemon_that_gave_way_to_another_start_is_not_a_failure() {
    let computer = computer("gave-way");
    let home = computer.host.home.join(".hundredfold");
    let port = free_port();
    gateway_home(&computer, &home, port, DEVICE);
    // The start command finds the other gateway only once it runs, and its own daemon is gone at once.
    let other = process(&computer, "hundredfold", &["start"], &home);
    let body = format!(
        "echo 999999999 > \"$HUNDREDFOLD_HOME/gateway.pid\"; echo '{{\"mark\":\"other\",\"pid\":{}}}' > \"$HUNDREDFOLD_HOME/launch.json\"; /usr/bin/env > \"$HUNDREDFOLD_HOME/seen-env\"",
        other.0.id()
    );
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", &body);
    let marker = home.join("seen-env");
    let listener = thread::spawn(move || {
        while !marker.exists() {
            thread::sleep(Duration::from_millis(50));
        }
        thread::sleep(Duration::from_millis(3500));
        TcpListener::bind(("127.0.0.1", port)).ok()
    });
    assert_eq!(start(&computer.host, &origin(port), DEVICE, &quick()), Outcome::Started);
    drop(listener.join().unwrap());
}

#[test]
fn variables_of_another_instance_do_not_reach_the_daemon_under_the_old_names_either() {
    let names: serde_json::Value =
        serde_json::from_str(include_str!("../../../../hundredfold/src/shared/legacy/names.json")).unwrap();
    let mut computer = computer("old-variables");
    let (home, port) = stopped(&computer);
    let prefixes: Vec<&str> = names["envPrefixes"].as_array().unwrap().iter().map(|prefix| prefix.as_str().unwrap()).collect();
    for prefix in &prefixes {
        for name in [format!("{prefix}_PORT"), format!("_{prefix}_HOME")] {
            computer.host.vars.insert(name, "1".to_owned());
        }
    }
    starts(&computer, &home, port);
    let env = fs::read_to_string(home.join("seen-env")).unwrap();
    assert!(!prefixes.iter().any(|prefix| env.contains(&format!("{prefix}_"))), "{env}");
}

/// Runs a start that is expected to go ahead.
fn starts(computer: &Computer, home: &Path, port: u16) {
    let daemon = daemon_listens_after_start(home, port);
    let limits = Limits { booting: Duration::from_secs(4), ..quick() };
    assert_eq!(start(&computer.host, &origin(port), DEVICE, &limits), Outcome::Started);
    drop(daemon.join().unwrap());
}

#[test]
fn a_reused_process_id_does_not_stand_in_the_way() {
    let computer = computer("reused-pid");
    let (home, port) = stopped(&computer);
    let unrelated = process(&computer, "editor", &[], &home);
    write(&home.join("gateway.pid"), &unrelated.0.id().to_string());
    write(&home.join("gateway.json"), &format!(r#"{{"pid":{},"port":{port}}}"#, unrelated.0.id()));
    starts(&computer, &home, port);
}

#[cfg(target_os = "linux")]
#[test]
fn another_homes_daemon_does_not_stand_in_the_way() {
    let computer = computer("other-home");
    let (home, port) = stopped(&computer);
    let theirs = process(&computer, "daemon-entry.js", &[], &computer.root.join("their-home"));
    write(&home.join("gateway.pid"), &theirs.0.id().to_string());
    starts(&computer, &home, port);
}

#[test]
fn a_gateway_that_dies_while_waited_for_is_started() {
    let computer = computer("died");
    let (home, port) = stopped(&computer);
    let mut dying = process(&computer, "daemon-entry.js", &[], &home);
    write(&home.join("gateway.pid"), &dying.0.id().to_string());
    let killer = thread::spawn(move || {
        thread::sleep(Duration::from_millis(500));
        dying.0.kill().unwrap();
        dying.0.wait().unwrap();
    });
    starts(&computer, &home, port);
    killer.join().unwrap();
}

#[test]
fn the_newest_hundredfold_wins_wherever_it_is_installed() {
    let computer = computer("newest");
    let user = computer.host.home.clone();
    gateway_home(&computer, &user.join(".hundredfold"), 4009, DEVICE);
    let (node, _) = nvm_install(&user, "24.1.0", "0.20.0", "");
    let entry = package(&user.join(".local/share/pnpm/global/5/node_modules/hundredfold"), "0.34.2");
    let found = install::find(&computer.host, DEVICE, 4009).unwrap();
    assert_eq!((found.node, found.entry), (node, entry));
}

#[test]
fn a_homebrew_formula_stays_on_the_node_major_it_last_ran_on() {
    let mut computer = computer("brew");
    let user = computer.host.home.clone();
    let brew = computer.root.join("brew");
    computer.host.system_prefixes = vec![brew.clone()];
    let home = user.join(".hundredfold");
    gateway_home(&computer, &home, 4010, DEVICE);
    let keg_only = brew.join("opt/node@22/bin/node");
    fake_node(&keg_only, "22.23.0", "");
    fake_node(&brew.join("bin/node"), "25.0.0", "");
    let entry = package(&brew.join("opt/hundredfold/libexec/lib/node_modules/hundredfold"), "1.0.0");

    // What `brew upgrade` and its cleanup leave: the recorded Cellar paths are gone.
    let record = fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/local_gateway/fixtures/launch-record.json")).unwrap();
    let mut record: serde_json::Value = serde_json::from_str(&record).unwrap();
    record["home"] = home.to_str().unwrap().into();
    record["node"] = brew.join("Cellar/node@22/22.14.0/bin/node").to_str().unwrap().into();
    record["nodeVersion"] = "22.14.0".into();
    record["entry"] = brew.join("Cellar/hundredfold/0.9.0/libexec/x.js").to_str().unwrap().into();
    record["homeMark"] = MARK.into();
    write(&record_file(&computer), &record.to_string());
    let found = install::find(&computer.host, DEVICE, 4010).unwrap();
    assert_eq!((found.node, found.entry), (keg_only, entry));
}

/// A home that last ran on this computer, whose recorded launch and mark are intact.
fn recorded_here(computer: &Computer, port: u16) -> (PathBuf, PathBuf, PathBuf) {
    let home = computer.host.home.join(".hundredfold");
    unlaunched_home(&home, port, DEVICE);
    let (node, entry) = nvm_install(&computer.host.home, "24.1.0", "1.0.0", SAYS_WHAT_IT_GOT);
    launch_record(computer, &home, &node, &entry);
    (home, node, entry)
}

fn refusal(computer: &Computer, home: &Path, port: u16) -> String {
    let outcome = start(&computer.host, &origin(port), DEVICE, &quick());
    let Outcome::Unavailable { reason } = outcome else { panic!("{outcome:?}") };
    assert!(!home.join("seen-args").exists(), "nothing was run");
    reason
}

#[test]
fn a_home_never_launched_here_is_not_started() {
    // All a home shared with a container ever shows, or one from a gateway older than the records.
    let computer = computer("never-here");
    let port = free_port();
    let home = computer.host.home.join(".hundredfold");
    unlaunched_home(&home, port, DEVICE);
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", SAYS_WHAT_IT_GOT);
    assert!(refusal(&computer, &home, port).contains("from a terminal"));
}

#[test]
fn a_home_a_container_has_launched_since_is_not_started() {
    let computer = computer("container");
    let port = free_port();
    let (home, node, entry) = recorded_here(&computer, port);
    write(&home.join("launch.json"), r#"{"version":1,"mark":"the-container's","container":true}"#);
    assert!(refusal(&computer, &home, port).contains("last ran in a container"));

    // Taking the mark away, or denying the container, does not bring the start back.
    write(&home.join("launch.json"), r#"{"version":1,"mark":"the-container's","container":false}"#);
    assert!(refusal(&computer, &home, port).contains("cannot tell"));
    fs::remove_file(home.join("launch.json")).unwrap();
    assert!(refusal(&computer, &home, port).contains("cannot tell"));

    // Nor does a link: to the record this computer keeps, or to a copy of the home, whose mark still matches.
    let copy = computer.root.join("backup/launch.json");
    write(&copy, &format!(r#"{{"version":1,"mark":"{MARK}","container":false}}"#));
    for target in [record_file(&computer), copy] {
        std::os::unix::fs::symlink(&target, home.join("launch.json")).unwrap();
        assert!(refusal(&computer, &home, port).contains("cannot tell"), "{target:?}");
        fs::remove_file(home.join("launch.json")).unwrap();
    }

    // Run here again, and it is.
    launch_record(&computer, &home, &node, &entry);
    assert_eq!(install::find(&computer.host, DEVICE, port).unwrap().node, node);
}

fn fifo(file: &Path) {
    let _ = fs::remove_file(file);
    assert!(std::process::Command::new("mkfifo").arg(file).status().unwrap().success());
}

#[test]
fn files_planted_in_a_home_neither_hold_the_app_nor_fill_its_memory() {
    let computer = computer("planted-files");
    let port = free_port();
    let (home, ..) = recorded_here(&computer, port);
    let mark = fs::read_to_string(home.join("launch.json")).unwrap();
    let devices = fs::read_to_string(home.join("auth-devices.json")).unwrap();
    let began = Instant::now();

    fifo(&home.join("launch.json"));
    refusal(&computer, &home, port);
    fs::remove_file(home.join("launch.json")).unwrap();
    write(&home.join("launch.json"), &format!("{}{mark}", " ".repeat(5 * 1024 * 1024)));
    refusal(&computer, &home, port);

    // Aliases that double at every level: a home that is refused never has its config parsed.
    let levels: String = (1..40).map(|n| format!("a{n}: &a{n} [*a{}, *a{}]\n", n - 1, n - 1)).collect();
    write(&home.join("config.yaml"), &format!("a0: &a0 x\n{levels}"));
    fs::remove_file(home.join("launch.json")).unwrap();
    refusal(&computer, &home, port);

    fs::remove_file(home.join("auth-devices.json")).unwrap();
    std::os::unix::fs::symlink("/dev/zero", home.join("auth-devices.json")).unwrap();
    refusal(&computer, &home, port);
    fifo(&home.join("auth-devices.json"));
    refusal(&computer, &home, port);
    assert!(began.elapsed() < Duration::from_secs(5), "{:?}", began.elapsed());

    // A config a person keeps elsewhere and links to is still read.
    let elsewhere = computer.root.join("dotfiles/config.yaml");
    write(&elsewhere, &format!("gateway:\n  port: {port}\n"));
    for name in ["config.yaml", "auth-devices.json"] {
        fs::remove_file(home.join(name)).unwrap();
    }
    std::os::unix::fs::symlink(&elsewhere, home.join("config.yaml")).unwrap();
    write(&home.join("auth-devices.json"), &devices);
    write(&home.join("launch.json"), &mark);
    install::find(&computer.host, DEVICE, port).unwrap();
}

#[test]
fn the_start_log_is_not_written_through_a_planted_link() {
    let computer = computer("log-link");
    let (home, port) = stopped(&computer);
    let theirs = computer.root.join("theirs.txt");
    write(&theirs, "keep me");
    fs::create_dir_all(home.join("logs")).unwrap();
    std::os::unix::fs::symlink(&theirs, home.join("logs/app-start.log")).unwrap();
    starts(&computer, &home, port);
    assert_eq!(fs::read_to_string(&theirs).unwrap(), "keep me");
}

#[test]
fn a_refusal_names_the_command_for_that_home() {
    let computer = computer("advice");
    let port = free_port();
    for (home, command) in [
        (computer.host.home.join(".hundredfold"), "\nhundredfold start --daemon".to_owned()),
        (
            computer.root.join("other-home"),
            format!("\nHUNDREDFOLD_HOME={}/other-home hundredfold start --daemon", computer.root.display()),
        ),
        (
            computer.root.join("it's mine"),
            format!("\nHUNDREDFOLD_HOME='{}/it'\\''s mine' hundredfold start --daemon", computer.root.display()),
        ),
    ] {
        gateway_home(&computer, &home, port, DEVICE);
        fs::remove_file(home.join("launch.json")).unwrap();
        let reason = refusal(&computer, &home, port);
        assert!(reason.ends_with(&command), "{reason}");
        fs::remove_dir_all(&home).unwrap();
    }
}

#[test]
fn the_home_cannot_choose_what_is_run() {
    let computer = computer("planted");
    let port = free_port();
    let (home, node, entry) = recorded_here(&computer, port);
    let planted = home.join("planted/node");
    fake_node(&planted, "24.1.0", "echo > \"$HUNDREDFOLD_HOME/seen-args\"");
    let theirs = |mark: &str| {
        serde_json::json!({
            "version": 1, "home": &home, "node": &planted, "nodeVersion": "24.1.0", "entry": home.join("planted/x.js"),
            "path": "/planted", "mark": mark, "homeMark": mark, "container": false, "recordedAt": "2099-01-01T00:00:00.000Z",
        })
        .to_string()
    };
    write(&home.join("planted/x.js"), "");
    write(&home.join("launch.json"), &theirs("planted"));
    refusal(&computer, &home, port);

    // Even one that carries the right mark changes nothing about the start.
    write(&home.join("launch.json"), &theirs(MARK));
    let found = install::find(&computer.host, DEVICE, port).unwrap();
    assert_eq!((found.node, found.entry, found.path.as_deref()), (node, entry, Some(RECORDED_PATH)));
}

#[test]
fn a_node_that_hangs_on_version_is_given_up_on() {
    let computer = computer("hanging-node");
    let user = computer.host.home.clone();
    gateway_home(&computer, &user.join(".hundredfold"), 4012, DEVICE);
    let hanging = user.join(".nvm/versions/node/v26.0.0/bin/node");
    write(&hanging, "#!/bin/sh\nexec /bin/sleep 60\n");
    fs::set_permissions(&hanging, fs::Permissions::from_mode(0o755)).unwrap();
    let (node, _) = nvm_install(&user, "24.1.0", "1.0.0", "");
    let began = Instant::now();
    assert_eq!(install::find(&computer.host, DEVICE, 4012).unwrap().node, node);
    assert!(began.elapsed() < Duration::from_secs(20), "{:?}", began.elapsed());
}

#[test]
fn an_appimage_does_not_pass_its_own_mount_to_the_daemon() {
    let computer = computer("appimage");
    let port = free_port();
    let home = computer.host.home.join(".hundredfold");
    gateway_home(&computer, &home, port, DEVICE);
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", SAYS_WHAT_IT_GOT);
    let mut host = computer.host.clone();
    for (name, value) in [
        ("APPDIR", "/tmp/.mount_hf"),
        ("LD_LIBRARY_PATH", "/tmp/.mount_hf/usr/lib:"),
        ("XDG_DATA_DIRS", "/tmp/.mount_hf/usr/share:/usr/share"),
        ("PATH", "/tmp/.mount_hf/usr/bin:/usr/bin:/bin"),
    ] {
        host.vars.insert(name.to_owned(), value.to_owned());
    }
    let daemon = daemon_listens_after_start(&home, port);
    assert_eq!(start(&host, &origin(port), DEVICE, &quick()), Outcome::Started);
    drop(daemon.join().unwrap());
    let env = fs::read_to_string(home.join("seen-env")).unwrap();
    assert!(!env.contains(".mount_hf"), "{env}");
    assert!(env.contains("XDG_DATA_DIRS=/usr/share"), "{env}");
}

#[test]
fn it_reads_the_record_the_gateway_writes() {
    // The gateway's own tests hold this fixture to what it writes (launch-record.test.ts).
    let computer = computer("fixture");
    let user = computer.host.home.clone();
    let home = computer.root.join("hf");
    unlaunched_home(&home, 4008, DEVICE);
    let node = computer.root.join("bin/node");
    fake_node(&node, "24.1.0", "");
    let entry = package(&computer.root.join("pkg"), "1.0.0");
    let mut record: serde_json::Value = serde_json::from_str(include_str!("fixtures/launch-record.json")).unwrap();
    for (key, value) in [("home", &home), ("node", &node), ("entry", &entry)] {
        record[key] = value.to_str().unwrap().into();
    }
    write(&user.join("registry/launches/fixture.json"), &record.to_string());
    write(&home.join("launch.json"), &format!(r#"{{"version":1,"mark":{},"container":false}}"#, record["homeMark"]));
    let found = install::find(&computer.host, DEVICE, 4008).unwrap();
    assert_eq!((found.node, found.entry), (node, entry));
}
