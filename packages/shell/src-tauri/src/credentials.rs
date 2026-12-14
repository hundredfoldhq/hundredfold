use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Condvar, Mutex},
};

use crate::{commands::NativeError, origin::CanonicalOrigin};

#[derive(Clone, Deserialize, Serialize)]
pub struct GatewayCredential {
    pub cookie_header: String,
    pub device_id: String,
}

pub trait CredentialStore: Send + Sync {
    /// Whether this store can hold a credential at all right now. An OS store whose
    /// backend is missing (no Secret Service on a Linux box with no keyring daemon)
    /// answers false, and the platform falls back to the in-memory store instead of
    /// failing every pairing. The default is yes.
    fn available(&self) -> bool {
        true
    }
    fn get(&self, origin: &CanonicalOrigin) -> Result<Option<GatewayCredential>, NativeError>;
    fn put(
        &self,
        origin: &CanonicalOrigin,
        credential: &GatewayCredential,
    ) -> Result<(), NativeError>;
    fn delete(&self, origin: &CanonicalOrigin) -> Result<bool, NativeError>;
}

pub type SharedCredentialStore = Arc<dyn CredentialStore>;

/// Runs a store call on a blocking thread, so a store that talks to the OS (a D-Bus round
/// trip on Linux) never holds one of the async runtime's workers.
pub async fn blocking<T, F>(work: F) -> Result<T, NativeError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, NativeError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| NativeError::credential_store())?
}

pub async fn get_off_runtime(
    store: &SharedCredentialStore,
    origin: &CanonicalOrigin,
) -> Result<Option<GatewayCredential>, NativeError> {
    let (store, origin) = (store.clone(), origin.clone());
    blocking(move || store.get(&origin)).await
}

pub async fn put_off_runtime(
    store: &SharedCredentialStore,
    origin: &CanonicalOrigin,
    credential: &GatewayCredential,
) -> Result<(), NativeError> {
    let (store, origin, credential) = (store.clone(), origin.clone(), credential.clone());
    blocking(move || store.put(&origin, &credential)).await
}

/// A store that remembers what it has read or written, for an OS store whose every call is
/// a round trip to another process (the Linux Secret Service opens a new D-Bus connection
/// and key exchange per call). Reads are answered from memory after the first; a write or a
/// removal goes to the OS first and is remembered only once it has succeeded, so what is
/// remembered never claims more than the OS holds. A call that fails is never remembered.
///
/// A read that misses goes to the OS without holding the lock, so a write may land while it
/// is out. Every write moves the entry's generation on, before and after its OS call, and a
/// read is remembered only if the generation it started under is still current: a read that
/// overlapped a write is returned to its caller but never replaces what the write left.
/// Writes are serialised, so the order they are remembered in is the order the OS saw.
///
/// The shell is the only writer of its entries, so nothing else changes them under it. The
/// memory holds the same credentials the process already reads per request, for its life.
pub struct CachedStore {
    inner: SharedCredentialStore,
    seen: Mutex<Seen>,
    writes: Mutex<()>,
}

#[derive(Default)]
struct Seen {
    values: HashMap<String, Option<GatewayCredential>>,
    generations: HashMap<String, u64>,
}

impl Seen {
    fn generation(&self, key: &str) -> u64 {
        self.generations.get(key).copied().unwrap_or(0)
    }

    /// Forgets the entry and invalidates any read that is out.
    fn invalidate(&mut self, key: &str) {
        self.values.remove(key);
        *self.generations.entry(key.to_owned()).or_insert(0) += 1;
    }
}

impl CachedStore {
    pub fn new(inner: SharedCredentialStore) -> Self {
        Self {
            inner,
            seen: Mutex::new(Seen::default()),
            writes: Mutex::new(()),
        }
    }

    fn seen(&self) -> Result<std::sync::MutexGuard<'_, Seen>, NativeError> {
        self.seen
            .lock()
            .map_err(|_| NativeError::credential_store())
    }

    /// Runs one write against the OS. Whatever it returns, the entry is invalidated before
    /// and after, so no read that overlapped it is remembered; on success the written value
    /// is remembered.
    fn write<T>(
        &self,
        origin: &CanonicalOrigin,
        call: impl FnOnce() -> Result<T, NativeError>,
        remembered: Option<GatewayCredential>,
    ) -> Result<T, NativeError> {
        let _serial = self
            .writes
            .lock()
            .map_err(|_| NativeError::credential_store())?;
        let key = account(origin);
        self.seen()?.invalidate(&key);
        let result = call();
        let mut seen = self.seen()?;
        seen.invalidate(&key);
        if result.is_ok() {
            seen.values.insert(key, remembered);
        }
        result
    }
}

