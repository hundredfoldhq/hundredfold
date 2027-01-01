"""Ming-3.0-tts 0.5b, fast enough to talk with. Loaded by ming_server.py inside its own venv.

The released inference code runs at about a quarter of real time on a Quadro RTX 5000: each 80 ms of speech is
some hundred small layers, launched one at a time from Python, in bf16, which cards older than Ampere only emulate.
This runs the same weights and the same sampler (10 flow steps, guidance 2.0) and changes how they are run:

* the language model has a fixed-size cache, and each per-step piece is recorded once as a CUDA graph and replayed;
* the flow sampler, the aggregator and the audio decoder run in fp16. The language model stays in bf16;
* audio is decoded in small chunks as it is made, with a rolling cache as long as the decoder's attention window.

On that card it makes about two seconds of speech a second. One request at a time: the graphs share their buffers.
"""

from __future__ import annotations

import os
import sys
import tempfile
from typing import Iterator

import torch
import torchaudio
from transformers import DynamicCache, StaticCache

from ming_text import keep_no, without_markers

SAMPLE_RATE = 24_000  # what the gateway plays; the model makes 44.1 kHz
CACHE_LEN = 512  # the length of the release's own cache: prompt and speech together
DECODER_WINDOW = 64  # the audio decoder sees the current frame and the 63 before it
FRAMES_PER_LATENT = 4
FLOW_STEPS = 10
# Latents (80 ms each) per decoded chunk: short at first so speech starts soon, longer once some is buffered.
CHUNKS = (3, 2, 3, 5)
MAX_ATTEMPTS = 4
FAST = torch.float16
# Autocast's weight cache must be off while a graph is recorded.
AUTOCAST = {"device_type": "cuda", "dtype": torch.bfloat16, "cache_enabled": False}
AUTOCAST_FAST = {"device_type": "cuda", "dtype": FAST, "cache_enabled": False}

REFERENCE_TEXT = "Right, here is where we are. The work is done, and it went better than I expected."


class RollingCache(DynamicCache):
    """Keeps the newest DECODER_WINDOW frames, in place, and returns them with the new ones after."""

    def __init__(self, layers: int, heads: int, dim: int, device: str) -> None:
        super().__init__()
        shape = (1, heads, DECODER_WINDOW, dim)
        self.keys = [torch.zeros(shape, device=device, dtype=FAST) for _ in range(layers)]
        self.values = [torch.zeros(shape, device=device, dtype=FAST) for _ in range(layers)]

    def update(self, key, value, layer, cache_kwargs=None):
        key, value = torch.cat([self.keys[layer], key], 2), torch.cat([self.values[layer], value], 2)
        self.keys[layer].copy_(key[:, :, -DECODER_WINDOW:])
        self.values[layer].copy_(value[:, :, -DECODER_WINDOW:])
        return key, value

    def get_seq_length(self, layer_idx=0) -> int:
        return DECODER_WINDOW


class StreamResampler:
    """44.1 kHz to 24 kHz, a chunk at a time, with the samples a whole-clip resample would give."""

    # 44100:24000 is 147:80, so whole blocks of 147 samples start on an output sample. The filter reaches under 20.
    BLOCK_IN, BLOCK_OUT = 147, 80

    def __init__(self) -> None:
        self.context = torch.zeros(self.BLOCK_IN)
        self.pending = torch.empty(0)

    def push(self, chunk: torch.Tensor, last: bool = False) -> torch.Tensor:
        self.pending = torch.cat([self.pending, chunk])
        if last:
            self.pending = torch.nn.functional.pad(self.pending, (0, self.BLOCK_IN + -self.pending.numel() % self.BLOCK_IN))
        blocks = self.pending.numel() // self.BLOCK_IN - 1  # the block after is the filter's look-ahead
        if blocks <= 0:
            return torch.empty(0)
        size = blocks * self.BLOCK_IN
        window = torch.cat([self.context, self.pending[: size + self.BLOCK_IN]])
        out = torchaudio.functional.resample(window, 44_100, SAMPLE_RATE)[self.BLOCK_OUT : self.BLOCK_OUT * (blocks + 1)]
        self.context, self.pending = self.pending[size - self.BLOCK_IN : size], self.pending[size:]
        return out


