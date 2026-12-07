import { vietnameseStrings as strings } from '../../strings/vi';
import { describe, expect, it } from 'vitest';
import { videoAvailability } from './movieAvailability';
import type { MovieSummary } from './moviesApi';

describe('videoAvailability', () => {
  it.each<[MovieSummary['videoStatus'], string, boolean]>([
    ['READY', strings.catalog.ready, true],
    ['UPLOADED', strings.catalog.processing, false],
    ['QUEUED', strings.catalog.processing, false],
    ['PROCESSING', strings.catalog.processing, false],
    ['FAILED', strings.catalog.unavailable, false],
    ['UNKNOWN', strings.catalog.unavailable, false],
    [null, strings.catalog.unavailable, false]
  ])('presents %s as %s and allows Watch only for READY', (status, label, canWatch) => {
    expect(videoAvailability(status)).toEqual({ label, canWatch });
  });
});
