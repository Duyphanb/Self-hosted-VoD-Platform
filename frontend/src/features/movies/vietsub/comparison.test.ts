import { expect, it } from 'vitest';
import { comparisonScope, comparisonStart, createComparison } from './comparison';

const user = { userId: 'admin', generation: 3 };
const episode = { titleId: 'title', episodeId: 'ep', activationGeneration: '1' };
const scope = comparisonScope(user, episode);
const position = { seconds: 7.125, scope, target: 'B' };

it('keeps local comparison time and clamps to a playable point on the target', () => {
  expect(comparisonStart(position, 'B', scope, 18)).toBe(7.125);
  expect(comparisonStart(position, 'B', scope, 5)).toBe(4.75);
  expect(comparisonStart(position, 'B', scope, 0.2)).toBe(0);
  expect(comparisonStart(position, 'B', scope, NaN)).toBe(0);
  expect(comparisonStart({ ...position, seconds: Infinity }, 'B', scope, 18)).toBe(0);
});

it('rejects a position from a different destination, episode, activation, account or session', () => {
  expect(comparisonStart(undefined, 'B', scope, 18)).toBe(0);
  expect(comparisonStart(position, 'C', scope, 18)).toBe(0);
  for (const other of [
    comparisonScope(user, { ...episode, episodeId: 'other' }),
    comparisonScope(user, { ...episode, activationGeneration: '2' }),
    comparisonScope({ ...user, userId: 'other' }, episode),
    comparisonScope({ ...user, generation: 4 }, episode)
  ]) expect(comparisonStart(position, 'B', other, 18)).toBe(0);
});

it('uses the departing video once and ignores a late detach from its previous player', () => {
  const session = createComparison();
  const old = session.attach(() => ({ scope, seconds: 7 }));
  session.switchTo('B');
  expect(session.peek()).toEqual({ scope, target: 'B', seconds: 7 });
  session.clear();
  expect(session.peek()).toBeUndefined();
  const close = session.attach(() => ({ scope, seconds: 4 }));
  old();
  session.switchTo('A');
  expect(session.peek()).toEqual({ scope, target: 'A', seconds: 4 });
  close();
  session.switchTo('C');
  expect(session.peek()).toBeUndefined();
});
