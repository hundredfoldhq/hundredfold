// Stand-in speech for the demo instance: the realtime transcription socket the gateway's `openai` voice provider opens, the
// speech route its `openai-compatible` one calls, and the recording the browser's microphone plays. Nothing is recognised and
// nothing is really spoken: the transcript is the scene's next line, a word for each stretch of sound that arrives, and the
// reply is quiet noise as long as saying it would take, sent at about the pace a service makes it. The voice
// conversation around it (microphone, voice detection, transcript, turn, playback) is the gateway's and the app's own.
//
//   node stand-in-speech.mjs <port> <lines.json>      lines.json: what the person says, in order
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const OUT_RATE = 24_000
const MS_PER_CHARACTER = 75
const MS_PER_WORD = 280
const FIRST_AUDIO_MS = 400
const CHUNK_MS = 100

/** Noise that rises and falls like speech, which is all the voice detection listens for. */
export function murmur(seconds, rate, level) {
  const pcm = Buffer.alloc(Math.round(seconds * rate) * 2)
  let seed = 7
  for (let i = 0; i < pcm.length / 2; i += 1) {
    seed = (seed * 16_807) % 2_147_483_647
    const t = i / rate
    const syllables = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t)
    const voice = Math.sin(2 * Math.PI * 140 * t) * 0.7 + (seed / 2_147_483_647 - 0.5) * 0.6
    pcm.writeInt16LE(Math.round(voice * syllables * level * 32_767), i * 2)
  }
  return pcm
}

/** The microphone's recording: silence, one utterance, and silence after it. A 16-bit mono WAV. */
export function microphoneWav({ before, speaking, after }) {
  const rate = 48_000
  const silence = (seconds) => Buffer.alloc(Math.round(seconds * rate) * 2)
  const data = Buffer.concat([silence(before), murmur(speaking, rate, 0.4), silence(after)])
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

async function bodyOf(request) {
  const parts = []
  for await (const part of request) parts.push(part)
  return Buffer.concat(parts)
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** One utterance: words appear as the sound of them arrives, and the whole line once the gateway says it has ended. */
function transcribe(socket, line) {
  const words = line.split(' ')
  let heardMs = 0
  let said = 0
  const send = (event) => socket.send(JSON.stringify(event))
  const on = {
    'session.update': () => send({ type: 'session.updated' }),
    'input_audio_buffer.append': ({ audio }) => {
      heardMs += (audio.length * 0.75 * 1000) / (OUT_RATE * 2)
      for (; said < words.length && heardMs >= (said + 1) * MS_PER_WORD; said += 1) send({ type: 'conversation.item.input_audio_transcription.delta', delta: `${said ? ' ' : ''}${words[said]}` })
    },
    'input_audio_buffer.commit': () => send({ type: 'conversation.item.input_audio_transcription.completed', transcript: line }),
  }
  socket.on('message', (data) => {
    const event = JSON.parse(data.toString())
    on[event.type]?.(event)
  })
}

async function speak(response, text) {
  response.writeHead(200, { 'content-type': 'audio/pcm' })
  const sound = murmur((text.length * MS_PER_CHARACTER) / 1000, OUT_RATE, 0.02)
  const chunk = (OUT_RATE * 2 * CHUNK_MS) / 1000
  await pause(FIRST_AUDIO_MS)
  for (let at = 0; at < sound.length && !response.destroyed; at += chunk) {
    response.write(sound.subarray(at, at + chunk))
    await pause(CHUNK_MS * 0.9)
  }
  response.end()
}

function serve(port, linesFile) {
  const { WebSocketServer } = createRequire(new URL('../../packages/hundredfold/package.json', import.meta.url))('ws')
  let next = 0
  const server = http.createServer((request, response) => {
    if (request.url !== '/v1/audio/speech') return void response.writeHead(404).end()
    void bodyOf(request).then((body) => speak(response, JSON.parse(body.toString('utf8')).input))
  })
  new WebSocketServer({ server }).on('connection', (socket) => {
    const lines = JSON.parse(fs.readFileSync(linesFile, 'utf8'))
    transcribe(socket, lines[next % lines.length])
    next += 1
  })
  server.listen(port, '127.0.0.1')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) serve(Number(process.argv[2]), process.argv[3])
