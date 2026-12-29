# Read messages aloud

Have the app read one reply to you while you do something else. It works straight away with the voice your browser or computer
already has. For a more natural voice, you can install a free one on the gateway.

This is separate from [voice mode](voice.md), which is a conversation. Reading aloud needs no setup and no microphone.

## Listen to a reply

Press **Read aloud** under a message. Press it again to pause. Only one message is read at a time.

Tables, code marks and other formatting are left out, so you hear plain sentences.

## Install a better voice

The Kokoro voice is free and runs on the gateway's machine. It needs Python 3.10 or newer and about 550 MB of disk space.

1. Make a folder for it in your instance, and install the Python package there:

   ```bash
   mkdir -p ~/.hundredfold/models/kokoro
   cd ~/.hundredfold/models/kokoro
   python3 -m venv venv
   venv/bin/pip install kokoro-onnx
   ```

2. Download the voice into the same folder:

   ```bash
   curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
   curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
   ```

3. Reload the app and press **Read aloud**. The first message takes a few seconds longer while the voice loads.

If you installed the local speech for voice mode, install this one as well. The two don't share files.

If the voice can't be used for any reason, the app goes back to your browser's own.

## Choose the voice

```yaml
talk:
  kokoro:
    voice: bf_emma
```

| Key | What it does | Default |
|---|---|---|
| `talk.kokoro.voice` | Which Kokoro voice to use. Names starting `af_` and `am_` are American, `bf_` and `bm_` British | `af_heart` |
| `talk.kokoro.modelDir` | The folder with the voice, if you keep it somewhere else | `models/kokoro` in your instance |

The browser's own voice is chosen in your computer or phone's speech settings.

## Limits

- Kokoro doesn't work here on Windows. The browser's voice does.
- The [Docker image](docker.md) has no Python, so it uses the browser's voice.

## Related

- [Voice mode](voice.md)
- [Set up voice mode](voice-setup.md)
- [Chats](chats.md)
