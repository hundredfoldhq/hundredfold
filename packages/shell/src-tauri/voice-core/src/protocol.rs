//! Frames of `/ws/voice/:sessionId`, as the native client speaks them.
//!
//! Mirrors `packages/gateway-events/src/voice-protocol.ts`; that file is the
//! source of truth and the constants below must match it.

use crate::cues::{CueSettings, Turn};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u32 = 1;
pub const INPUT_SAMPLE_RATE: u32 = 16_000;
pub const OUTPUT_SAMPLE_RATE: u32 = 24_000;
/// One 20 ms up-frame: PCM16LE mono at 16 kHz.
pub const UP_FRAME_BYTES: usize = 640;
/// Largest binary frame a client may send.
pub const MAX_UP_FRAME_BYTES: usize = 4096;
pub const DOWN_AUDIO_KIND: u8 = 1;
pub const DOWN_HEADER_BYTES: usize = 8;
/// Largest PCM payload of one down-frame.
pub const MAX_DOWN_PCM_BYTES: usize = 16 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Mode {
    #[serde(rename = "hands-free")]
    HandsFree,
    #[serde(rename = "push-to-talk")]
    PushToTalk,
}

impl Mode {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "hands-free" => Some(Self::HandsFree),
            "push-to-talk" => Some(Self::PushToTalk),
            _ => None,
        }
    }
}

/// Client → gateway frames.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientFrame {
    Hello {
        protocol: u32,
        mode: Mode,
        client: &'static str,
    },
    PttDown,
    PttUp,
    BargeIn {
        #[serde(rename = "segmentId")]
        segment_id: Option<u32>,
        #[serde(rename = "playedMs")]
        played_ms: u64,
    },
    Played {
        #[serde(rename = "segmentId")]
        segment_id: u32,
    },
    Resume {
        #[serde(rename = "suspendedMs")]
        suspended_ms: u64,
    },
    /// Queued audio is not coming out of the output, or is again: the gateway logs why a reply was not heard.
    PlaybackIssue {
        kind: &'static str,
        #[serde(rename = "segmentId")]
        segment_id: Option<u32>,
        #[serde(rename = "stalledMs")]
        stalled_ms: u64,
        #[serde(rename = "pendingMs")]
        pending_ms: u64,
        detail: String,
    },
    /// Is this connection alive? Only to a gateway whose `ready` had `ping: true`; it answers with a `pong`.
    Ping {
        id: u32,
    },
    /// A tap on the confirmation's Yes, No or Cancel: the gateway handles it exactly as the spoken word, and ignores
    /// one that is not for the decision it is waiting on.
    DecisionReply {
        #[serde(rename = "decisionId")]
        decision_id: String,
        reply: &'static str,
    },
    Bye,
}

/// The `reply` values of a `decision_reply` frame, as the web page names them.
pub fn decision_reply_word(reply: &str) -> Option<&'static str> {
    match reply {
        "yes" => Some("yes"),
        "no" => Some("no"),
        "cancel" => Some("cancel"),
        _ => None,
    }
}

/// A decision id as the gateway makes them (`dec_` and letters or digits): short, and nothing a frame could be
/// built out of. Anything else is not sent.
pub fn valid_decision_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// The `kind` values of a `playback_issue` frame, as the platform audio code names them.
pub fn playback_issue_kind(kind: &str) -> Option<&'static str> {
    match kind {
        "stalled" => Some("stalled"),
        "restarted" => Some("restarted"),
        "failed" => Some("failed"),
        "recovered" => Some("recovered"),
        _ => None,
    }
}

/// The platform's `key=value` detail, cut to a short plain line: it is logged by the gateway, so nothing
/// outside letters, digits and `_=,.:-` and spaces survives, and it never carries reply or transcript text.
pub fn clean_issue_detail(detail: &str) -> String {
    detail
        .chars()
        .filter(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '_' | '=' | ',' | '.' | ':' | '-' | ' ')
        })
        .take(160)
        .collect()
}

impl ClientFrame {
    pub fn to_json(&self) -> String {
        // Serializing these plain structs cannot fail.
        serde_json::to_string(self).unwrap_or_default()
    }
}

