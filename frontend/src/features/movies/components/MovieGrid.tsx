import type { MovieSummary } from '../moviesApi';
import { MovieCard } from './MovieCard';

/** The columns of every movie grid: 2 on phones, then 3 at sm, 4 at md and 5 at lg, 6 at xl. */
export const movieGridClass = 'grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6';
const SKELETON_CARD_COUNT = 24;

export function MovieGrid({ movies }: { movies: MovieSummary[] }) {
  return (
    <ul className={movieGridClass}>
      {movies.map((movie) => (
        <li key={movie.id}>
          <MovieCard movie={movie} />
        </li>
      ))}
    </ul>
  );
}

/** Card-shaped placeholders; wrap in `LoadingState`, which hides them and announces the status. */
export function MovieGridSkeleton() {
  return (
    <div className={movieGridClass}>
      {Array.from({ length: SKELETON_CARD_COUNT }, (_, index) => (
        <div
          className="animate-pulse overflow-hidden rounded-lg border border-slate-800 bg-slate-900 motion-reduce:animate-none"
          key={index}
        >
          <div className="aspect-[2/3] bg-slate-800" />
          <div className="grid gap-2 p-3">
            <div className="h-3 w-3/4 rounded bg-slate-800" />
            <div className="h-3 w-1/3 rounded bg-slate-800" />
          </div>
        </div>
      ))}
    </div>
  );
}
