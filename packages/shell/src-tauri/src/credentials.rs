use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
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
fn os_store() -> Option<SharedCredentialStore> {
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
            store,
            persistent: true,
        },
        _ => PlatformStore {
            store: Arc::new(SessionCredentialStore::default()),
            persistent: false,
        },
    }
}

/// The credential store for this platform: Keychain on Apple platforms, Credential
/// Manager on Windows, Secret Service on Linux, the process-lifetime store elsewhere or
/// when Linux has no Secret Service.
pub fn platform_store() -> PlatformStore {
    select_store(os_store())
}

#[cfg(test)]
pub mod test_store {
    pub type MemoryCredentialStore = super::SessionCredentialStore;
}

#[cfg(test)]
mod tests {
    use super::{
        account, os_store, select_store, test_store::MemoryCredentialStore, CredentialStore,
        GatewayCredential, SessionCredentialStore, SharedCredentialStore,
    };
    use crate::origin::CanonicalOrigin;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    /// An OS store stand-in: it answers `available` as told and counts every write, so a
    /// test can see that a fallback never reached it.
    struct StubOsStore {
        available: bool,
        writes: AtomicUsize,
        inner: SessionCredentialStore,
    }

    impl StubOsStore {
        fn new(available: bool) -> Arc<Self> {
            Arc::new(Self {
                available,
                writes: AtomicUsize::new(0),
                inner: SessionCredentialStore::default(),
            })
        }
    }

    impl CredentialStore for StubOsStore {
        fn available(&self) -> bool {
            self.available
        }
        fn get(
            &self,
            origin: &CanonicalOrigin,
        ) -> Result<Option<GatewayCredential>, crate::commands::NativeError> {
            self.inner.get(origin)
        }
        fn put(
            &self,
            origin: &CanonicalOrigin,
            credential: &GatewayCredential,
        ) -> Result<(), crate::commands::NativeError> {
            self.writes.fetch_add(1, Ordering::SeqCst);
            self.inner.put(origin, credential)
        }
        fn delete(&self, origin: &CanonicalOrigin) -> Result<bool, crate::commands::NativeError> {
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
        let selected = super::platform_store();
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

    /// Run with no D-Bus session (`--ignored`): the platform falls back to memory.
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "needs an environment with no Secret Service"]
    fn without_a_secret_service_linux_falls_back_to_memory() {
        let selected = super::platform_store();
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
