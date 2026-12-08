import { vietnameseStrings as strings } from '../../strings/vi';
import { describe, expect, it } from 'vitest';
import { formatPlaybackPosition, formatTimeLeft } from './playbackTime';

describe('formatPlaybackPosition', () => {
  it.each([
    [0, '0:00'],
    [45, '0:45'],
    [754, '12:34'],
    [3599, '59:59'],
    [3600, '1:00:00'],
    [3723, '1:02:03'],
    [36_000, '10:00:00']
  ])('shows %i seconds as %s', (seconds, expected) => {
    expect(formatPlaybackPosition(seconds)).toBe(expected);
  });

  it('drops a fraction of a second instead of rounding up', () => {
    expect(formatPlaybackPosition(59.9)).toBe('0:59');
  });

  it('shows a negative position as the start', () => {
    expect(formatPlaybackPosition(-5)).toBe('0:00');
  });
});

describe('formatTimeLeft', () => {
  it.each([
    [1, strings.progress.minutesLeft(1)],
    [60, strings.progress.minutesLeft(1)],
    [61, strings.progress.minutesLeft(2)],
    [2700, strings.progress.minutesLeft(45)],
    [3540, strings.progress.minutesLeft(59)],
    [3600, strings.progress.wholeHoursLeft(1)],
    [3601, strings.progress.hoursLeft(1, 1)],
    [3900, strings.progress.hoursLeft(1, 5)],
    [7200, strings.progress.wholeHoursLeft(2)]
  ])('shows %i seconds left as "%s", rounded up to whole minutes', (seconds, expected) => {
    expect(formatTimeLeft(seconds)).toBe(expected);
  });
});
