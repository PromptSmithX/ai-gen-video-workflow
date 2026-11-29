import { describe, expect, it } from 'vitest';
import { createRng, nextSeed, randomSeed } from './rng';

describe('concepts/rng', () => {
  it('produces deterministic sequences from the same seed', () => {
    const rng1 = createRng(12345);
    const rng2 = createRng(12345);
    const rng3 = createRng(54321);

    const seq1 = Array.from({ length: 20 }, () => rng1());
    const seq2 = Array.from({ length: 20 }, () => rng2());
    const seq3 = Array.from({ length: 20 }, () => rng3());

    expect(seq1).toEqual(seq2);
    expect(seq1).not.toEqual(seq3);
  });

  it('produces values strictly in [0, 1)', () => {
    const rng = createRng(42);
    for (let i = 0; i < 10000; i++) {
      const val = rng();
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThan(1);
    }
  });

  it('randomSeed stays within the uint32 range', () => {
    for (let i = 0; i < 500; i++) {
      const seed = randomSeed();
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThanOrEqual(0xffffffff);
    }
  });

  it('nextSeed consumes one float and returns a valid uint32 seed', () => {
    const rng = createRng(999);
    for (let i = 0; i < 500; i++) {
      const next = nextSeed(rng);
      expect(Number.isInteger(next)).toBe(true);
      expect(next).toBeGreaterThanOrEqual(0);
      expect(next).toBeLessThanOrEqual(0xffffffff);
    }
  });
});
