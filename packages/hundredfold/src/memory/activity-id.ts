/**
 * The id an Activity line is known by outside. Its row number counts every line of every store, so that the gaps between
 * the lines a viewer is shown would tell how much happens in the stores they cannot read. What is answered is that
 * number scrambled with a key of this instance's: still a number, the same each time, and saying nothing of order.
 */
import crypto from "node:crypto";
import { deriveInstanceKey } from "../mcp/identity.js";

/** A balanced Feistel permutation of 48 bits, so that every id is a safe integer and no two rows share one. */
const HALF = 2 ** 24;
const ROUNDS = 4;

const round = (key: Buffer, index: number, half: number): number =>
  crypto.createHmac("sha256", key).update(`${index}:${half}`).digest().readUIntBE(0, 3);

const key = (): Buffer => deriveInstanceKey("hundredfold:memory-activity-id");

export function activityId(row: number): number {
  const secret = key();
  let left = Math.floor(row / HALF);
  let right = row % HALF;
  for (let index = 0; index < ROUNDS; index += 1) [left, right] = [right, left ^ round(secret, index, right)];
  return left * HALF + right;
}

/** The row an id names, or null for text that is no id. */
export function activityRow(id: string): number | null {
  const value = /^\d{1,15}$/.test(id) ? Number(id) : Number.NaN;
  if (!Number.isInteger(value) || value >= HALF * HALF) return null;
  const secret = key();
  let left = Math.floor(value / HALF);
  let right = value % HALF;
  for (let index = ROUNDS - 1; index >= 0; index -= 1) [left, right] = [right ^ round(secret, index, left), left];
  return left * HALF + right;
}
