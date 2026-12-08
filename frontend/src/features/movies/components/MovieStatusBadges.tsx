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
export function VideoStatusBadge({ status }: { status: MovieSummary['videoStatus'] }) {
  const availability = videoAvailability(status);
  const tone = availability.canWatch ? 'success' : isVideoProcessing(status) ? 'warning' : 'neutral';
  return <StatusBadge tone={tone}>{availability.label}</StatusBadge>;
}

/** Render only inside an admin-only view; catalogue status is not viewer-facing metadata. */
export function MovieStatusBadge({ status }: { status: MovieSummary['status'] }) {
  return <StatusBadge>{movieStatusLabels[status]}</StatusBadge>;
}