impl CredentialStore for CachedStore {
    fn available(&self) -> bool {
        self.inner.available()
    }

    fn get(&self, origin: &CanonicalOrigin) -> Result<Option<GatewayCredential>, NativeError> {
        let key = account(origin);
        let started = {
            let seen = self.seen()?;
            if let Some(held) = seen.values.get(&key) {
                return Ok(held.clone());
            }
            seen.generation(&key)
        };
        let read = self.inner.get(origin)?;
        let mut seen = self.seen()?;
        if seen.generation(&key) == started {
            seen.values.insert(key, read.clone());
        }
        Ok(read)
    }

    fn put(
        &self,
        origin: &CanonicalOrigin,
        credential: &GatewayCredential,
    ) -> Result<(), NativeError> {
        self.write(
            origin,
            || self.inner.put(origin, credential),
            Some(credential.clone()),
        )
    }

    fn delete(&self, origin: &CanonicalOrigin) -> Result<bool, NativeError> {
        self.write(origin, || self.inner.delete(origin), None)
    }
}

fn account(origin: &CanonicalOrigin) -> String {
    format!("{:x}", Sha256::digest(origin.as_str().as_bytes()))
}

/// The OS-backed store: Keychain on Apple platforms, Windows Credential Manager, and
/// the freedesktop Secret Service on Linux. All three keep one entry per gateway under
/// the same service name, named by the hash of the exact origin and port.
#[cfg(any(target_vendor = "apple", target_os = "windows", target_os = "linux"))]
mod os {
    use super::*;

    const SERVICE: &str = "run.hundredfold.shell.gateway";

    pub struct OsCredentialStore;

    fn entry_named(account: &str) -> Result<keyring::Entry, NativeError> {
        keyring::Entry::new(SERVICE, account).map_err(|_| NativeError::credential_store())
    }

    fn entry(origin: &CanonicalOrigin) -> Result<keyring::Entry, NativeError> {
        entry_named(&account(origin))
    }

    /// The longest the Linux probe waits for the Secret Service before deciding there is none.
    #[cfg(target_os = "linux")]
    const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

    /// An account no origin can hash to (a SHA-256 digest has no hyphen), so the probe
    /// never reads or shadows a real gateway's entry.
    #[cfg(target_os = "linux")]
    const PROBE_ACCOUNT: &str = "availability-probe";

    impl CredentialStore for OsCredentialStore {
        /// Linux only: a box with no D-Bus session, or no keyring daemon on it, has no
        /// Secret Service, and every `put` would fail. Asking for an entry that does not
        /// exist tells a reachable service (no entry) from a missing one (an error)
        /// without writing anything. The call runs off-thread under a deadline because a
        /// half-started daemon can leave a D-Bus call waiting.
        #[cfg(target_os = "linux")]
        fn available(&self) -> bool {
            let (sender, receiver) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let reachable = matches!(
                    entry_named(PROBE_ACCOUNT).map(|entry| entry.get_password()),
                    Ok(Ok(_)) | Ok(Err(keyring::Error::NoEntry))
                );
                let _ = sender.send(reachable);
            });
            receiver.recv_timeout(PROBE_TIMEOUT).unwrap_or(false)
        }

        fn get(&self, origin: &CanonicalOrigin) -> Result<Option<GatewayCredential>, NativeError> {
            match entry(origin)?.get_password() {
                Ok(secret) => serde_json::from_str(&secret)
                    .map(Some)
                    .map_err(|_| NativeError::credential_store()),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(_) => Err(NativeError::credential_store()),
            }
        }

        fn put(
            &self,
            origin: &CanonicalOrigin,
            credential: &GatewayCredential,
        ) -> Result<(), NativeError> {
            let secret =
                serde_json::to_string(credential).map_err(|_| NativeError::credential_store())?;
            entry(origin)?
                .set_password(&secret)
                .map_err(|_| NativeError::credential_store())
        }

        fn delete(&self, origin: &CanonicalOrigin) -> Result<bool, NativeError> {
            match entry(origin)?.delete_credential() {
                Ok(()) => Ok(true),
                Err(keyring::Error::NoEntry) => Ok(false),
                Err(_) => Err(NativeError::credential_store()),
            }
        }
    }
}

