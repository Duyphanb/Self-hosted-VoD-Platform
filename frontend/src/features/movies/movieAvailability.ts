import { vi } from '../../strings/vi';
import type { MovieSummary } from './moviesApi';

export interface VideoAvailability {
  label: typeof vi.catalog.ready | typeof vi.catalog.processing | typeof vi.catalog.unavailable;
  canWatch: boolean;
}

/** Viewer-facing availability; the admin panel displays the underlying video status separately. */
export function videoAvailability(videoStatus: MovieSummary['videoStatus']): VideoAvailability {
  switch (videoStatus) {
    case 'READY':
      return { label: vi.catalog.ready, canWatch: true };
    case 'UPLOADED':
    case 'QUEUED':
    case 'PROCESSING':
      return { label: vi.catalog.processing, canWatch: false };
    default:
      return { label: vi.catalog.unavailable, canWatch: false };
  }
}
