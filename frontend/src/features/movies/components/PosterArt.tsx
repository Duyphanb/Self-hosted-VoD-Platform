import { createContext, useContext, type PropsWithChildren } from 'react';
import { ProtectedImage } from './ProtectedImage';
import { vietnameseStrings as strings } from '../../../strings/vi';
import type { MovieSummary } from '../moviesApi';

const DeferPoster = createContext(false);

// While Home resolves its first backdrop, render usable cards with their generated art.
export function PosterLoading({ defer, children }: PropsWithChildren<{ defer: boolean }>) {
  return <DeferPoster.Provider value={defer}>{children}</DeferPoster.Provider>;
}

// The light endpoint of every gradient preserves white text contrast (PosterArt.test.tsx).
const POSTER_GRADIENTS = [
  'from-pink-700 to-zinc-950', 'from-pink-800 to-zinc-950',
  'from-rose-700 to-zinc-950', 'from-fuchsia-700 to-zinc-950',
  'from-fuchsia-800 to-zinc-950', 'from-purple-700 to-zinc-950',
  'from-violet-700 to-zinc-950', 'from-zinc-600 to-zinc-950'
] as const;

interface PosterArtProps {
  movie: Pick<MovieSummary, 'id' | 'title' | 'genres' | 'releaseYear' | 'posterImage'>;
  className?: string;
  showTitle?: boolean;
}

/**
 * Generated 2:3 poster. `posterUrl` has no delivery path yet, so it is never loaded. The gradient
 * follows from the movie id, so a movie keeps its colours everywhere. Hidden from assistive
 * technology because the title is always rendered as text next to it.
 */
export function PosterArt({ movie, className = '', showTitle = true }: PosterArtProps) {
  const defer = useContext(DeferPoster);
  const firstGenre = movie.genres[0];
  return (
    <div
      aria-hidden="true"
      className={`relative flex aspect-[2/3] w-full flex-col justify-between overflow-hidden bg-gradient-to-br p-3 ${posterGradient(movie.id)} ${className}`}
    >
      <span className="truncate text-xs font-medium uppercase tracking-wide text-white">
        {firstGenre ?? ''}
      </span>
      {showTitle && <span className="line-clamp-5 break-words text-lg font-semibold leading-tight text-white">
        {movie.title}
      </span>}
      <span className="text-xs font-medium text-white">
        {movie.releaseYear === null ? '' : strings.common.formatYear(movie.releaseYear)}
      </span>
      {!defer && movie.posterImage && <ProtectedImage art={movie.posterImage} />}
    </div>
  );
}

function posterGradient(id: string): string {
  return POSTER_GRADIENTS[fnv1a(id) % POSTER_GRADIENTS.length];
}

// 32-bit FNV-1a: a stable, well-spread hash of the id string.
function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
