import { vietnameseStrings as strings } from '../../strings/vi';

const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_HOUR = SECONDS_PER_MINUTE * MINUTES_PER_HOUR;

/** A playback position as a player's clock shows it: `0:45`, `12:34`, or `1:02:03` from one hour on. */
export function formatPlaybackPosition(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / SECONDS_PER_HOUR);
  const minutes = Math.floor((seconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  return strings.progress.clock(hours, minutes, seconds % SECONDS_PER_MINUTE);
}

/** The time left, rounded up to whole minutes. */
export function formatTimeLeft(remainingSeconds: number): string {
  const totalMinutes = Math.ceil(Math.max(0, remainingSeconds) / SECONDS_PER_MINUTE);
  const hours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
  const minutes = totalMinutes % MINUTES_PER_HOUR;
  if (hours === 0) {
    return strings.progress.minutesLeft(minutes);
  }
  if (minutes === 0) {
    return strings.progress.wholeHoursLeft(hours);
  }
  return strings.progress.hoursLeft(hours, minutes);
}
