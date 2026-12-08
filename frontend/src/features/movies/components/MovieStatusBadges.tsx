import { vi } from '../../../strings/vi';
import { StatusBadge } from '../../../components/Primitives';
import { videoAvailability } from '../movieAvailability';
import type { MovieSummary } from '../moviesApi';

const movieStatusLabels: Record<MovieSummary['status'], string> = {
  DRAFT: vi.catalog.draft,
  PUBLISHED: vi.catalog.published,
  ARCHIVED: vi.catalog.archived,
  UNKNOWN: vi.common.unknown
};

/** Availability is always written as text; colour is supplementary. */
export function VideoStatusBadge({ status }: { status: MovieSummary['videoStatus'] }) {
  const availability = videoAvailability(status);
  const tone = availability.canWatch ? 'success' : availability.label === vi.catalog.processing ? 'warning' : 'neutral';
  return <StatusBadge tone={tone}>{availability.label}</StatusBadge>;
}

/** Render only inside an admin-only view; catalogue status is not viewer-facing metadata. */
export function MovieStatusBadge({ status }: { status: MovieSummary['status'] }) {
  return <StatusBadge>{movieStatusLabels[status]}</StatusBadge>;
}
