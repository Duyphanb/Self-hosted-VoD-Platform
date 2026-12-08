import { vietnameseStrings as strings } from '../../strings/vi';
import type { MovieSummary } from './moviesApi';

export interface VideoAvailability {
  label: string;
  canWatch: boolean;
}

/** Viewer-facing availability; the admin panel displays the underlying video status separately. */
export function videoAvailability(videoStatus: MovieSummary['videoStatus']): VideoAvailability {
  if (videoStatus === 'READY') return { label: strings.catalog.ready, canWatch: true };
  const label = isVideoProcessing(videoStatus) ? strings.catalog.processing : strings.catalog.unavailable;
  return { label, canWatch: false };
}

export function isVideoProcessing(status: MovieSummary['videoStatus']): boolean {
  return status === 'UPLOADED' || status === 'QUEUED' || status === 'PROCESSING';
}
