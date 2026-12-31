/**
 * Which updates have to wait is worked out from the update alone (`needsOf`), and an update is applied with its splits
 * made first (`applyUpdate`). Both checked here against Yjs, with random edits from several copies arriving in any order.
 */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { applyUpdate } from "../live-apply.js"
import { decodeBounded } from "../live-bounds.js"
import { fitOf, needsOf, unmet } from "../live-check.js"

/** The same numbers for the same seed. */
function random(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (state * 48_271) % 2_147_483_647
    return state % below
  }
}

function edit(doc: Y.Doc, pick: (below: number) => number): void {
  const text = doc.getText("text")
  const map = doc.getMap<Y.Array<number>>("map")
  const at = pick(text.length + 1)
  if (pick(3) === 0 && text.length) text.delete(pick(text.length), 1)
  else if (pick(3) === 0) map.set(`k${pick(3)}`, new Y.Array<number>())
  else if (pick(2) === 0 && map.get(`k${pick(3)}`)) map.get(`k${pick(3)}`)?.push([at])
  else text.insert(at, "ab".slice(0, 1 + pick(2)))
}

/** Updates made by three copies that hear of each other only now and then, some of them joined. */
function updatesFor(pick: (below: number) => number): Uint8Array[] {
  const docs = [1, 2, 3].map((client) => Object.assign(new Y.Doc(), { clientID: client }))
  const sent: Uint8Array[] = []
  for (let step = 0; step < 40; step++) {
    const doc = docs[pick(3)]
    const made: Uint8Array[] = []
    const keep = (update: Uint8Array): void => void made.push(update)
    doc.on("update", keep)
    for (let i = 0; i <= pick(3); i++) edit(doc, pick)
    doc.off("update", keep)
    if (made.length) sent.push(Y.mergeUpdates(made))
    if (pick(3) === 0) Y.applyUpdate(docs[pick(3)], Y.encodeStateAsUpdate(doc))
  }
  return sent
}

/** Whether Yjs, given the update, keeps any of it for later. */
function keptBack(doc: Y.Doc, update: Uint8Array): boolean {
  const trial = new Y.Doc()
  Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc))
  Y.applyUpdate(trial, update)
  return !!(trial.store.pendingStructs || trial.store.pendingDs)
}

describe("what an update needs before it can go in", () => {
  it("is what Yjs would wait for, and makes the same document, whatever order updates arrive in", () => {
    let waited = 0
    let went = 0
    for (let seed = 1; seed <= 400; seed++) {
      const pick = random(seed)
      const sent = updatesFor(pick)
      const doc = Object.assign(new Y.Doc(), { clientID: 8 })
      const ours = Object.assign(new Y.Doc(), { clientID: 9 })
      while (sent.length) {
        const [update] = sent.splice(pick(Math.min(sent.length, 6)), 1)
        const decoded = decodeBounded(update)
        const waits = fitOf(doc, decoded) === "waits"
        expect(waits, `seed ${seed}`).toBe(keptBack(doc, update))
        expect(unmet(doc, needsOf(decoded)).length > 0).toBe(waits)
        if (waits) waited++
        else went++
        if (waits) continue
        Y.applyUpdate(doc, update)
        applyUpdate(ours, update, decoded)
        expect(Y.encodeStateAsUpdate(ours), `seed ${seed}`).toEqual(Y.encodeStateAsUpdate(doc))
      }
      expect(doc.store.pendingStructs).toBeNull()
    }
    expect(Math.min(waited, went)).toBeGreaterThan(1_000)
  }, 120_000)
})
