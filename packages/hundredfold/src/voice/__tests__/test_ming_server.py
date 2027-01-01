"""Unit tests for the Ming server with the model stubbed: `python3 -m unittest` from this directory."""

import http.client
import json
import os
import socket
import sys
import tempfile
import threading
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import ming_server as ms  # noqa: E402


def body(**fields) -> bytes:
    return json.dumps({"input": "Hello.", "voice": "US_Emma", "response_format": "pcm", **fields}).encode()


class ParseSpeech(unittest.TestCase):
    def test_takes_what_the_gateway_sends(self):
        self.assertEqual(ms.parse_speech(body(input=" Hello. ", model="ming-3.0-tts-0.5b", speed=1)), ("Hello.", "US_Emma", None))
        self.assertEqual(ms.parse_speech(body(emotion="sad")), ("Hello.", "US_Emma", "sad"))

    def test_says_what_is_wrong(self):
        for bad, message in (
            (b"{", "not JSON"), (b"[]", "JSON object"), (body(input="  "), "input must be"), (body(input=3), "input must be"),
            (body(input="x" * 5000), "at most 4096"), (body(voice="../../etc"), "voice must be"), (body(voice=["US_Emma"]), "voice must be"),
            (body(response_format="mp3"), "response_format"), (body(emotion="bored"), "emotion must be"), (body(emotion=["sad"]), "emotion must be"),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(ms.BadRequest, message):
                ms.parse_speech(bad)


class Serving(unittest.TestCase):
    def serve(self, speak):
        server = ms.SpeechServer(("127.0.0.1", 0), speak)
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server.server_address[1]

    def post(self, port, payload=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        self.addCleanup(connection.close)
        connection.request("POST", "/v1/audio/speech", payload or body())
        return connection.getresponse()

    def test_sends_sound_before_the_rest_is_made(self):
        heard = threading.Event()

        def speak(text, voice, emotion):
            yield b"\x01\x02"
            self.assertTrue(heard.wait(10))
            yield b"\x03\x04"

        reply = self.post(self.serve(speak))
        self.assertEqual((reply.status, reply.getheader("Content-Type")), (200, "audio/pcm"))
        self.assertEqual(reply.read(2), b"\x01\x02")
        heard.set()
        self.assertEqual(reply.read(), b"\x03\x04")

    def test_a_failure_before_any_sound_is_an_error(self):
        def fails(text, voice, emotion):
            raise FloatingPointError("secret detail")
            yield b""

        for speak, message in ((fails, "Ming failed: FloatingPointError"), (lambda text, voice, emotion: iter(()), "Ming made no sound for this text")):
            reply = self.post(self.serve(speak))
            self.assertEqual((reply.status, json.loads(reply.read())["error"]["message"]), (500, message))

    def test_a_failure_part_way_does_not_look_like_the_end(self):
        def speak(text, voice, emotion):
            yield b"\x01\x02"
            raise FloatingPointError

        with self.assertRaises(http.client.IncompleteRead):
            self.post(self.serve(speak)).read()

    def test_stops_making_speech_when_the_caller_hangs_up_and_serves_the_next(self):
        stopped = threading.Event()

        def speak(text, voice, emotion):
            if text == "Short.":
                yield b"\x05\x06"
                return
            try:
                while True:
                    yield b"\x00\x00"
            finally:
                stopped.set()

        port = self.serve(speak)
        payload = body()
        caller = socket.create_connection(("127.0.0.1", port), timeout=10)
        caller.sendall(b"POST /v1/audio/speech HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n" % len(payload) + payload)
        caller.recv(1)
        caller.close()
        self.assertTrue(stopped.wait(10))
        self.assertEqual(self.post(port, body(input="Short.")).read(), b"\x05\x06")

    def test_refuses_a_body_that_is_too_large(self):
        port = self.serve(lambda text, voice, emotion: iter(()))
        caller = socket.create_connection(("127.0.0.1", port), timeout=10)
        self.addCleanup(caller.close)
        caller.sendall(b"POST /v1/audio/speech HTTP/1.1\r\nHost: x\r\nContent-Length: 99999999\r\n\r\n")
        self.assertIn(b" 413 ", caller.recv(64))


class Install(unittest.TestCase):
    def test_a_changed_pin_installs_again(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertFalse(ms.is_installed(root))
            marker = os.path.join(root, "installed.json")
            with open(marker, "w", encoding="utf-8") as file:
                file.write(ms.INSTALLED)
            self.assertTrue(ms.is_installed(root))
            with open(marker, "w", encoding="utf-8") as file:
                file.write(ms.INSTALLED.replace(ms.CODE_COMMIT, "0" * 40))
            self.assertFalse(ms.is_installed(root))

    def test_a_reinstall_that_fails_does_not_pass_for_the_old_one(self):
        with tempfile.TemporaryDirectory() as root:
            with open(os.path.join(root, "installed.json"), "w", encoding="utf-8") as file:
                file.write(ms.INSTALLED)
            with mock.patch.object(ms.subprocess, "run", side_effect=OSError), mock.patch("builtins.print"), self.assertRaises(OSError):
                ms.install(root)
            self.assertFalse(ms.is_installed(root))


if __name__ == "__main__":
    unittest.main()
