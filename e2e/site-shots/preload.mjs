// Loaded with `node --import` into the gateway, the stand-in engine, the seed and every command they run: they all tell the
// company's time, from DEMO_CLOCK_FILE as they start, and give the demo machine's name instead of this one's.
import os from 'node:os'
import { MACHINE } from './company.mjs'
import { moveClock, offsetIn } from './machine.mjs'

moveClock(offsetIn(String(process.env.DEMO_CLOCK_FILE)))
os.hostname = () => MACHINE

// The gateway's streaming speech provider has a fixed address. Its stand-in is on this machine, so the provider is told that.
const { DEMO_SPEECH_WS, DEMO_REPO } = process.env
if (DEMO_SPEECH_WS && process.argv[1]?.endsWith('daemon-entry.js')) {
  const { OPENAI_ENDPOINTS } = await import(`${DEMO_REPO}/packages/hundredfold/dist/src/voice/providers/openai.js`)
  OPENAI_ENDPOINTS.ws = DEMO_SPEECH_WS
}
