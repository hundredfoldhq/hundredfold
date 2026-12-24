import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canSkip, charge, skip, undo } from './skip-week.mjs'

const member = { nextBox: new Date('2027-03-18'), skipped: false }

test('skipping moves the next box on by a week', () => {
  assert.equal(skip(member).nextBox.toISOString().slice(0, 10), '2027-03-25')
})
test('undoing it puts the box back', () => {
  assert.deepEqual(undo(skip(member)), member)
})
test('a skipped week is never charged', () => {
  assert.equal(charge(skip(member), 42), 0)
})
test('Tuesday at 18:00 is too late', () => {
  assert.equal(canSkip(new Date('2027-03-09T17:59:00Z')), true)
  assert.equal(canSkip(new Date('2027-03-09T18:00:00Z')), false)
})
