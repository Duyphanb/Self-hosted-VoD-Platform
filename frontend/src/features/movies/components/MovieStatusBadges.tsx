import { vietnameseStrings as strings } from '../../../strings/vi';
import { StatusBadge } from '../../../components/Primitives';
import { isVideoProcessing, videoAvailability } from '../movieAvailability';
import type { MovieSummary } from '../moviesApi';

const movieStatusLabels: Record<MovieSummary['status'], string> = {
  DRAFT: strings.catalog.draft,
  PUBLISHED: strings.catalog.published,
  ARCHIVED: strings.catalog.archived,
  UNKNOWN: strings.common.unknown
};

/** Availability is always written as text; colour is supplementary. */
export function VideoStatusBadge({ status, compact }: { compact?: boolean; status: MovieSummary['videoStatus'] }) {
  const availability = videoAvailability(status);
  const tone = availability.canWatch ? 'success' : isVideoProcessing(status) ? 'warning' : 'neutral';
  if (compact) return <span className="studio-status" data-tone={status === 'FAILED' ? 'failure' : tone}>
    {availability.label}
  </span>;
  return <StatusBadge tone={tone}>{availability.label}</StatusBadge>;
}

/** Render only inside an admin-only view; catalogue status is not viewer-facing metadata. */
export function MovieStatusBadge({ status, compact }: { compact?: boolean; status: MovieSummary['status'] }) {
  if (compact) {
    const tone = status === 'PUBLISHED' ? 'success' : status === 'DRAFT' ? 'warning' : 'neutral';
    return <span className="studio-status" data-tone={tone}>{movieStatusLabels[status]}</span>;
  }
  return <StatusBadge>{movieStatusLabels[status]}</StatusBadge>;
}
