import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const styles = readFileSync('src/styles.css', 'utf8');

type RGB = number[];
const surfaces = ['bg', 'surface', 'raised'];

function token(name: string): RGB {
  const channels = new RegExp(`--${name}:\\s*([^;}]+)`).exec(styles)?.[1].trim();
  if (!channels) throw new Error(`Missing colour ${name}`);
  const alias = /^var\(--([\w-]+)\)$/.exec(channels);
  return alias ? token(alias[1]) : channels.split(/\s+/).map(Number);
}

function luminance(rgb: RGB) {
  const [red, green, blue] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function ratio(first: RGB, second: RGB) {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

it('meets the contrast thresholds of the token pairs and scrim in the UI brief', () => {
  const pairs: Array<[string, string, number]> = [
    ['on-accent', 'accent', 4.5], ['on-accent', 'accent-hover', 4.5],
    ['on-solid', 'action-solid', 4.5], ['on-solid', 'action-solid-hover', 4.5], ['on-solid', 'danger-solid', 4.5],
    ['accent', 'progress-track', 3], ['track-outline', 'progress-track', 3],
    ['text', 'selected-bg', 4.5], ['accent-hover', 'selected-bg', 4.5], ['accent', 'selected-bg', 3]
  ];
  for (const surface of surfaces) {
    const textTokens = [
      'text', 'text-muted', 'accent', 'accent-hover', 'disabled-text', 'success', 'warning', 'danger'
    ];
    for (const text of textTokens) {
      pairs.push([text, surface, 4.5]);
    }
    for (const boundary of ['focus', 'control-boundary', 'track-outline']) {
      pairs.push([boundary, surface, 3]);
    }
  }
  for (const [foreground, background, threshold] of pairs) {
    expect(ratio(token(foreground), token(background)), `${foreground} on ${background}`)
      .toBeGreaterThanOrEqual(threshold);
  }
  const scrimOnWhite = token('bg').map(channel => Math.round(0.85 * channel + 0.15 * 255));
  for (const text of ['text', 'text-muted', 'accent-hover']) {
    expect(ratio(token(text), scrimOnWhite), text).toBeGreaterThanOrEqual(4.5);
  }
});
