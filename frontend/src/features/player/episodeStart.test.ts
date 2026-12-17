import { describe, expect, it } from 'vitest';
import { grantStart, takeStart } from './episodeStart';

describe('D9 start grants', () => {
  const viewer = { userId: 'viewer', generation: 1 };

  it('starts once on the matching PUSH, and never from the nonce alone', () => {
    const nonce = grantStart('B', viewer);
    expect(takeStart(nonce, true, 'B', viewer)).toBe(true);
    expect(takeStart(nonce, true, 'B', viewer)).toBe(false);
  });

  it('consumes the slot even on POP, mismatch, replacement and sign-out', () => {
    for (const identity of [null, { ...viewer, generation: 2 }, { ...viewer, userId: 'other' }]) {
      const nonce = grantStart('B', viewer);
      expect(takeStart(nonce, true, 'B', identity)).toBe(false);
      expect(takeStart(nonce, true, 'B', viewer)).toBe(false);
    }
    expect(takeStart(grantStart('B', viewer), false, 'B', viewer)).toBe(false);
    expect(takeStart(grantStart('B', viewer), true, 'C', viewer)).toBe(false);
    const stale = grantStart('B', viewer);
    grantStart('C', viewer);
    expect(takeStart(stale, true, 'B', viewer)).toBe(false);
  });
});
