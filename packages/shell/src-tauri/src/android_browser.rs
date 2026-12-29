//! Android: hands an address outside the app, through the Kotlin `BrowserHandOff`. A plain VIEW intent for a host this
//! app handles comes straight back to it, so Kotlin sends that one to a browser.

use std::sync::{Arc, Mutex, PoisonError};

use jni::{
    objects::{GlobalRef, JObject, JValue},
    JNIEnv, JavaVM,
};

#[derive(Clone)]
struct HandOff {
    vm: Arc<JavaVM>,
    object: GlobalRef,
}

/// The one the newest activity registered.
static HAND_OFF: Mutex<Option<HandOff>> = Mutex::new(None);

fn hand_off() -> Option<HandOff> {
    HAND_OFF
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

#[no_mangle]
pub extern "system" fn Java_run_hundredfold_shell_BrowserHandOff_register(
    env: JNIEnv,
    hand_off: JObject,
) {
    let (Ok(vm), Ok(object)) = (env.get_java_vm(), env.new_global_ref(&hand_off)) else {
        eprintln!("the browser hand-off could not be registered");
        return;
    };
    *HAND_OFF.lock().unwrap_or_else(PoisonError::into_inner) = Some(HandOff {
        vm: Arc::new(vm),
        object,
    });
}

/// Opens `url` outside this app; an error when nothing took it.
pub fn open(url: &str) -> Result<(), ()> {
    let hand_off = hand_off().ok_or(())?;
    let mut env = hand_off.vm.attach_current_thread_permanently().map_err(|_| ())?;
    let opened = env
        .new_string(url)
        .map(|url| env.auto_local(url))
        .and_then(|url| {
            env.call_method(
                hand_off.object.as_obj(),
                "open",
                "(Ljava/lang/String;)Z",
                &[JValue::Object(&url)],
            )
        })
        .and_then(|value| value.z());
    // Left undescribed: an exception message can quote the address.
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
    match opened {
        Ok(true) => Ok(()),
        _ => Err(()),
    }
}
