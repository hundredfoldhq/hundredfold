// Stand-in speech for the demo instance: a server with the two OpenAI audio routes the gateway's `openai-compatible`
// voice provider calls, and the recording the browser's microphone plays. Nothing is recognised and nothing is really
// spoken: the transcript is the scene's next line, and the reply is quiet noise as long as saying it would take. The voice
// conversation around it (microphone, voice detection, transcript, turn, playback) is the gateway's and the app's own.
//
//   node stand-in-speech.mjs <port> <lines.json>      lines.json: what the person says, in order
import fs from 'node:fs'
import http from 'node:http'
import { pathToFileURL } from 'node:url'

const OUT_RATE = 24_000
const MS_PER_CHARACTER = 75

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

function serve(port, linesFile) {
  let next = 0
  http.createServer((request, response) => {
    void bodyOf(request).then((body) => {
      if (request.url === '/v1/audio/transcriptions') {
        const lines = JSON.parse(fs.readFileSync(linesFile, 'utf8'))
        const text = lines[next % lines.length]
        next += 1
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text }))
      } else if (request.url === '/v1/audio/speech') {
        const { input } = JSON.parse(body.toString('utf8'))
        response.writeHead(200, { 'content-type': 'audio/pcm' }).end(murmur((input.length * MS_PER_CHARACTER) / 1000, OUT_RATE, 0.02))
      } else response.writeHead(404).end()
    })
  }).listen(port, '127.0.0.1')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) serve(Number(process.argv[2]), process.argv[3])
