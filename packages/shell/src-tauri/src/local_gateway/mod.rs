//! Starting the gateway this app is paired with, when it is on this computer and not running.
//!
//! Only a loopback `http` gateway is ever considered, and only an install on this computer that holds this
//! app's own paired device: a loopback address can be a tunnel to another machine, and that must start nothing.
//! The page names the origin and its device id; every path and argument comes from this computer's files.

mod files;
mod install;
mod run;

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};
use url::Url;

use crate::{
    commands::{confine, NativeError},
    origin::{CanonicalOrigin, GatewayTarget},
};

pub(crate) use install::Host;
use run::Limits;

/// One start at a time: a page reloaded mid-start waits for it, then finds the gateway running.
static STARTING: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Outcome {
    /// Not a gateway on this computer: nothing is looked at and nothing changes.
    Remote,
    /// Something already answers on the gateway's port, so nothing is started.
    Running,
    /// Not running, and there is an install that can be started.
    Stopped,
    Started,
    /// Not running, and there is nothing here that could be started.
    Unavailable { reason: String },
    Failed { reason: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalGatewayInput {
    pub target: GatewayTarget,
    pub device_id: String,
}

/// The host and port of a gateway on this computer. A [`CanonicalOrigin`] is plain `http` only on loopback.
fn local_address(origin: &CanonicalOrigin) -> Option<(String, u16)> {
    let url = Url::parse(origin.as_str()).ok()?;
    if url.scheme() != "http" {
        return None;
    }
    let host = url.host_str()?.trim_start_matches('[').trim_end_matches(']').to_owned();
    Some((host, url.port_or_known_default()?))
}

fn check(host: &Host, origin: &CanonicalOrigin, device_id: &str) -> Outcome {
    let Some((address, port)) = local_address(origin) else {
        return Outcome::Remote;
    };
    if run::listening(&address, port) {
        return Outcome::Running;
    }
    let install = match install::find(host, device_id, port) {
        Ok(install) => install,
        Err(reason) => return Outcome::Unavailable { reason },
    };
    match run::live_gateway(&install.home).and_then(|live| run::serving_elsewhere(host, &install.home, &live, &address, port)) {
        Some(reason) => Outcome::Unavailable { reason },
        None => Outcome::Stopped,
    }
}

fn start(host: &Host, origin: &CanonicalOrigin, device_id: &str, limits: &Limits) -> Outcome {
    let Some((address, port)) = local_address(origin) else {
        return Outcome::Remote;
    };
    let _starting = STARTING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if run::listening(&address, port) {
        return Outcome::Running;
    }
    let install = match install::find(host, device_id, port) {
        Ok(install) => install,
        Err(reason) => return Outcome::Unavailable { reason },
    };
    match run::start(host, &install, &address, port, limits) {
        Ok(run::Ran::Started) => Outcome::Started,
        Ok(run::Ran::AlreadyStarting) => Outcome::Running,
        Err(reason) => Outcome::Failed { reason },
    }
}

async fn on_this_computer(
    window: WebviewWindow,
    input: LocalGatewayInput,
    work: impl FnOnce(&Host, &CanonicalOrigin, &str) -> Outcome + Send + 'static,
) -> Result<Outcome, NativeError> {
    confine(&window)?;
    let origin = CanonicalOrigin::parse(&input.target.origin)?;
    let home = window.app_handle().path().home_dir().map_err(|_| NativeError::invalid_request())?;
    tauri::async_runtime::spawn_blocking(move || work(&Host::current(home), &origin, &input.device_id))
        .await
        .map_err(|_| NativeError::invalid_request())
}

#[tauri::command]
pub async fn local_gateway_check(window: WebviewWindow, input: LocalGatewayInput) -> Result<Outcome, NativeError> {
    on_this_computer(window, input, check).await
}

#[tauri::command]
pub async fn local_gateway_start(window: WebviewWindow, input: LocalGatewayInput) -> Result<Outcome, NativeError> {
    on_this_computer(window, input, |host, origin, device_id| {
        start(host, origin, device_id, &Limits::default())
    })
    .await
}

#[cfg(all(test, unix))]
mod tests;