/// The parts of a gateway frame the native client acts on. Every frame is also
/// forwarded to the web UI untouched, so unknown fields and types are fine.
#[derive(Clone, Debug, PartialEq)]
pub enum GatewayFrame {
    Ready(Ready),
    /// `new_reply` is a stop the gateway sends right before it speaks something new: what follows is meant to be heard.
    StopPlayback {
        new_reply: bool,
    },
    SegmentStart {
        segment_id: u32,
    },
    SegmentEnd {
        segment_id: u32,
    },
    /// `turn`: what the assistant is doing.
    Turn(Turn),
    /// `vad`: the gateway hears the user speaking, or no longer does.
    Vad {
        speaking: bool,
    },
    /// `transcript`: `live` for a partial that is still showing, false once final.
    Transcript {
        live: bool,
    },
    /// `background`: a task was moved to the background.
    Background,
    Detached {
        reason: String,
    },
    Other,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Ready {
    pub protocol: u32,
    pub input_ok: bool,
    pub output_ok: bool,
    pub onset: Onset,
    /// `ready.cues`; the defaults when the gateway sent none.
    pub cues: CueSettings,
    /// `ready.keepaliveMs`: how often the gateway sends a `keepalive` while the socket is attached, so a
    /// connection that has gone quiet for several of these can be told from a quiet conversation. `None`
    /// from a gateway that does not send one (or a value out of range): then silence proves nothing.
    pub keepalive_ms: Option<u64>,
    /// `ready.ping`: the gateway answers a `ping` frame with a `pong`. False from a gateway that predates it:
    /// never send it one.
    pub ping: bool,
}

/// Parameters of the client's playback-stopping onset detector (`ready.onset`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Onset {
    pub threshold: f32,
    pub min_speech_ms: u32,
}

impl Default for Onset {
    fn default() -> Self {
        Self {
            threshold: 0.05,
            min_speech_ms: 200,
        }
    }
}

fn segment_id_of(value: &serde_json::Value) -> Option<u32> {
    u32::try_from(value.get("segmentId")?.as_u64()?).ok()
}

