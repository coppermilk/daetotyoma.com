// Frozen clock and seeded randomness for renders that must come out the same on every run: the admin snapshot
// (scripts/admin-snapshot.mjs) and the pseudo-locale test (tests/admin-i18n.test.mjs). Date.now() and new Date() without
// an argument give one instant that moves a millisecond per read, so "now" never goes back and order by time stays
// stable; Math.random, crypto.randomUUID and crypto.getRandomValues follow a seed. For a whole process: call it first.
import { webcrypto } from "node:crypto";

/** The instant the frozen clock starts at: Thursday 10.12.2026, 10:30 in Vienna. */
export const FROZEN_AT = Date.UTC(2026, 11, 10, 9, 30, 0);

export function freezeTime({ start = FROZEN_AT, seed = 0x2f6b9d3 } = {}) {
  let tick = 0;
  const RealDate = Date;
  const now = () => start + tick++;
  class FrozenDate extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [now()]));
    }
    static now() {
      return now();
    }
  }
  globalThis.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (FrozenDate));
  // mulberry32: the same numbers on every run
  let state = seed;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  const crypto = globalThis.crypto ?? webcrypto;
  crypto.randomUUID = /** @type {any} */ (() => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`);
  const realFill = crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues = (array) => {
    if (!array || typeof array.length !== "number") return realFill(array);
    for (let i = 0; i < array.length; i++) array[i] = Math.floor(Math.random() * 256);
    return array;
  };
}
