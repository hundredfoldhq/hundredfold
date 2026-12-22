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

fn gateway_home(home: &Path, port: u16, device: &str) {
    write(&home.join("config.yaml"), &format!("gateway:\n  port: {port}\n  host: 127.0.0.1\n"));
    write(&home.join("auth-devices.json"), &format!(r#"{{"devices":[{{"id":"{device}"}}]}}"#));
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

fn launch_record(user: &Path, home: &Path, node: &Path, entry: &Path, extra: &str) {
    let record = format!(
        r#"{{"version":1,"home":"{}","node":"{}","nodeVersion":"24.1.0","entry":"{}","path":"/recorded/bin:/usr/bin","recordedAt":"2026-01-01T00:00:00.000Z"{extra}}}"#,
        home.display(),
        node.display(),
        entry.display()
    );
    write(&user.join("registry/launches/one.json"), &record);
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
    gateway_home(&home, port, DEVICE);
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
    gateway_home(&home, port, "dev_someone_else");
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
    gateway_home(&home, 4001, DEVICE);
    let outcome = check(&computer.host, &origin(free_port()), DEVICE);
    let Outcome::Unavailable { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("configured for 127.0.0.1 port 4001"), "{reason}");
}

#[test]
fn a_config_that_does_not_parse_is_left_for_start_to_report() {
    let computer = computer("broken-config");
    let home = computer.host.home.join(".hundredfold");
    let port = free_port();
    gateway_home(&home, port, DEVICE);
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
    let user = computer.host.home.clone();
    // A custom home only the launch record knows about.
    let home = computer.root.join("elsewhere/hf");
    let port = free_port();
    gateway_home(&home, port, DEVICE);
    let node = computer.root.join("odd place/node");
    fake_node(&node, "24.1.0", SAYS_WHAT_IT_GOT);
    let entry = package(&computer.root.join("odd place/pkg"), "1.0.0");
    launch_record(&user, &home, &node, &entry, "");
    let mut host = computer.host.clone();
    host.vars.insert("HUNDREDFOLD_PORT".to_owned(), "1".to_owned());
    host.vars.insert("HUNDREDFOLD_HOME".to_owned(), "/another/instance".to_owned());
    assert_eq!(check(&host, &origin(port), DEVICE), Outcome::Stopped);

    let daemon = daemon_listens_after_start(&home, port);
    assert_eq!(start(&host, &origin(port), DEVICE, &quick()), Outcome::Started);
    drop(daemon.join().unwrap());

    let args = fs::read_to_string(home.join("seen-args")).unwrap();
    assert_eq!(args.lines().collect::<Vec<_>>(), [node.to_str().unwrap(), entry.to_str().unwrap(), "start", "--daemon"]);
    let env = fs::read_to_string(home.join("seen-env")).unwrap();
    assert!(env.contains(&format!("HUNDREDFOLD_HOME={}", home.display())), "{env}");
    assert!(!env.contains("HUNDREDFOLD_PORT"), "{env}");
    let path = env.lines().find_map(|line| line.strip_prefix("PATH=")).unwrap();
    let node_dir = node.parent().unwrap().display();
    assert_eq!(path, format!("{node_dir}:/recorded/bin:/usr/bin:/bin"), "the recorded PATH, then the app's");
}

#[test]
fn without_a_record_it_finds_the_install_a_version_manager_holds() {
    let computer = computer("discover");
    let home = computer.host.home.join(".hundredfold");
    gateway_home(&home, 4002, DEVICE);
    nvm_install(&computer.host.home, "22.3.0", "1.0.0", "");
    let (node, entry) = nvm_install(&computer.host.home, "24.1.0", "1.2.0", "");
    nvm_install(&computer.host.home, "25.0.0", "1.1.0", "");
    // Too old to run the gateway, whatever it has installed.
    nvm_install(&computer.host.home, "18.0.0", "9.0.0", "");
    let found = install::find(&computer.host, DEVICE, 4002).unwrap();
    assert_eq!((found.node, found.entry, found.path), (node, entry, None), "the newest Hundredfold, on its own Node");
}

#[test]
fn a_package_kept_apart_from_node_runs_on_the_newest_node_found() {
    let computer = computer("detached");
    let user = computer.host.home.clone();
    gateway_home(&user.join(".hundredfold"), 4003, DEVICE);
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
    gateway_home(&user.join(".hundredfold"), 4004, DEVICE);
    fake_node(&user.join(".volta/tools/image/node/22.9.0/bin/node"), "22.9.0", "");
    fake_node(&user.join(".volta/tools/image/node/24.0.0/bin/node"), "24.0.0", "");
    let entry = package(&user.join(".volta/tools/image/packages/hundredfold/lib/node_modules/hundredfold"), "1.0.0");
    write(&user.join(".volta/tools/user/packages/hundredfold.json"), r#"{"platform":{"node":"22.9.0"}}"#);
    let found = install::find(&computer.host, DEVICE, 4004).unwrap();
    assert_eq!((found.node, found.entry), (user.join(".volta/tools/image/node/22.9.0/bin/node"), entry));
}

#[test]
fn a_recorded_node_that_is_gone_is_replaced_by_one_of_the_same_major() {
    let computer = computer("upgraded");
    let user = computer.host.home.clone();
    let home = user.join(".hundredfold");
    gateway_home(&home, 4005, DEVICE);
    let entry = package(&computer.root.join("pkg"), "1.0.0");
    launch_record(&user, &home, &computer.root.join("removed/bin/node"), &entry, "");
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
    gateway_home(&user.join(".hundredfold"), 4006, DEVICE);
    let reason = install::find(&computer.host, DEVICE, 4006).unwrap_err();
    assert!(reason.contains("Could not find Hundredfold"), "{reason}");
    package(&user.join(".npm-global/lib/node_modules/hundredfold"), "1.0.0");
    let reason = install::find(&computer.host, DEVICE, 4006).unwrap_err();
    assert!(reason.contains("Could not find Node.js 22 or newer"), "{reason}");
}

#[test]
fn a_gateway_that_ran_in_a_container_is_not_started_on_the_host() {
    let computer = computer("container");
    let user = computer.host.home.clone();
    let home = user.join(".hundredfold");
    gateway_home(&home, 4007, DEVICE);
    launch_record(&user, &home, Path::new("/usr/local/bin/node"), Path::new("/app/hundredfold.js"), r#","container":true"#);
    let reason = install::find(&computer.host, DEVICE, 4007).unwrap_err();
    assert!(reason.contains("container"), "{reason}");
}

#[test]
fn a_start_that_fails_says_what_it_printed() {
    let computer = computer("fails");
    let port = free_port();
    gateway_home(&computer.host.home.join(".hundredfold"), port, DEVICE);
    nvm_install(&computer.host.home, "24.1.0", "1.0.0", "printf '\\033[31mError: the config is broken\\033[0m\\n' >&2; exit 1");
    let outcome = start(&computer.host, &origin(port), DEVICE, &quick());
    let Outcome::Failed { reason } = outcome else { panic!("{outcome:?}") };
    assert!(reason.contains("Error: the config is broken") && !reason.contains('\u{1b}'), "{reason}");
}

#[test]
fn a_start_command_that_hangs_is_given_up_on() {
    let computer = computer("hangs");
    let port = free_port();
    gateway_home(&computer.host.home.join(".hundredfold"), port, DEVICE);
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
    gateway_home(&home, port, DEVICE);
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
    gateway_home(&computer.host.home.join(".hundredfold"), port, DEVICE);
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
    gateway_home(&home, port, DEVICE);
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
    gateway_home(&user.join(".hundredfold"), 4009, DEVICE);
    let (node, _) = nvm_install(&user, "24.1.0", "0.20.0", "");
    let entry = package(&user.join(".local/share/pnpm/global/5/node_modules/hundredfold"), "0.34.2");
    let found = install::find(&computer.host, DEVICE, 4009).unwrap();
    assert_eq!((found.node, found.entry), (node, entry));
}

#[test]
fn a_homebrew_formula_runs_on_the_node_it_depends_on() {
    let mut computer = computer("brew");
    let user = computer.host.home.clone();
    let brew = computer.root.join("brew");
    computer.host.system_prefixes = vec![brew.clone()];
    let home = user.join(".hundredfold");
    gateway_home(&home, 4010, DEVICE);
    let keg_only = brew.join("opt/node@22/bin/node");
    fake_node(&keg_only, "22.9.0", "");
    fake_node(&brew.join("bin/node"), "25.0.0", "");
    let entry = package(&brew.join("opt/hundredfold/libexec/lib/node_modules/hundredfold"), "1.0.0");
    let found = install::find(&computer.host, DEVICE, 4010).unwrap();
    assert_eq!((found.node, found.entry), (keg_only.clone(), entry.clone()));

    // What `brew upgrade` and its cleanup leave: the recorded Cellar paths are gone.
    let record = fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/local_gateway/fixtures/launch-record.json")).unwrap();
    let mut record: serde_json::Value = serde_json::from_str(&record).unwrap();
    record["home"] = home.to_str().unwrap().into();
    record["node"] = brew.join("Cellar/node@22/22.1.0/bin/node").to_str().unwrap().into();
    record["nodeVersion"] = "22.1.0".into();
    record["entry"] = brew.join("Cellar/hundredfold/0.9.0/libexec/x.js").to_str().unwrap().into();
    write(&user.join("registry/launches/one.json"), &record.to_string());
    let found = install::find(&computer.host, DEVICE, 4010).unwrap();
    assert_eq!((found.node, found.entry), (keg_only, entry));
}

#[test]
fn a_container_says_so_in_the_home_it_shares_with_the_host() {
    let computer = computer("container-home");
    let user = computer.host.home.clone();
    let home = user.join(".hundredfold");
    gateway_home(&home, 4011, DEVICE);
    let (node, entry) = nvm_install(&user, "24.1.0", "1.0.0", "");
    // An earlier run on the host, then the container, which can only write in the home.
    launch_record(&user, &home, &node, &entry, "");
    write(
        &home.join("launch.json"),
        r#"{"version":1,"home":"/home/node/.hundredfold","node":"/usr/local/bin/node","nodeVersion":"24.1.0","entry":"/app/x.js","path":"/usr/bin","container":true,"recordedAt":"2026-02-01T00:00:00.000Z"}"#,
    );
    let reason = install::find(&computer.host, DEVICE, 4011).unwrap_err();
    assert!(reason.contains("container"), "{reason}");
    // Run on the host again since, and the home starts here once more.
    let later = fs::read_to_string(user.join("registry/launches/one.json")).unwrap().replace("2026-01-01", "2026-03-01");
    write(&user.join("registry/launches/one.json"), &later);
    assert_eq!(install::find(&computer.host, DEVICE, 4011).unwrap().node, node);
}

#[test]
fn a_node_that_hangs_on_version_is_given_up_on() {
    let computer = computer("hanging-node");
    let user = computer.host.home.clone();
    gateway_home(&user.join(".hundredfold"), 4012, DEVICE);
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
    gateway_home(&home, port, DEVICE);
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
    gateway_home(&home, 4008, DEVICE);
    let node = computer.root.join("bin/node");
    fake_node(&node, "24.1.0", "");
    let entry = package(&computer.root.join("pkg"), "1.0.0");
    let mut record: serde_json::Value = serde_json::from_str(include_str!("fixtures/launch-record.json")).unwrap();
    for (key, value) in [("home", &home), ("node", &node), ("entry", &entry)] {
        record[key] = value.to_str().unwrap().into();
    }
    write(&user.join("registry/launches/fixture.json"), &record.to_string());
    let found = install::find(&computer.host, DEVICE, 4008).unwrap();
    assert_eq!((found.node, found.entry), (node, entry));
}