impl GatewayFrame {
    /// Returns `None` when the text is not a JSON object with a `type`.
    pub fn parse(text: &str) -> Option<Self> {
        let value: serde_json::Value = serde_json::from_str(text).ok()?;
        let kind = value.get("type")?.as_str()?;
        Some(match kind {
            "ready" => {
                let format_ok = |key: &str, rate: u32| {
                    value.get(key).is_some_and(|f| {
                        f.get("encoding").and_then(|e| e.as_str()) == Some("pcm16")
                            && f.get("sampleRate").and_then(|r| r.as_u64()) == Some(rate as u64)
                    })
                };
                let defaults = Onset::default();
                let onset = value.get("onset");
                let threshold = onset
                    .and_then(|o| o.get("threshold"))
                    .and_then(|t| t.as_f64())
                    .map(|t| t as f32)
                    .filter(|t| t.is_finite() && *t > 0.0 && *t <= 1.0)
                    .unwrap_or(defaults.threshold);
                let min_speech_ms = onset
                    .and_then(|o| o.get("minSpeechMs"))
                    .and_then(|t| t.as_u64())
                    .and_then(|t| u32::try_from(t).ok())
                    .filter(|t| (20..=5_000).contains(t))
                    .unwrap_or(defaults.min_speech_ms);
                let cue_defaults = CueSettings::default();
                let cues = value.get("cues");
                let cues = CueSettings {
                    enabled: cues
                        .and_then(|c| c.get("enabled"))
                        .and_then(|e| e.as_bool())
                        .unwrap_or(cue_defaults.enabled),
                    volume: cues
                        .and_then(|c| c.get("volume"))
                        .and_then(|v| v.as_f64())
                        .map(|v| v as f32)
                        .filter(|v| v.is_finite())
                        .map_or(cue_defaults.volume, |v| v.clamp(0.0, 1.0)),
                };
                Self::Ready(Ready {
                    protocol: value
                        .get("protocol")
                        .and_then(|p| p.as_u64())
                        .and_then(|p| u32::try_from(p).ok())
                        .unwrap_or(0),
                    input_ok: format_ok("input", INPUT_SAMPLE_RATE),
                    output_ok: format_ok("output", OUTPUT_SAMPLE_RATE),
                    onset: Onset {
                        threshold,
                        min_speech_ms,
                    },
                    cues,
                    keepalive_ms: value
                        .get("keepaliveMs")
                        .and_then(|k| k.as_u64())
                        .filter(|k| (1_000..=120_000).contains(k)),
                    ping: value.get("ping").and_then(|p| p.as_bool()) == Some(true),
                })
            }
            "stop_playback" => Self::StopPlayback {
                new_reply: value.get("reason").and_then(|r| r.as_str()) == Some("new_reply"),
            },
            "segment_start" => segment_id_of(&value)
                .map(|segment_id| Self::SegmentStart { segment_id })
                .unwrap_or(Self::Other),
            "segment_end" => segment_id_of(&value)
                .map(|segment_id| Self::SegmentEnd { segment_id })
                .unwrap_or(Self::Other),
            "turn" => value
                .get("state")
                .and_then(|s| s.as_str())
                .and_then(Turn::parse)
                .map(Self::Turn)
                .unwrap_or(Self::Other),
            "vad" => Self::Vad {
                speaking: value
                    .get("speaking")
                    .and_then(|s| s.as_bool())
                    .unwrap_or(false),
            },
            "transcript" => Self::Transcript {
                live: value.get("final").and_then(|f| f.as_bool()) == Some(false)
                    && value
                        .get("text")
                        .and_then(|t| t.as_str())
                        .is_some_and(|t| !t.is_empty()),
            },
            "background" => Self::Background,
            "detached" => Self::Detached {
                reason: value
                    .get("reason")
                    .and_then(|r| r.as_str())
                    .unwrap_or("detached")
                    .to_owned(),
            },
            _ => Self::Other,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_keepalive_frame_is_an_unknown_type_the_client_ignores() {
        assert_eq!(
            GatewayFrame::parse(r#"{"type":"keepalive"}"#),
            Some(GatewayFrame::Other)
        );
    }

    #[test]
    fn a_decision_frame_is_an_unknown_type_the_client_ignores() {
        let text = r#"{"type":"decision","decisionId":"dec_000000000001","phase":"confirm","question":"Which?","choice":{"option":2,"label":"Two","text":null}}"#;
        assert_eq!(GatewayFrame::parse(text), Some(GatewayFrame::Other));
    }

    #[test]
    fn ready_with_a_keepalive_interval_parses_as_before() {
        let text = r#"{"type":"ready","protocol":1,"input":{"encoding":"pcm16","sampleRate":16000},"output":{"encoding":"pcm16","sampleRate":24000},"keepaliveMs":10000}"#;
        let Some(GatewayFrame::Ready(ready)) = GatewayFrame::parse(text) else {
            panic!("ready did not parse");
        };
        assert_eq!(ready.protocol, 1);
        assert!(ready.input_ok && ready.output_ok);
        assert_eq!(ready.onset, Onset::default());
        assert_eq!(ready.keepalive_ms, Some(10_000));
    }

    #[test]
    fn ready_says_whether_the_gateway_answers_pings() {
        let ready = |extra: &str| {
            let text = format!(
                r#"{{"type":"ready","protocol":1,"input":{{"encoding":"pcm16","sampleRate":16000}},"output":{{"encoding":"pcm16","sampleRate":24000}}{extra}}}"#
            );
            let Some(GatewayFrame::Ready(ready)) = GatewayFrame::parse(&text) else {
                panic!("ready did not parse: {text}");
            };
            ready
        };
        assert!(ready(r#","ping":true"#).ping);
        assert!(!ready("").ping);
        assert!(!ready(r#","ping":false"#).ping);
        assert!(!ready(r#","ping":"true""#).ping);
    }

    #[test]
    fn a_ping_frame_carries_its_id_and_a_pong_is_an_unknown_type() {
        assert_eq!(
            ClientFrame::Ping { id: 3 }.to_json(),
            r#"{"type":"ping","id":3}"#
        );
        assert_eq!(
            GatewayFrame::parse(r#"{"type":"pong","id":3}"#),
            Some(GatewayFrame::Other)
        );
    }

    #[test]
    fn a_ready_without_a_usable_keepalive_interval_has_none() {
        for extra in [
            "",
            r#","keepaliveMs":0"#,
            r#","keepaliveMs":"10000""#,
            r#","keepaliveMs":3600000"#,
        ] {
            let text = format!(
                r#"{{"type":"ready","protocol":1,"input":{{"encoding":"pcm16","sampleRate":16000}},"output":{{"encoding":"pcm16","sampleRate":24000}}{extra}}}"#
            );
            let Some(GatewayFrame::Ready(ready)) = GatewayFrame::parse(&text) else {
                panic!("ready did not parse: {text}");
            };
            assert_eq!(ready.keepalive_ms, None, "{text}");
        }
    }
}
