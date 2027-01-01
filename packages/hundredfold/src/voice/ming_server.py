#!/usr/bin/env python3
"""A speech server for Ming-3.0-tts 0.5b, for voice mode's `ming` provider.

Run it on the Linux machine that has the NVIDIA card, with `hundredfold ming-server` or by itself:

    python3 ming_server.py --dir ~/ming --host 0.0.0.0

The first run makes a venv, and downloads the packages, Ming's code and its weights, at pinned versions, into `--dir`.
Later runs start straight away. It answers `POST /v1/audio/speech` in OpenAI's shape, streaming 24 kHz PCM as it is
made, and `GET /health`. It makes one reply at a time: others wait their turn, and one whose caller has gone is dropped.
There is no key, so listen only on a network you trust.

Standard library only: the packages are imported by ming_engine.py, once this runs in the venv.
"""

from __future__ import annotations

import argparse
import json
import os
import select
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Iterator

DEFAULT_PORT = 8791
VOICES = ("US_Emma", "UK_George", "UK_Charlotte")
# What a request may ask for in `emotion`, and the words Ming was trained on for each.
EMOTIONS = {"happy": "高兴", "sad": "悲伤", "angry": "愤怒", "surprised": "惊讶", "fearful": "恐惧", "disgusted": "厌恶"}
MAX_BODY_BYTES = 64 * 1024
MAX_INPUT_CHARS = 4096

CODE_COMMIT = "c88c023ea6ccc08fd1e7a1d289cb6246c21deff1"
CODE_URL = f"https://codeload.github.com/inclusionAI/Ming-3.0-tts/tar.gz/{CODE_COMMIT}"
MODEL_REPO = "inclusionAI/Ming-3.0-tts-0.5b"
MODEL_REVISION = "ffd36ab5764c39c7e5565dfed66a3aeeced58ab9"
PACKAGES = (
    "torch==2.7.1", "torchaudio==2.7.1", "transformers==4.46.3", "accelerate==1.14.0", "huggingface_hub==0.36.2", "numpy<3",
    "soundfile==0.14.0", "onnxruntime==1.23.2", "einops==0.8.2", "x-transformers==2.9.2", "diffusers==0.33.0", "loguru==0.7.3",
    "inflect==7.5.0", "tqdm", "packaging", "pynini==2.1.7",
)
# What an install was made from. Any change to it installs again.
INSTALLED = json.dumps({"code": CODE_COMMIT, "model": MODEL_REVISION, "packages": PACKAGES})


class BadRequest(Exception):
    """What is wrong with the request, in words the caller can show."""


def parse_speech(body: bytes) -> tuple[str, str, str | None]:
    """The text, the voice and the emotion, if any, of a speech request."""
    try:
        request = json.loads(body)
    except ValueError:
        raise BadRequest("the body is not JSON") from None
    if not isinstance(request, dict):
        raise BadRequest("the body must be a JSON object")
    text, voice = request.get("input"), request.get("voice", VOICES[0])
    if not isinstance(text, str) or not text.strip():
        raise BadRequest("input must be the text to say")
    if len(text) > MAX_INPUT_CHARS:
        raise BadRequest(f"input must be at most {MAX_INPUT_CHARS} characters")
    if voice not in VOICES:
        raise BadRequest(f"voice must be one of {', '.join(VOICES)}")
    emotion = request.get("emotion")
    if emotion is not None and emotion not in tuple(EMOTIONS):
        raise BadRequest(f"emotion must be one of {', '.join(EMOTIONS)}")
    if request.get("response_format") != "pcm":
        raise BadRequest("response_format must be pcm")
    return text.strip(), voice, emotion


class SpeechServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address: tuple[str, int], speak: Callable[[str, str, str | None], Iterator[bytes]]) -> None:
        super().__init__(address, Handler)
        self.speak = speak
        self.turn = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60  # a caller that stops reading must not hold the card
    server: SpeechServer

    def do_GET(self) -> None:
        if self.path == "/health":
            self._json(200, {"status": "ok", "voices": VOICES, "emotions": tuple(EMOTIONS)})
        else:
            self._json(404, {"error": {"message": "not found"}})

    def do_POST(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_BODY_BYTES:
            self.close_connection = True  # the body is still unread
            return self._json(413 if length > 0 else 411, {"error": {"message": f"send a body of at most {MAX_BODY_BYTES} bytes, with its length"}})
        body = self.rfile.read(length)
        if self.path != "/v1/audio/speech":
            return self._json(404, {"error": {"message": "not found"}})
        try:
            request = parse_speech(body)
        except BadRequest as error:
            return self._json(400, {"error": {"message": str(error)}})
        with self.server.turn:
            if not self._caller_gone():
                self._stream(self.server.speak(*request))

    def _stream(self, audio: Iterator[bytes]) -> None:
        """Nothing is promised until there is sound, so a failure before then is still a 500."""
        started = False
        try:
            for chunk in audio:
                if not started:
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/pcm")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    started = True
                self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                if self._caller_gone():  # interrupted: stop making speech nobody will hear
                    self.close_connection = True
                    return
            if started:
                self.wfile.write(b"0\r\n\r\n")
            else:
                self._json(500, {"error": {"message": "Ming made no sound for this text"}})
        except OSError:  # the caller hung up mid-write, or stopped reading
            self.close_connection = True
        except Exception as error:  # the model failed: this reply is lost, and the next one may be fine
            print(f"speech failed: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            self.close_connection = True  # a cut-off chunked body tells the caller it is not whole
            if not started:
                self._json(500, {"error": {"message": f"Ming failed: {type(error).__name__}"}})
        finally:
            close = getattr(audio, "close", None)
            if close:
                close()

    def _caller_gone(self) -> bool:
        try:
            readable, _, _ = select.select([self.connection], [], [], 0)
            return bool(readable) and self.connection.recv(1, socket.MSG_PEEK) == b""
        except OSError:
            return True

    def _json(self, status: int, value: Any) -> None:
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: Any) -> None:
        """The default writes a line for every sentence."""


def is_installed(root: str) -> bool:
    try:
        with open(os.path.join(root, "installed.json"), encoding="utf-8") as marker:
            return marker.read() == INSTALLED
    except OSError:
        return False


def venv_python(root: str) -> str:
    return os.path.join(root, "venv", "bin", "python")


def install(root: str) -> None:
    os.makedirs(root, exist_ok=True)
    print(f"Installing Ming into {root}: about 9 GB, once.", flush=True)
    marker_path = os.path.join(root, "installed.json")
    if os.path.exists(marker_path):  # an install that fails part way must not pass for the one it replaced
        os.remove(marker_path)
    subprocess.run([sys.executable, "-m", "venv", "--clear", os.path.join(root, "venv")], check=True)
    python = venv_python(root)
    subprocess.run([python, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", *PACKAGES], check=True)
    print("Packages installed. Downloading Ming.", flush=True)
    code = os.path.join(root, "code")
    with tempfile.TemporaryDirectory(dir=root) as temporary:
        archive = os.path.join(temporary, "code.tar.gz")
        with urllib.request.urlopen(CODE_URL, timeout=60) as response, open(archive, "wb") as target:
            shutil.copyfileobj(response, target)
        with tarfile.open(archive) as bundle:
            bundle.extractall(temporary, filter="data")
        shutil.rmtree(code, ignore_errors=True)
        os.replace(os.path.join(temporary, f"Ming-3.0-tts-{CODE_COMMIT}"), code)
    fetch = "import sys; from huggingface_hub import snapshot_download as get; get(sys.argv[1], revision=sys.argv[2], local_dir=sys.argv[3])"
    subprocess.run([python, "-c", fetch, MODEL_REPO, MODEL_REVISION, os.path.join(root, "model")], check=True)
    with open(marker_path, "w", encoding="utf-8") as marker:
        marker.write(INSTALLED)


def missing_requirement() -> str | None:
    """Why this machine cannot run Ming, or None."""
    if not sys.platform.startswith("linux"):
        return "The Ming server runs on Linux only."
    if not (3, 10) <= sys.version_info[:2] <= (3, 13):
        return f"The Ming server needs Python 3.10 to 3.13; this is {sys.version_info[0]}.{sys.version_info[1]}."
    if not hasattr(tarfile, "data_filter"):
        return "This Python cannot unpack archives safely; update it to its latest patch release."
    if not shutil.which("nvidia-smi"):
        return "The Ming server needs an NVIDIA graphics card, and nvidia-smi was not found."
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description="Speech server for Ming-3.0-tts 0.5b")
    parser.add_argument("--host", default="127.0.0.1", help="address to listen on; 0.0.0.0 for other machines (there is no key)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--dir", required=True, help="where Ming is installed")
    options = parser.parse_args()
    root = os.path.abspath(options.dir)
    problem = missing_requirement()
    if problem:
        sys.exit(problem)
    if not is_installed(root):
        install(root)
    if os.path.realpath(sys.prefix) != os.path.realpath(os.path.join(root, "venv")):
        python = venv_python(root)
        os.execv(python, [python, os.path.abspath(__file__), *sys.argv[1:]])

    from ming_engine import MingEngine

    print("Loading Ming.", flush=True)
    engine = MingEngine(os.path.join(root, "code"), os.path.join(root, "model"), os.path.join(root, "voices"))
    for voice in VOICES:  # makes each voice's clip on the first run, and warms the model on every run
        for _ in engine.speak("Ready when you are.", voice):
            pass

    def speak(text: str, voice: str, emotion: str | None) -> Iterator[bytes]:
        return engine.speak(text, voice, EMOTIONS[emotion] if emotion else None)

    server = SpeechServer((options.host, options.port), speak)
    print(f"Ming is ready on http://{options.host}:{options.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
