import { vietnameseStrings as strings } from '../../../strings/vi';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { PlaybackProgress } from '../../movies/moviesApi';
import type { ContinueWatchingItem } from '../continueWatchingApi';
import { ContinueWatchingCard } from './ContinueWatchingCard';

const MOVIE_ID = '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';

describe('ContinueWatchingCard', () => {
  describe('the bar of the share watched', () => {
    it('never shows a full bar for a position one second before the end', () => {
      renderCard({ currentSeconds: 599, durationSeconds: 600 });

      const card = screen.getByRole('link');
      expect(card).toHaveTextContent(strings.progress.minutesLeft(1));
      expect(barWidthPercent()).toBeCloseTo(99.83, 2);
      expect(barWidthPercent()).toBeLessThan(100);
    });

    it('shows the first second of a two-hour movie as a bar that is not empty', () => {
      renderCard({ currentSeconds: 1, durationSeconds: 7200 });

      expect(screen.getByRole('link')).toHaveTextContent(strings.progress.resumeAt('0:01'));
      expect(barWidthPercent()).toBeGreaterThan(0);
      expect(barWidthPercent()).toBeCloseTo(0.0139, 4);
    });
  });

  // The server lists only positions above 0 and below a known duration (ADR-011 D11). The contract still
  // allows the values below, so the card must stay correct for them.
  describe('values the server does not list today', () => {
    it('shows only where it resumes when the duration is 0', () => {
      renderCard({ currentSeconds: 30, durationSeconds: 0 });

      const card = screen.getByRole('link');
      expect(card).toHaveTextContent(strings.progress.resumeAt('0:30'));
      expect(card).not.toHaveTextContent('left');
      expect(card.querySelector('[style]')).toBeNull();
    });

    it('shows no time left and a full bar when the position is at the end', () => {
      renderCard({ currentSeconds: 600, durationSeconds: 600 });

      const card = screen.getByRole('link');
      expect(card).toHaveTextContent(strings.progress.resumeAt('10:00'));
      expect(card).not.toHaveTextContent('left');
      expect(card.querySelector<HTMLElement>('[style]')?.style.width).toBe('100%');
    });

    it('keeps the bar and the position inside the duration when the position is beyond it', () => {
      renderCard({ currentSeconds: 900, durationSeconds: 600 });

      const card = screen.getByRole('link');
      expect(card).toHaveTextContent(strings.progress.resumeAt('10:00'));
      expect(card.querySelector<HTMLElement>('[style]')?.style.width).toBe('100%');
    });
  });
});

/** The width of the bar of the share watched, in percent. */
function barWidthPercent(): number {
  return Number.parseFloat(screen.getByRole('link').querySelector<HTMLElement>('[style]')?.style.width ?? '');
}

function renderCard(progress: Pick<PlaybackProgress, 'currentSeconds' | 'durationSeconds'>) {
  const item: ContinueWatchingItem = {
    kind: 'RESUME',
    episode: { id: MOVIE_ID, titleId: MOVIE_ID, ordinal: 1, displayLabel: '1', name: null,
      videoStatus: 'READY', progress: null },
    movie: {
      id: MOVIE_ID,
      title: 'The Long Night',
      slug: 'the-long-night',
      description: 'A storm traps a crew at sea.',
      releaseYear: 2019,
      posterUrl: null,
      genres: ['Drama'],
      averageRating: null,
      status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null,
      videoStatus: 'READY'
    },
    progress: {
      episodeId: MOVIE_ID,
      finished: false,
      lastPlayedAt: '2026-11-22T10:00:00Z',
      ...progress
    }
  };
  render(
    <MemoryRouter>
      <ContinueWatchingCard item={item} />
    </MemoryRouter>
  );
}
