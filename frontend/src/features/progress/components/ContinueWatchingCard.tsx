import { vietnameseStrings as strings } from '../../../strings/vi';
import { Link } from 'react-router-dom';
import { movieCardClass } from '../../movies/components/MovieCard';
import { PosterArt } from '../../movies/components/PosterArt';
import type { PlaybackProgress } from '../../movies/moviesApi';
import type { ContinueWatchingItem } from '../continueWatchingApi';
import { formatPlaybackPosition, formatTimeLeft } from '../playbackTime';

interface ResumeDetails {
  /** Where playback resumes, as a player's clock shows it. */
  position: string;
  /** Null when the duration is unknown, or when nothing is left. */
  timeLeft: string | null;
  /** Share of the video watched, 0-100, unrounded; null when the duration is unknown. */
  percentWatched: number | null;
}

/**
 * One link to the watch page, which resumes at the saved position. It holds the poster with a bar of
 * the share watched, the title, the resume position and the time left, all as plain text with nothing
 * interactive inside. The bar is hidden from assistive technology because the text says the same.
 */
export function ContinueWatchingCard({ item, home }: { item: ContinueWatchingItem; home?: boolean }) {
  const { movie, episode, progress } = item;
  const resume = progress ? resumeDetails(progress) : null;
  if (home) {
    const label = item.kind === 'NEXT_EPISODE'
      ? strings.progress.nextEpisode + ' ' + episode.displayLabel
      : movie.contentType !== 'MOVIE' ? strings.library.episode(episode.displayLabel) : null;
    return <Link className="home-resume grid min-w-0 rounded-lg hover:text-accent" to={`/watch/${episode.id}`}>
      <div className="resume-background relative aspect-video overflow-hidden rounded-lg">
        {/* ADR-020 D2/D3: this row projects a title poster, without a frame or backdrop. */}
        <PosterArt movie={movie} showTitle={false} className="resume-art" />
        <span className="resume-play" aria-hidden="true">▶</span>
        {resume?.timeLeft && <span className="resume-left">{resume.timeLeft}</span>}
        {resume?.percentWatched != null && <div aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-1 bg-white/40">
          <div className="h-full bg-accent" style={{ width: `${resume.percentWatched}%` }} />
        </div>}
      </div>
      <strong className="mt-1 truncate" title={movie.title}>{movie.title}</strong>
      <span className="line-clamp-2 text-sm text-text-muted [overflow-wrap:anywhere]">
        {[movie.partLabel, label, resume && strings.progress.resumeAt(resume.position)].filter(Boolean).join(' · ')}
      </span>
    </Link>;
  }
  return (
    <Link className={movieCardClass} to={`/watch/${episode.id}`}>
      <div className="relative">
        <PosterArt movie={movie} showTitle={false} />
        {resume?.percentWatched == null ? null : (
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-2 rounded-full border border-track-outline bg-progress-track"
          >
            <div className="h-full rounded-full bg-accent" style={{ width: `${resume.percentWatched}%` }} />
          </div>
        )}
      </div>
      <div className="grid gap-1 p-3">
        <h2 className="line-clamp-2 text-sm font-semibold leading-5 text-white [overflow-wrap:anywhere]">
          {movie.title}
        </h2>
        {item.kind === 'NEXT_EPISODE'
          ? <p className="text-xs text-slate-300">{strings.progress.nextEpisode} {episode.displayLabel}</p>
          : <p className="text-xs text-slate-300">{strings.progress.resumeAt(resume?.position ?? '')}</p>}
        {resume?.timeLeft ? <p className="text-xs text-slate-400">{resume.timeLeft}</p> : null}
      </div>
    </Link>
  );
}

function resumeDetails(progress: PlaybackProgress): ResumeDetails {
  const duration = progress.durationSeconds;
  if (duration === null || duration <= 0) {
    return {
      position: formatPlaybackPosition(progress.currentSeconds),
      timeLeft: null,
      percentWatched: null
    };
  }
  // The server already clamps the position to the duration (ADR-011 D11); clamping here keeps the bar inside.
  const position = Math.min(progress.currentSeconds, duration);
  const remaining = duration - position;
  return {
    position: formatPlaybackPosition(position),
    timeLeft: remaining > 0 ? formatTimeLeft(remaining) : null,
    // Unrounded, so any progress shows and only the end fills the bar.
    percentWatched: (position / duration) * 100
  };
}
