import type { Artwork } from '../artwork';
import { ProtectedImage } from './ProtectedImage';

export function AdminPoster({ movie, size = 'small' }: {
  movie: { id: string; title: string; posterImage?: Artwork | null };
  size?: 'small' | 'large';
}) {
  const art = movie.posterImage;
  const valid = art?.grant.kind === 'poster' && art.grant.ownerId === movie.id
    && art.variants.every(variant => variant.path.startsWith('/admin/'));
  return <span className={'relative grid aspect-[2/3] shrink-0 place-items-center overflow-hidden rounded-lg border '
    + 'border-white/10 bg-gradient-to-br from-rose-950 via-violet-950 to-zinc-900 text-pink-200 '
    + (size === 'small' ? 'w-12' : 'w-16 sm:w-24')} aria-hidden="true">
    <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-1/2">
      <rect x="4" y="6" width="24" height="20" rx="3" />
      <path d="M9 6v20M23 6v20M4 13h5M4 19h5M23 13h5M23 19h5M14 12l6 4-6 4z" />
    </svg>
    {valid && <ProtectedImage art={art} priority="low" />}
  </span>;
}
