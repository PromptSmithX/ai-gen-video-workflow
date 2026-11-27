import { randomInt } from 'node:crypto';

/**
 * Creates a seeded pseudo-random number generator using Mulberry32.
 * Returns floats in [0, 1).
 */
export function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return function mulberry32(): number {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Draws a random uint32 seed using node:crypto.
 */
export function randomSeed(): number {
  return randomInt(0, 2 ** 32);
}

/**
 * Consumes one float from rng and returns the next uint32 seed.
 */
export function nextSeed(rng: () => number): number {
  return Math.floor(rng() * 2 ** 32);
}
