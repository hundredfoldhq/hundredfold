// Which of the custom apps in open notes run. Each costs a page of its own, so only what is on screen starts, and no more than a
// few run at once in the whole window; the rest wait for a press.
const MOST = 4
const MOST_ON_A_PHONE = 2

interface Seat {
  seen: boolean
  inUse: boolean
  /** When it last came on screen, or was asked for. */
  at: number
  running: boolean
  tell(running: boolean): void
}

const seats = new Set<Seat>()
let clock = 0

const most = () => (window.matchMedia("(max-width: 767px)").matches ? MOST_ON_A_PHONE : MOST)

/** The one in use first, then those on screen that run, then those on screen that wait, and last what was scrolled away. */
const rank = (seat: Seat) => (seat.inUse ? 3 : seat.seen ? 1 + Number(seat.running) : 0)

function run(seat: Seat, running: boolean): void {
  if (running === seat.running) return
  seat.running = running
  seat.tell(running)
}

/** One that runs goes on while there is room for it, so that scrolling past an app does not start it again. */
function settle(): void {
  const wanting = [...seats].filter((seat) => seat.running || seat.seen).sort((a, b) => rank(b) - rank(a) || b.at - a.at)
  const allowed = new Set(wanting.slice(0, most()))
  for (const seat of seats) run(seat, allowed.has(seat))
}

/** Stops the one that has been on screen longest, if there is no room for another. Any that is off screen goes before it. */
function makeRoom(): void {
  const running = [...seats].filter((seat) => seat.running)
  if (running.length < most()) return
  const [first] = running.filter((seat) => !seat.inUse).sort((a, b) => Number(a.seen) - Number(b.seen) || a.at - b.at)
  if (first) run(first, false)
}

export function takeSeat(tell: (running: boolean) => void) {
  const seat: Seat = { seen: false, inUse: false, at: 0, running: false, tell }
  seats.add(seat)
  return {
    seen(seen: boolean) {
      if (seen && !seat.seen) seat.at = ++clock
      seat.seen = seen
      settle()
    },
    inUse(inUse: boolean) {
      seat.inUse = inUse
      settle()
    },
    /** A press on one that waits. */
    press() {
      if (!seat.running) makeRoom()
      seat.at = ++clock
      run(seat, true)
    },
    leave() {
      seats.delete(seat)
      settle()
    },
  }
}

export type AppSeat = ReturnType<typeof takeSeat>
