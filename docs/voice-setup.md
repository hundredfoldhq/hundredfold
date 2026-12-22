# Set up voice mode

[Voice mode](voice.md) needs something to turn speech into text and text into speech. You can run both free on the gateway's
machine, or use a speech server of your own. OpenAI can do the listening, but not the speaking. You can mix them.

## Install the free local speech

You need:

- **Linux or macOS.** It does not run on Windows, and the [Docker image](docker.md) doesn't include what it needs. There,
  use [your own speech server](#use-your-own-speech-server), with OpenAI for the listening if you like.
- **Python 3.10 or newer** with `venv` and `pip`. On Debian and Ubuntu: `sudo apt install python3 python3-venv python3-pip`.
  On a Mac: `brew install python`.
- **Free disk space:** about 1.2 GB, or 6 GB to run on a graphics card.
- **For a graphics card:** an NVIDIA one with a driver for CUDA 12. `nvidia-smi` should list it.
- **An internet connection** during the install. Afterwards the speech runs on the machine itself.

Then:

1. Add this to `config.yaml`:

   ```yaml
   voice:
     enabled: true
   ```

   **Without a graphics card, choose the streaming model as well:**

   ```yaml
   voice:
     enabled: true
     stt: { model: parakeet-unified-en-0.6b-streaming }
   ```

   We tested local speech without a graphics card on one machine, with an older AMD processor. The default model got every test
   recording wrong there. The streaming model understood them. On that busy machine it took longer than the recordings lasted, so
   replies may be slow.

2. Restart the gateway with `hundredfold restart`.
3. Open a chat and press the crossed-out voice button beside the send button. This starts the install, and the button shows its
   progress. It takes a few minutes.
4. When the button is no longer crossed out, press it and talk.

If something is missing, pressing the button tells you what.

A graphics card is used if there is one. Without it, replies are slower to start, by several seconds on a busy machine. To choose,
set `voice.local.device` to `cpu` or `gpu`, then press the voice button to install again.

## Choose a local speech model

Set `voice.stt.model`:

| Model | Choose it for |
|---|---|
| `parakeet-tdt-0.6b-v2` | The default. Use it with a graphics card |
| `parakeet-unified-en-0.6b` | A newer model, a little slower on long messages |
| `parakeet-unified-en-0.6b-streaming` | The quickest replies on a graphics card, because it works while you speak. It may get slightly more words wrong. Use it without a graphics card too |

After a change, press the voice button once to download the new model. Models you already have stay installed.

## Use OpenAI for listening

Put your key in the environment the gateway starts in, then name the variable in `config.yaml`. A key written straight into the
file is refused.

```yaml
voice:
  enabled: true
  stt: { provider: openai, apiKey: "${VOICE_OPENAI_API_KEY}" }
```

The replies are then spoken by the free local voice, which you still [install](#install-the-free-local-speech), or by
[your own server](#use-your-own-speech-server). OpenAI bills you for what you use.

The free local voice speaks English only. To talk in another language, use your own server for the speaking. If `language` isn't
English while either side is `local`, voice mode stays off.

### If you used OpenAI for speaking

OpenAI shuts down its speaking models on 6 January 2027, so Hundredfold no longer uses them. With an older setup, voice mode still
listens, but the replies only appear as text. **Settings > Voice** says so. To hear replies again, change these under `voice.tts`:

1. Set `provider` to `local`, or to `openai-compatible` with the `baseUrl` of a server that isn't OpenAI's.
2. Remove the OpenAI `model`, `voice` and `apiKey`. For `local`, remove `baseUrl` too.

Leave `voice.stt` as it is. OpenAI is also retiring some listening models in early 2027. If you named one of those in `stt.model`,
**Settings > Voice** gives its date. It gives none if you reach OpenAI through `openai-compatible`, where the default model,
`whisper-1`, stops on 26 February 2027.

## Use your own speech server

Any server that offers OpenAI's `/v1/audio/transcriptions` and `/v1/audio/speech` works, such as Speaches:

```yaml
voice:
  enabled: true
  stt: { provider: openai-compatible, baseUrl: "http://localhost:8000", model: Systran/faster-whisper-small }
  tts: { provider: openai-compatible, baseUrl: "http://localhost:8880", model: kokoro, voice: af_heart }
```

Leave `/v1` off the address. `apiKey` is optional. The server must be able to return PCM or WAV sound, not only MP3.

If you use OpenAI or your own server in a noisy room, install the local speech as well. The gateway then uses it to tell speech from
noise.

## Change how it sounds

**Settings > Voice** has:

- **Speaking speed:** from 0.8 to 1.5 times the normal pace. The config key takes anything from 0.5 to 2.
- **Voice style:** your own directions, such as "Replies much shorter, more personal, a bit funny." It appears once voice mode is
  on.
- **Sound cues** and **Cue volume:** the soft notes while the agent works.

To change the voice, set `voice.tts.voice`. The local voices start with `af_` or `am_` for an American woman or man, and `bf_` or
`bm_` for a British one. Try `af_heart` (the default), `af_bella`, `am_michael` or `bf_emma`.

## Fix common problems

| Problem | What to change |
|---|---|
| It sends your words while you are still thinking | Raise `vad.silenceMs` |
| It waits too long after you finish | Lower `vad.silenceMs` |
| Knocks and typing count as speech | Raise `vad.threshold` to `0.6`, or `vad.minSpeechMs` to `300` |
| Words appear that nobody said, such as "Thank you" | Add them to `filter.phantomPhrases` |
| A short real answer is ignored | Lower `filter.phantomMaxMs` |
| It stops itself, because the microphone hears the speaker | Wear headphones, or raise `bargeIn.onsetThreshold` |
| It hears you but writes nothing, or the wrong word, on a machine without a graphics card | The default model fails on some processors. Set `stt.model` to `parakeet-unified-en-0.6b-streaming` |
| "The GPU ran out of memory" | Lower `limits.maxUtteranceSeconds`, or use the streaming model |

These apply to the next voice conversation you start.

## Settings

All keys go under `voice` in `config.yaml`. Restart the gateway after you change `enabled`. If a value is wrong, voice stays off
and the voice button tells you which key to fix.

| Key | What it does | Default |
|---|---|---|
| `enabled` | Turns voice mode on | `false` |
| `mode` | `hands-free` or `push-to-talk` | `hands-free` |
| `language` | Language code, for OpenAI or your own server. Local speech is English only | `en` |
| `stt.provider` | What listens: `local`, `openai` or `openai-compatible` | `local` |
| `tts.provider` | What speaks: `local` or `openai-compatible` | `local` |
| `stt.model` | The listening model | `parakeet-tdt-0.6b-v2`, `gpt-live-transcribe` or `whisper-1`, by provider |
| `tts.model` | The speaking model | `kokoro-v1.0` or `tts-1`, by provider |
| `stt.baseUrl`, `tts.baseUrl` | The address of an `openai-compatible` server | none |
| `stt.apiKey`, `tts.apiKey` | A `${VARIABLE}` that holds the key | none |
| `tts.voice` | The voice | `af_heart` or `alloy`, by provider |
| `tts.speed` | Speaking speed, 0.5 to 2 | `1.0` |
| `vad.threshold` | How sure it must be that a sound is speech, 0 to 1 | `0.5` |
| `vad.minSpeechMs` | Shortest sound that counts as speech | `250` |
| `vad.silenceMs` | Silence that ends your turn | `1000` |
| `vad.unfinishedHoldMs` | Extra wait when you trail off on a word such as "and" | `800` |
| `vad.afterInterruptSilenceMs` | Silence that ends your turn after you interrupt | `silenceMs` + 1000 |
| `vad.prerollMs` | Sound kept from before you started to speak | `300` |
| `filter.minConfidence` | Drops words the provider is less sure of than this. Only for `openai-compatible` | `0.3` |
| `filter.noSpeechThreshold` | Drops sound the provider thinks is not speech. Only for `openai-compatible` | `0.8` |
| `filter.phantomMaxMs`, `filter.phantomPhrases` | Drops a phrase on this list when the sound was shorter than this | `500`, a short list |
| `bargeIn.enabled` | Lets you interrupt by speaking | `true` |
| `bargeIn.minSpeechMs`, `bargeIn.onsetThreshold` | How long and how loud you must speak to interrupt | `250`, `0.02` |
| `autoBackground.enabled`, `autoBackground.afterSeconds` | Moves a long command to the background when you speak, where the engine can | `true`, `5` |
| `cues.enabled`, `cues.volume` | The sound cues. Lost connection sounds always play | `true`, `0.3` |
| `stylePrompt` | Your directions for how replies sound, up to 2,000 characters | none |
| `prompt`, `promptFile` | Replaces the built-in instructions for spoken replies | built in |
| `holdingLine` | What it says when your message has to wait | "Still working on the last thing. I'll come to that as soon as it's done." |
| `limits.maxUtteranceSeconds` | Longest single message, 5 to 120 | `60` |
| `limits.maxConcurrentAttachments` | Chats in voice mode at once | `4` |
| `local.device` | `auto`, `gpu` or `cpu` | `auto` |

## Other things that use it

The microphone in [Notes](notes.md) and voice messages sent to a [Telegram bot](connector-telegram.md) use the same listening
setup. Telegram also needs `ffmpeg` on the gateway's machine.

## Read the logs

Voice writes to the [gateway's log](logs.md), `gateway.log`. From the folder that holds it:

```bash
grep -E '\[voice(-sidecar)?\]' gateway.log
```

Each line is one step of a conversation, with times and lengths. Your words are never written there. For more detail, set
`logging.level` to `debug`.

## Licences

The models are downloaded to your machine during the install. Hundredfold doesn't include them.

| Model | Licence |
|---|---|
| Parakeet TDT 0.6B v2 | CC-BY-4.0 for the converted model. See also NVIDIA's model card |
| Parakeet Unified 0.6B, both versions | [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/). Commercial use is allowed |
| Kokoro 82M v1.0 | Apache 2.0 |
| Silero VAD | MIT |

## Related

- [Voice mode](voice.md)
- [Read messages aloud](read-aloud.md)
- [Configuration](configuration.md)
- For contributors: [how it works](internals/voice.md)