#[cfg(any(target_vendor = "apple", target_os = "windows", target_os = "linux"))]
pub use os::OsCredentialStore;

/// Credentials held in memory for the life of the process.
///
/// Used where there is no OS-backed store: Android (the keyring build has no backend
/// for it, so its default is a mock whose entries do not persist), and Linux with no
/// Secret Service. A pairing would be unusable the moment it was made otherwise. This
/// store is **not** secure storage and is not persisted: the user pairs again after
/// the app process ends.
#[derive(Default)]
pub struct SessionCredentialStore(Mutex<HashMap<String, GatewayCredential>>);

impl CredentialStore for SessionCredentialStore {
    fn get(&self, origin: &CanonicalOrigin) -> Result<Option<GatewayCredential>, NativeError> {
        Ok(self
            .0
            .lock()
            .map_err(|_| NativeError::credential_store())?
            .get(&account(origin))
            .cloned())
    }

    fn put(
        &self,
        origin: &CanonicalOrigin,
        credential: &GatewayCredential,
    ) -> Result<(), NativeError> {
        self.0
            .lock()
            .map_err(|_| NativeError::credential_store())?
            .insert(account(origin), credential.clone());
        Ok(())
    }

    fn delete(&self, origin: &CanonicalOrigin) -> Result<bool, NativeError> {
        Ok(self
            .0
            .lock()
            .map_err(|_| NativeError::credential_store())?
            .remove(&account(origin))
            .is_some())
    }
}

/// The store the shell runs on, and whether it survives the app being closed.
pub struct PlatformStore {
    pub store: SharedCredentialStore,
    /// False only for the in-memory store: the person pairs again after a restart.
    pub persistent: bool,
}

/// The OS store when this target has one, `None` where it has none (Android).
pub fn os_store() -> Option<SharedCredentialStore> {
    #[cfg(any(target_vendor = "apple", target_os = "windows", target_os = "linux"))]
    {
        Some(Arc::new(OsCredentialStore))
    }
    #[cfg(not(any(target_vendor = "apple", target_os = "windows", target_os = "linux")))]
    {
        None
    }
}

/// The OS store when it exists and answers; otherwise the in-memory one. A credential is
/// never written anywhere but one of the two.
pub fn select_store(os: Option<SharedCredentialStore>) -> PlatformStore {
    match os {
        Some(store) if store.available() => PlatformStore {
            store: Arc::new(CachedStore::new(store)),
            persistent: true,
        },
        _ => PlatformStore {
            store: Arc::new(SessionCredentialStore::default()),
            persistent: false,
        },
    }
}

/// The credential store for this platform, chosen off the calling thread: Keychain on
/// Apple platforms, Credential Manager on Windows, Secret Service on Linux, the
/// process-lifetime store elsewhere or when Linux has no Secret Service. Asking the Linux Secret Service
/// whether it exists can take its full deadline when a daemon is half started, and the
/// shell must not hold window creation (or the UI thread) for that. `start` returns at
/// once; the choice is made on a background thread, and only a call that needs the
/// store (a pairing, a request, `persistent`) waits for it, and only until the choice
/// is made, which the probe's own deadline bounds.
pub struct DeferredStore {
    chosen: Arc<(Mutex<Option<PlatformStore>>, Condvar)>,
}

impl DeferredStore {
    pub fn start(os: Option<SharedCredentialStore>) -> Self {
        let chosen = Arc::new((Mutex::new(None), Condvar::new()));
        let slot = chosen.clone();
        std::thread::spawn(move || {
            // A panic in the probe must not leave callers waiting for ever: it counts as
            // "no OS store", the same answer a missing Secret Service gives.
            let platform =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| select_store(os)))
                    .unwrap_or_else(|_| select_store(None));
            let (lock, ready) = &*slot;
            if let Ok(mut guard) = lock.lock() {
                *guard = Some(platform);
                ready.notify_all();
            }
        });
        Self { chosen }
    }

    /// The store the platform chose, and whether it survives the app being closed.
    /// Blocks until the choice is made.
    fn resolved(&self) -> Result<(SharedCredentialStore, bool), NativeError> {
        let (lock, ready) = &*self.chosen;
        let mut guard = lock.lock().map_err(|_| NativeError::credential_store())?;
        loop {
            if let Some(platform) = guard.as_ref() {
                return Ok((platform.store.clone(), platform.persistent));
            }
            guard = ready
                .wait(guard)
                .map_err(|_| NativeError::credential_store())?;
        }
    }

    /// Whether pairings outlive the app. Blocks until the platform has chosen.
    pub fn persistent(&self) -> bool {
        self.resolved()
            .map(|(_, persistent)| persistent)
            .unwrap_or(false)
    }
}