class Leveller:
    """Brings speech to one loudness as it is made. With an emotion Ming speaks anything from 12 dB quieter to 8 dB louder
    than without one, which next to plain sentences sounds like someone walking about the microphone."""

    # Until there is enough speech to measure, take it to be as loud as it should be, with this much weight.
    FRAME, PRIOR_FRAMES, MIN_GAIN, MAX_GAIN, PEAK = 882, 3, 0.25, 4.0, 0.95

    def __init__(self, target: float) -> None:
        self.target, self.gain = target, None
        self.energy, self.frames, self.loudest = target**2 * self.PRIOR_FRAMES, self.PRIOR_FRAMES, 0.0

    @classmethod
    def voiced(cls, audio: torch.Tensor, loudest: float = 0.0) -> torch.Tensor:
        """The power of each 20 ms that has speech in it."""
        power = audio[: audio.numel() // cls.FRAME * cls.FRAME].view(-1, cls.FRAME).pow(2).mean(1)
        return power[power > max(loudest, power.max().item() if power.numel() else 0.0) * 0.01]

    def push(self, audio: torch.Tensor) -> torch.Tensor:
        power = self.voiced(audio, self.loudest)
        if power.numel():
            self.loudest = max(self.loudest, power.max().item())
            self.energy, self.frames = self.energy + power.sum().item(), self.frames + power.numel()
        ceiling = self.PEAK / max(audio.abs().max().item(), 1e-4)
        gain = min(max(self.target / (self.energy / self.frames) ** 0.5, self.MIN_GAIN), self.MAX_GAIN, ceiling)
        start = gain if self.gain is None else self.gain
        self.gain = gain
        # Down at once, as a word gets loud, over 5 ms so that it does not click; up over the whole chunk.
        ramp = torch.full((audio.numel(),), gain)
        length = min(audio.numel(), 220) if gain < start else audio.numel()
        ramp[:length] = torch.linspace(start, gain, length)
        return audio * ramp


def pcm16(audio: torch.Tensor) -> bytes:
    return (audio.clamp(-1, 1) * 32767).round().to(torch.int16).numpy().tobytes()


class MingEngine:
    def __init__(self, code_dir: str, model_dir: str, voice_dir: str) -> None:
        # The card does the work, and what is left for the processor is small. Spread over every core, as torch would, it
        # waits for the slowest: on a busy machine that alone took speech from twice real time to below it.
        torch.set_num_threads(1)
        sys.path.insert(0, code_dir)
        import fm.CFM as cfm
        import tts_tasks
        from frontend import audio_processing
        from loguru import logger
        from ming_tts import SPEAKER_EMBEDDING_DIM, MingTTS

        logger.remove()  # the release logs every prompt, which is what the assistant says
        self.audio_processing, self.speaker_dim = audio_processing, SPEAKER_EMBEDDING_DIM
        self.request = tts_tasks.build_task_generation_kwargs
        # The sampler builds its timestep table from a Python list on every call. That is a copy from the CPU, which a
        # graph cannot hold, so keep the one table it needs on the card.
        table = cfm.get_epss_timesteps(FLOW_STEPS, "cuda:0", FAST)
        cfm.get_epss_timesteps = lambda n, device, dtype: table
        self.tts = MingTTS(model_dir, text_normalization=_has_pynini())
        self.model, self.device, self.voice_dir = self.tts.model, self.tts.device, voice_dir
        self.loudness: dict[str, float] = {}
        self.markers = self.model.tokenizer.get_added_vocab()
        normalize = self.tts._normalize_fragment  # called once Markdown is gone
        self.tts._normalize_fragment = lambda text, language=None: normalize(keep_no(without_markers(text, self.markers)), language)
        os.makedirs(voice_dir, exist_ok=True)
        self._record()

    # -- recording the graphs ------------------------------------------------

    @torch.inference_mode()
    def _record(self) -> None:
        model, device = self.model, self.device
        hidden, latent = model.model.config.hidden_size, model.latent_dim
        for part in (model.flowloss, model.linear_proj_audio, model.audio.decoder):
            part.to(FAST)
        model.audio.decoder.head.float()  # complex half precision is experimental, and this runs once a chunk

        def zeros(*shape: int) -> torch.Tensor:
            return torch.zeros(shape, device=device, dtype=torch.bfloat16)

        self.cache = StaticCache(config=model.model.config, batch_size=1, max_cache_len=CACHE_LEN, device=device, dtype=torch.bfloat16)
        self.embedding, self.condition = zeros(1, 1, hidden), zeros(1, 1, hidden)
        self.history, self.noise = zeros(1, 1, latent), zeros(1, 1, latent)
        self.step_noise = zeros(FLOW_STEPS, 1, 1, latent)  # its scale is 0 at temperature 0
        self.mask = zeros(1, 1, 1, CACHE_LEN)
        self.position = torch.full((1,), 100, dtype=torch.long, device=device)

        def think() -> None:
            with torch.autocast(**AUTOCAST):
                self.condition.copy_(self._language_model(self.embedding, self.mask, self.position))

        def sample() -> tuple[torch.Tensor, torch.Tensor]:
            with torch.autocast(**AUTOCAST_FAST):
                made = model.flowloss.cfm.sample(
                    noise=self.noise.to(FAST), c=self.condition.to(FAST), latent_history=self.history.to(FAST),
                    sde_noise=self.step_noise.to(FAST), cfg_scale=2.0, patch_size=1, sigma=0.25, temperature=0.0,
                )
                head = model.stop_head
                stop = torch.nn.functional.linear(self.condition.float(), head.weight.float(), head.bias.float())[0][0].softmax(dim=-1)[1]
                self.embedding.copy_(model.linear_proj_audio(made))
                self.history.copy_(made)
                return made, torch.where(torch.isfinite(made).all(), stop, -1.0)  # -1: fp16 overflowed

        decoder = model.audio.decoder
        config = decoder.decoder.config
        self.rolling = RollingCache(config.num_hidden_layers, config.num_key_value_heads, config.hidden_size // config.num_attention_heads, device)
        self.frame = torch.zeros(1, dtype=torch.long, device=device)
        self.decoders = {latents: self._decoder_buffers(latents * FRAMES_PER_LATENT, config.hidden_size) for latents in sorted(set(CHUNKS))}

        def decode(buffers: dict) -> None:
            with torch.autocast(**AUTOCAST_FAST):
                position = buffers["range"] + self.frame
                buffers["out"] = decoder.decoder(
                    inputs_embeds=buffers["in"], attention_mask=buffers["mask"], position_ids=position[None], cache_position=position,
                    past_key_values=self.rolling, use_cache=True,
                ).last_hidden_state

        for _ in range(3):  # set up whatever the layers create on first use, which must not be recorded
            think()
            sample()
            for buffers in self.decoders.values():
                decode(buffers)
        torch.cuda.synchronize()
        self.think, self.sample = torch.cuda.CUDAGraph(), torch.cuda.CUDAGraph()
        with torch.cuda.graph(self.think):
            think()
        # These two always alternate, and what `sample` returns is copied before the next replay, so they can share memory.
        with torch.cuda.graph(self.sample, pool=self.think.pool()):
            self.made, self.stop = sample()
        for buffers in self.decoders.values():  # the order of these varies, so each has memory of its own
            buffers["graph"] = torch.cuda.CUDAGraph()
            with torch.cuda.graph(buffers["graph"]):
                decode(buffers)

    def _language_model(self, embeddings: torch.Tensor, mask: torch.Tensor, position: torch.Tensor) -> torch.Tensor:
        return self.model.model.model(
            inputs_embeds=embeddings, attention_mask=mask, position_ids=position[None], cache_position=position,
            past_key_values=self.cache, use_cache=True,
        ).last_hidden_state

    def _decoder_buffers(self, frames: int, hidden: int) -> dict:
        row = torch.arange(frames, device=self.device)[:, None] + DECODER_WINDOW
        column = torch.arange(DECODER_WINDOW + frames, device=self.device)[None]
        hide = (column > row) | (column <= row - DECODER_WINDOW)
        base = torch.zeros(hide.shape, device=self.device, dtype=FAST).masked_fill_(hide, torch.finfo(FAST).min)[None, None]
        return {"base": base, "mask": base.clone(), "in": torch.zeros(1, frames, hidden, device=self.device, dtype=FAST), "range": torch.arange(frames, device=self.device)}

    # -- one fragment of text to audio ---------------------------------------

    def _latents(self, **prompt) -> Iterator[tuple[torch.Tensor, bool]]:
        """The model's own steps, 80 ms of speech each, and whether each is the last."""
        with torch.autocast(**AUTOCAST):
            _, embeddings = self.model.prepare_input_embed(**prompt)
        length, lowest = embeddings.shape[1], torch.finfo(torch.bfloat16).min
        self.cache.reset()
        self.mask.fill_(lowest)
        self.mask[..., :length] = 0
        position = torch.arange(length, device=self.device)
        causal = torch.full((length, CACHE_LEN), lowest, device=self.device, dtype=torch.bfloat16).triu(1)[None, None]
        with torch.autocast(**AUTOCAST):
            self.condition.copy_(self._language_model(embeddings, causal, position)[:, -1:])
        self.history.zero_()
        if prompt["prompt_latent"] is not None:
            self.history.copy_(prompt["prompt_latent"][:, -1:])
        limit = CACHE_LEN - length
        for step in range(limit):
            if step:
                self.position.fill_(length + step - 1)
                self.mask[..., length + step - 1] = 0
                self.think.replay()
            self.noise.normal_()
            self.sample.replay()
            stop = self.stop.item()
            if stop < 0:
                raise FloatingPointError("the speech model overflowed")
            last = (step > 3 and stop > 0.5) or step == limit - 1
            yield self.made.clone(), last
            if last:
                return

    def _audio(self, latents: Iterator[tuple[torch.Tensor, bool]], sizes: tuple[int, ...]) -> Iterator[torch.Tensor]:
        """Decode in chunks. The upsampler looks one latent ahead, so one is always held back until the last."""
        decoder = self.model.audio.decoder
        upsampler = overlap = envelope = queue = None
        chunk = frame = 0
        for latent, last in latents:
            with torch.autocast(**AUTOCAST_FAST):
                projected = decoder.fc1(latent.to(FAST))
                if upsampler is None:
                    upsampler = {"prev_chunk": projected, "history_last": None, "is_first": False}
                    continue  # a fragment is never one latent long: the stop test starts at the fifth
                frames, upsampler = decoder.upsampling(projected, state=upsampler, is_last=last)
            queue = frames if queue is None else torch.cat([queue, frames], 1)
            while queue.shape[1]:
                size = sizes[min(chunk, len(sizes) - 1)]
                wanted = size * FRAMES_PER_LATENT
                if queue.shape[1] < wanted and not last:
                    break
                buffers, taken = self.decoders[size], min(wanted, queue.shape[1])
                buffers["in"].zero_()  # the decoder is causal, so padding after the end changes nothing before it
                buffers["in"][:, :taken], queue = queue[:, :taken], queue[:, taken:]
                buffers["mask"].copy_(buffers["base"])
                if frame < DECODER_WINDOW:  # what the rolling cache still holds from the fragment before
                    buffers["mask"][..., : DECODER_WINDOW - frame] = torch.finfo(FAST).min
                self.frame.fill_(frame)
                buffers["graph"].replay()
                frame, chunk = frame + taken, chunk + 1
                with torch.autocast("cuda", enabled=False):
                    wave, _, overlap, envelope = decoder.head(
                        buffers["out"][:, :taken].float(), streaming=True, audio_buffer=overlap, window_buffer=envelope,
                        last_chunk=last and not queue.shape[1],
                    )
                wave = wave.float().reshape(-1).cpu()
                if not torch.isfinite(wave).all():
                    raise FloatingPointError("the audio decoder overflowed")
                yield wave

    def _trim(self, chunks: Iterator[torch.Tensor]) -> Iterator[torch.Tensor]:
        """The release's trailing-silence trim, as a stream. It keeps 0.3 s of quiet after speech, so that much is sent
        at once; quiet beyond it waits until speech resumes. Nothing comes out of a fragment with no speech in it."""
        rate, rules = self.tts.sample_rate, self.audio_processing
        size, tail = int(rate * rules.SILENCE_FRAME_SECONDS), int(rate * rules.SILENCE_TAIL_SECONDS)
        rest, held, room = torch.empty(0), [], 0
        for chunk in chunks:
            rest, out = torch.cat([rest, chunk]), []
            while rest.numel() >= size:
                piece, rest = rest[:size], rest[size:]
                if piece.abs().mean() > rules.SILENCE_THRESHOLD:
                    out += [*held, piece]
                    held, room = [], tail
                elif room >= size:
                    out.append(piece)
                    room -= size
                else:
                    held.append(piece)
            if out:
                yield torch.cat(out)

    def _speak(self, request: dict, prompt_latent, speaker, sizes: tuple[int, ...] = CHUNKS) -> Iterator[torch.Tensor]:
        for part in self.tts.prepare_text(request["text"], request["taskname"], request["text_language"], 24):
            part = without_markers(part, self.markers)  # again: the normaliser may be off, or have made one
            # Ming sometimes ends a fragment after five steps of silence, which drops its words. The release does the same
            # with the same seeds. Nothing has been sent by then, so draw again.
            for _ in range(MAX_ATTEMPTS):
                spoke = False
                latents = self._latents(
                    prompt=request["prompt"], text=part, spk_emb=[e.clone() for e in speaker], instruction=request["instruction"],
                    prompt_latent=prompt_latent, prompt_text=request["prompt_text"], use_zero_spk_emb=request["use_zero_spk_emb"],
                )
                for wave in self._trim(self._audio(latents, sizes)):
                    spoke = True
                    yield wave
                if spoke:
                    break
            sizes = sizes[-1:]  # some audio is buffered by now

    # -- voices --------------------------------------------------------------

    def _reference(self, voice: str) -> str:
        """The clip that fixes a voice. Every sentence is spoken in the voice of the clip, or each would sound like
        someone else. It is made once, and kept."""
        path = os.path.join(self.voice_dir, f"{voice}.wav")
        if os.path.exists(path):
            return path
        request = self.request("IP", text=REFERENCE_TEXT, controls={"ip": voice}, use_zero_spk_emb=True)
        torch.manual_seed(1234)  # the same clip on every machine
        pieces = list(self._speak({**request, "prompt_text": None}, None, [torch.zeros(1, self.speaker_dim)]))
        if not pieces:
            raise RuntimeError(f"Ming made no sound for the voice {voice}")  # never keep a silent clip: every sentence would be silent too
        handle, partial = tempfile.mkstemp(suffix=".wav", dir=self.voice_dir)
        os.close(handle)
        torchaudio.save(partial, torch.cat(pieces)[None], self.tts.sample_rate)
        os.replace(partial, path)
        return path

    def _loudness(self, reference: str) -> float:
        if reference not in self.loudness:
            self.loudness[reference] = Leveller.voiced(torchaudio.load(reference)[0][0]).mean().sqrt().item()
        return self.loudness[reference]

    @torch.inference_mode()
    def speak(self, text: str, voice: str, emotion: str | None = None) -> Iterator[bytes]:
        """PCM16LE mono at SAMPLE_RATE, as it is made. `voice` is one of the server's VOICES, `emotion` a value of its EMOTIONS."""
        reference = self._reference(voice)
        prompt_latent, speaker = self.tts.prepare_prompt(reference, True)
        level = None
        if emotion:
            # With the clip in front of it Ming copies the clip's manner and ignores the emotion, so the voice comes from its
            # speaker embedding alone.
            request = {**self.request("EMOTION", text=text, controls={"emotion": emotion}, prompt_wav_path=reference, use_spk_emb=True), "prompt_text": None}
            prompt_latent, level = None, Leveller(self._loudness(reference))
        else:
            request = self.request("TTS", text=text, prompt_wav_path=reference, prompt_text=REFERENCE_TEXT, use_spk_emb=True)
        resampler = StreamResampler()
        for wave in self._speak(request, prompt_latent, speaker):
            out = resampler.push(level.push(wave) if level else wave)
            if out.numel():
                yield pcm16(out)
        out = resampler.push(torch.empty(0), last=True)
        if out.numel():
            yield pcm16(out)


def _has_pynini() -> bool:
    """Writes numbers and dates out as words. Without it the model reads them as it sees fit."""
    try:
        import pynini  # noqa: F401
    except ImportError:
        return False
    return True
