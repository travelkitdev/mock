/**
 * Deterministic seeded PRNG (Mulberry32) and string hashing utilities.
 * Guarantees byte-identical synthetic responses across runs for a given seed.
 */

export function hashStringToSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomInt(rng: () => number, min: number, max: number): number {
  const low = Math.ceil(min);
  const high = Math.floor(max);
  return Math.floor(rng() * (high - low + 1)) + low;
}

export function randomDigits(rng: () => number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    const min = i === 0 ? 1 : 0;
    out += String(randomInt(rng, min, 9));
  }
  return out;
}