impl CredentialStore for DeferredStore {
    fn get(&self, origin: &CanonicalOrigin) -> Result<Option<GatewayCredential>, NativeError> {
        self.resolved()?.0.get(origin)
    }

    fn put(
        &self,
        origin: &CanonicalOrigin,
        credential: &GatewayCredential,
    ) -> Result<(), NativeError> {
        self.resolved()?.0.put(origin, credential)
    }

    fn delete(&self, origin: &CanonicalOrigin) -> Result<bool, NativeError> {
        self.resolved()?.0.delete(origin)
    }
}

#[cfg(test)]
pub mod test_store {
    pub type MemoryCredentialStore = super::SessionCredentialStore;
}

#[cfg(test)]
mod tests {
    use super::{
        account, os_store, select_store, test_store::MemoryCredentialStore, CredentialStore,
        DeferredStore, GatewayCredential, SessionCredentialStore, SharedCredentialStore,
    };
    use crate::origin::CanonicalOrigin;
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    };

    /// An OS store stand-in: it answers `available` as told and counts every write, so a
    /// test can see that a fallback never reached it.
    struct StubOsStore {
        available: bool,
        /// How long `available` takes to answer, as a half-started daemon would.
        delay: std::time::Duration,
        panics: bool,
        writes: AtomicUsize,
        reads: AtomicUsize,
        /// While set, writes and removals fail as an OS store that refused them would.
        refusing: AtomicBool,
        inner: SessionCredentialStore,
    }

    impl StubOsStore {
        fn new(available: bool) -> Arc<Self> {
            Self::slow(available, std::time::Duration::ZERO)
        }

        fn slow(available: bool, delay: std::time::Duration) -> Arc<Self> {
            Arc::new(Self {
                available,
                delay,
                panics: false,
                writes: AtomicUsize::new(0),
                reads: AtomicUsize::new(0),
                refusing: AtomicBool::new(false),
                inner: SessionCredentialStore::default(),
            })
        }
    }

    impl CredentialStore for StubOsStore {
        fn available(&self) -> bool {
            if self.panics {
                panic!("the probe crashed");
            }
            std::thread::sleep(self.delay);
            self.available
        }
        fn get(
            &self,
            origin: &CanonicalOrigin,
        ) -> Result<Option<GatewayCredential>, crate::commands::NativeError> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            self.inner.get(origin)
        }
        fn put(
            &self,
            origin: &CanonicalOrigin,
            credential: &GatewayCredential,
        ) -> Result<(), crate::commands::NativeError> {
            self.writes.fetch_add(1, Ordering::SeqCst);
            if self.refusing.load(Ordering::SeqCst) {
                return Err(crate::commands::NativeError::credential_store());
            }
            self.inner.put(origin, credential)
        }
        fn delete(&self, origin: &CanonicalOrigin) -> Result<bool, crate::commands::NativeError> {
            if self.refusing.load(Ordering::SeqCst) {
                return Err(crate::commands::NativeError::credential_store());
            }
            self.inner.delete(origin)
        }
    }

    fn sample() -> (CanonicalOrigin, GatewayCredential) {
        (
            CanonicalOrigin::parse("http://127.0.0.1:7779").unwrap(),
            GatewayCredential {
                cookie_header: "auth=sample".into(),
                device_id: "device".into(),
            },
        )
    }

    #[test]
    fn an_available_os_store_is_the_platform_store_and_persists() {
        let os = StubOsStore::new(true);
        let selected = select_store(Some(os.clone() as SharedCredentialStore));
        assert!(selected.persistent);
        let (origin, credential) = sample();
        selected.store.put(&origin, &credential).unwrap();
        assert_eq!(os.writes.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn an_os_store_with_no_backend_falls_back_to_memory_and_never_writes_to_it() {
        let os = StubOsStore::new(false);
        let selected = select_store(Some(os.clone() as SharedCredentialStore));
        assert!(!selected.persistent);
        let (origin, credential) = sample();
        selected.store.put(&origin, &credential).unwrap();
        assert_eq!(
            selected.store.get(&origin).unwrap().unwrap().cookie_header,
            "auth=sample"
        );
        assert_eq!(os.writes.load(Ordering::SeqCst), 0);
    }

    fn second_sample() -> (CanonicalOrigin, GatewayCredential) {
        (
            CanonicalOrigin::parse("http://127.0.0.1:7780").unwrap(),
            GatewayCredential {
                cookie_header: "auth=second".into(),
                device_id: "device-two".into(),
            },
        )
    }

    /// One entry per gateway: pairing a second gateway must not replace the first, and
    /// removing one must delete only its own entry.
    fn assert_one_entry_per_gateway(store: &dyn CredentialStore) {
        let (first, first_credential) = sample();
        let (second, second_credential) = second_sample();
        store.put(&first, &first_credential).unwrap();
        store.put(&second, &second_credential).unwrap();
        assert_eq!(
            store.get(&first).unwrap().unwrap().cookie_header,
            "auth=sample"
        );
        assert_eq!(
            store.get(&second).unwrap().unwrap().cookie_header,
            "auth=second"
        );
        assert!(store.delete(&first).unwrap());
        assert!(store.get(&first).unwrap().is_none());
        assert_eq!(
            store.get(&second).unwrap().unwrap().cookie_header,
            "auth=second"
        );
        assert!(!store.delete(&first).unwrap());
        assert!(store.delete(&second).unwrap());
        assert!(store.get(&second).unwrap().is_none());
    }

    #[test]
    fn a_second_gateway_never_overwrites_the_first_and_removal_deletes_only_its_entry() {
        assert_one_entry_per_gateway(&SessionCredentialStore::default());
        // The same through the store the app holds, whichever store it chose.
        let deferred = DeferredStore::start(Some(StubOsStore::new(true) as SharedCredentialStore));
        assert_one_entry_per_gateway(&deferred);
        let deferred = DeferredStore::start(None);
        assert_one_entry_per_gateway(&deferred);
    }

    #[test]
    fn reads_after_the_first_are_answered_from_memory() {
        let os = StubOsStore::new(true);
        let selected = select_store(Some(os.clone() as SharedCredentialStore));
        let (origin, credential) = sample();
        let (other, _) = second_sample();
        os.inner.put(&origin, &credential).unwrap();
        for _ in 0..5 {
            assert!(selected.store.get(&origin).unwrap().is_some());
            // An origin with no entry is remembered as having none, too.
            assert!(selected.store.get(&other).unwrap().is_none());
        }
        assert_eq!(os.reads.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn what_is_remembered_never_claims_more_than_the_os_accepted() {
        let os = StubOsStore::new(true);
        let selected = select_store(Some(os.clone() as SharedCredentialStore));
        let (origin, credential) = sample();
        selected.store.put(&origin, &credential).unwrap();
        // A write is remembered once the OS took it: no read goes back to the OS.
        assert!(selected.store.get(&origin).unwrap().is_some());
        assert_eq!(os.reads.load(Ordering::SeqCst), 0);
        // A removal the OS refused leaves the entry readable, from the OS rather than from memory.
        os.refusing.store(true, Ordering::SeqCst);
        assert!(selected.store.delete(&origin).is_err());
        os.refusing.store(false, Ordering::SeqCst);
        assert!(selected.store.get(&origin).unwrap().is_some());
        assert_eq!(os.reads.load(Ordering::SeqCst), 1);
        // A removal it took is remembered as gone.
        assert!(selected.store.delete(&origin).unwrap());
        assert!(selected.store.get(&origin).unwrap().is_none());
        assert_eq!(os.reads.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_write_the_os_refused_is_not_remembered() {
        let os = StubOsStore::new(true);
        let selected = select_store(Some(os.clone() as SharedCredentialStore));
        let (origin, credential) = sample();
        os.refusing.store(true, Ordering::SeqCst);
        assert!(selected.store.put(&origin, &credential).is_err());
        os.refusing.store(false, Ordering::SeqCst);
        assert!(selected.store.get(&origin).unwrap().is_none());
    }

    /// An OS store whose reads stop after reading, until the test lets them go: a read that
    /// is out while a write lands, without timing guesses.
    struct HeldReadStore {
        inner: SessionCredentialStore,
        read_done: std::sync::Mutex<std::sync::mpsc::Sender<()>>,
        release: std::sync::Mutex<std::sync::mpsc::Receiver<()>>,
        holding: AtomicBool,
    }

    impl CredentialStore for HeldReadStore {
        fn get(
            &self,
            origin: &CanonicalOrigin,
        ) -> Result<Option<GatewayCredential>, crate::commands::NativeError> {
            let read = self.inner.get(origin);
            if self.holding.swap(false, Ordering::SeqCst) {
                self.read_done.lock().unwrap().send(()).unwrap();
                self.release.lock().unwrap().recv().unwrap();
            }
            read
        }
        fn put(
            &self,
            origin: &CanonicalOrigin,
            credential: &GatewayCredential,
        ) -> Result<(), crate::commands::NativeError> {
            self.inner.put(origin, credential)
        }
        fn delete(&self, origin: &CanonicalOrigin) -> Result<bool, crate::commands::NativeError> {
            self.inner.delete(origin)
        }
    }

    /// Starts a read through the cache that has read the OS's old value and is held there,
    /// runs `write` while it is out, then lets the read finish.
    fn write_while_a_read_is_out(
        write: impl FnOnce(&SharedCredentialStore, &CanonicalOrigin),
    ) -> (SharedCredentialStore, CanonicalOrigin) {
        let (read_done_tx, read_done) = std::sync::mpsc::channel();
        let (release, release_rx) = std::sync::mpsc::channel();
        let os = Arc::new(HeldReadStore {
            inner: SessionCredentialStore::default(),
            read_done: std::sync::Mutex::new(read_done_tx),
            release: std::sync::Mutex::new(release_rx),
            holding: AtomicBool::new(true),
        });
        let (origin, credential) = sample();
        os.inner.put(&origin, &credential).unwrap();
        let cached: SharedCredentialStore =
            Arc::new(super::CachedStore::new(os as SharedCredentialStore));
        let reader = {
            let (cached, origin) = (cached.clone(), origin.clone());
            std::thread::spawn(move || cached.get(&origin).unwrap())
        };
        read_done.recv().unwrap();
        write(&cached, &origin);
        release.send(()).unwrap();
        // The overlapping read still answers its own caller with what it read.
        assert_eq!(reader.join().unwrap().unwrap().cookie_header, "auth=sample");
        (cached, origin)
    }

    #[test]
    fn pairing_again_after_a_removal_reads_the_new_credential() {
        let os = StubOsStore::new(true);
        let selected = select_store(Some(os.clone() as SharedCredentialStore));
        let (origin, credential) = sample();
        selected.store.put(&origin, &credential).unwrap();
        assert!(selected.store.get(&origin).unwrap().is_some());
        assert!(selected.store.delete(&origin).unwrap());
        assert!(selected.store.get(&origin).unwrap().is_none());
        let fresh = GatewayCredential {
            cookie_header: "auth=fresh".into(),
            device_id: "device".into(),
        };
        selected.store.put(&origin, &fresh).unwrap();
        assert_eq!(
            selected.store.get(&origin).unwrap().unwrap().cookie_header,
            "auth=fresh"
        );
        assert_eq!(
            os.inner.get(&origin).unwrap().unwrap().cookie_header,
            "auth=fresh"
        );
    }

    #[test]
    fn a_read_that_overlapped_a_removal_does_not_bring_the_credential_back() {
        let (cached, origin) = write_while_a_read_is_out(|cached, origin| {
            assert!(cached.delete(origin).unwrap());
        });
        assert!(cached.get(&origin).unwrap().is_none());
    }

    #[test]
    fn a_read_that_overlapped_a_re_pairing_does_not_bring_the_old_cookie_back() {
        let (cached, origin) = write_while_a_read_is_out(|cached, origin| {
            let fresh = GatewayCredential {
                cookie_header: "auth=fresh".into(),
                device_id: "device".into(),
            };
            cached.put(origin, &fresh).unwrap();
        });
        assert_eq!(
            cached.get(&origin).unwrap().unwrap().cookie_header,
            "auth=fresh"
        );
    }

    #[test]
    fn choosing_the_store_never_holds_up_the_caller() {
        // The probe answers after 600 ms; starting must return well before that.
        let os = StubOsStore::slow(false, std::time::Duration::from_millis(600));
        let started = std::time::Instant::now();
        let deferred = DeferredStore::start(Some(os.clone() as SharedCredentialStore));
        assert!(
            started.elapsed() < std::time::Duration::from_millis(150),
            "start waited for the probe: {:?}",
            started.elapsed()
        );
        // A caller that needs the store waits for the choice and gets the fallback.
        assert!(!deferred.persistent());
        let (origin, credential) = sample();
        deferred.put(&origin, &credential).unwrap();
        assert_eq!(deferred.get(&origin).unwrap().unwrap().device_id, "device");
        assert_eq!(os.writes.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_deferred_store_that_finds_the_os_store_persists() {
        let os = StubOsStore::slow(true, std::time::Duration::from_millis(50));
        let deferred = DeferredStore::start(Some(os.clone() as SharedCredentialStore));
        assert!(deferred.persistent());
        let (origin, credential) = sample();
        deferred.put(&origin, &credential).unwrap();
        assert_eq!(os.writes.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_crashing_probe_falls_back_to_memory_instead_of_leaving_callers_waiting() {
        let os = Arc::new(StubOsStore {
            available: true,
            delay: std::time::Duration::ZERO,
            panics: true,
            writes: AtomicUsize::new(0),
            reads: AtomicUsize::new(0),
            refusing: AtomicBool::new(false),
            inner: SessionCredentialStore::default(),
        });
        let deferred = DeferredStore::start(Some(os.clone() as SharedCredentialStore));
        assert!(!deferred.persistent());
        let (origin, credential) = sample();
        deferred.put(&origin, &credential).unwrap();
        assert_eq!(os.writes.load(Ordering::SeqCst), 0);
    }

    /// The token must never reach a log, an error or a status. `GatewayCredential` has no
    /// `Debug` (nothing can format it), errors carry fixed text, and this module's
    /// production code names no logging macro.
    #[test]
    fn the_credential_is_never_logged_or_put_in_an_error() {
        let source = include_str!("credentials.rs");
        let production = source.split("#[cfg(test)]").next().unwrap();
        for sink in [
            "println!",
            "eprintln!",
            "print!",
            "dbg!",
            "log::",
            "tracing::",
            "format!(\"{:?}",
            "#[derive(Clone, Debug",
            "#[derive(Debug",
        ] {
            assert!(
                !production.contains(sink),
                "credentials.rs must not use {sink}: a token could reach a log"
            );
        }
        assert!(production.contains("pub struct GatewayCredential"));
        let error = crate::commands::NativeError::credential_store();
        assert!(!format!("{error:?}").contains("auth="));
        assert!(!serde_json::to_string(&error).unwrap().contains("auth="));
    }

    #[test]
    fn a_target_with_no_os_store_uses_memory() {
        let selected = select_store(None);
        assert!(!selected.persistent);
        let (origin, credential) = sample();
        selected.store.put(&origin, &credential).unwrap();
        assert!(selected.store.delete(&origin).unwrap());
    }

    /// Which targets have an OS-backed store is a security decision, so it is pinned per
    /// target: Apple, Windows and Linux have one; Android stays in memory.
    #[test]
    fn the_os_store_exists_on_apple_windows_and_linux_and_not_on_android() {
        let expected = cfg!(any(
            target_vendor = "apple",
            target_os = "windows",
            target_os = "linux"
        ));
        assert_eq!(os_store().is_some(), expected);
        #[cfg(target_os = "android")]
        assert!(os_store().is_none());
        #[cfg(target_os = "linux")]
        assert!(os_store().is_some());
        #[cfg(target_os = "windows")]
        assert!(os_store().is_some());
    }

    /// Run with a Secret Service in the session (`--ignored`): the real store round-trips
    /// and is chosen as the persistent store.
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "needs a running Secret Service in a D-Bus session"]
    fn the_secret_service_is_selected_and_round_trips_when_one_runs() {
        let selected = select_store(os_store());
        assert!(selected.persistent, "no Secret Service answered");
        let origin = CanonicalOrigin::parse("http://127.0.0.1:59999").unwrap();
        let credential = GatewayCredential {
            cookie_header: "auth=keyring-test".into(),
            device_id: "keyring-device".into(),
        };
        selected.store.put(&origin, &credential).unwrap();
        let read = selected.store.get(&origin).unwrap().unwrap();
        assert_eq!(read.cookie_header, "auth=keyring-test");
        assert!(selected.store.delete(&origin).unwrap());
        assert!(selected.store.get(&origin).unwrap().is_none());
    }

    /// Run with a Secret Service (`--ignored`): in the real OS store a second gateway
    /// gets its own entry, and removing a gateway deletes its entry from the service
    /// (read back through a separate handle, not through the store under test).
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "needs a running Secret Service in a D-Bus session"]
    fn the_secret_service_keeps_one_entry_per_gateway_and_removal_deletes_it() {
        let selected = select_store(os_store());
        assert!(selected.persistent, "no Secret Service answered");
        let (first, first_credential) = sample();
        let (second, second_credential) = second_sample();
        selected.store.put(&first, &first_credential).unwrap();
        selected.store.put(&second, &second_credential).unwrap();
        let direct = |origin: &CanonicalOrigin| {
            keyring::Entry::new("run.hundredfold.shell.gateway", &account(origin))
                .unwrap()
                .get_password()
        };
        assert!(direct(&first).unwrap().contains("auth=sample"));
        assert!(direct(&second).unwrap().contains("auth=second"));
        assert!(selected.store.delete(&first).unwrap());
        assert!(matches!(direct(&first), Err(keyring::Error::NoEntry)));
        assert!(direct(&second).unwrap().contains("auth=second"));
        assert!(selected.store.delete(&second).unwrap());
        assert!(matches!(direct(&second), Err(keyring::Error::NoEntry)));
    }

    /// Run with no D-Bus session (`--ignored`): the platform falls back to memory.
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "needs an environment with no Secret Service"]
    fn without_a_secret_service_linux_falls_back_to_memory() {
        let selected = select_store(os_store());
        assert!(!selected.persistent, "a Secret Service answered");
        let (origin, credential) = sample();
        selected.store.put(&origin, &credential).unwrap();
        assert!(selected.store.get(&origin).unwrap().is_some());
    }

    #[test]
    fn the_keyring_account_is_derived_from_the_exact_origin_and_port() {
        let a = CanonicalOrigin::parse("http://127.0.0.1:7779").unwrap();
        let b = CanonicalOrigin::parse("http://127.0.0.1:7780").unwrap();
        let https = CanonicalOrigin::parse("https://gateway.example:7779").unwrap();
        assert_ne!(account(&a), account(&b));
        assert_ne!(account(&a), account(&https));
        assert_eq!(
            account(&a),
            account(&CanonicalOrigin::parse("http://127.0.0.1:7779").unwrap())
        );
    }

    /// The in-memory store backs pairing on platforms with no OS credential store, so
    /// it must never write a credential anywhere. It holds nothing but a
    /// `Mutex<HashMap>`, and the production code of this module (everything before
    /// the test module) names no filesystem API.
    #[test]
    fn the_session_store_never_touches_the_filesystem() {
        let source = include_str!("credentials.rs");
        let production = source.split("#[cfg(test)]").next().unwrap();
        for api in [
            "std::fs",
            "fs::",
            "File::",
            "OpenOptions",
            "create_dir",
            "std::io::Write",
            "tempfile",
            "dirs::",
            "std::env::temp_dir",
        ] {
            assert!(
                !production.contains(api),
                "credentials.rs must not use {api}: the in-memory store is never written to disk"
            );
        }
        // And it still round-trips, so the check above is guarding something real.
        let store = SessionCredentialStore::default();
        let origin = CanonicalOrigin::parse("http://127.0.0.1:7779").unwrap();
        let credential = GatewayCredential {
            cookie_header: "auth=never-on-disk".into(),
            device_id: "device".into(),
        };
        store.put(&origin, &credential).unwrap();
        assert_eq!(
            store.get(&origin).unwrap().unwrap().cookie_header,
            "auth=never-on-disk"
        );
    }

    #[test]
    fn credentials_are_isolated_by_exact_origin_and_port() {
        let store = MemoryCredentialStore::default();
        let a = CanonicalOrigin::parse("http://127.0.0.1:7779").unwrap();
        let b = CanonicalOrigin::parse("http://127.0.0.1:7780").unwrap();
        store
            .put(
                &a,
                &GatewayCredential {
                    cookie_header: "auth=secret-a".into(),
                    device_id: "device-a".into(),
                },
            )
            .unwrap();
        assert!(store.get(&b).unwrap().is_none());
        assert_eq!(store.get(&a).unwrap().unwrap().device_id, "device-a");
        assert!(!store.delete(&b).unwrap());
        assert!(store.delete(&a).unwrap());
        assert!(store.get(&a).unwrap().is_none());
    }
}
