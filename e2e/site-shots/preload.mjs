// Loaded with `node --import` into the gateway, the stand-in engine, the seed and every command they run: they all tell the
// company's time, from DEMO_CLOCK_FILE as they start, and give the demo machine's name instead of this one's.
import os from 'node:os'
import { MACHINE } from './company.mjs'
import { moveClock, offsetIn } from './machine.mjs'

moveClock(offsetIn(String(process.env.DEMO_CLOCK_FILE)))
os.hostname = () => MACHINE
