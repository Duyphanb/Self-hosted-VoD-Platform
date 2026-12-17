import { Action } from '../features/library/Controls';
import { More } from '../features/library/More';
import { Link } from 'react-router-dom';
import { LinkButton } from '../components/Button';
import { ErrorState, LoadingState } from '../components/StateViews';
import { ContinueWatchingCard } from '../features/progress/components/ContinueWatchingCard';
import { useContinueWatching } from '../features/progress/continueWatchingQueries';
import { AuthenticationSupersededError } from '../lib/api/client';
import { vietnameseStrings as strings } from '../strings/vi';

// ADR-015 D14. Only register shelves with a served eligibility contract.
const rows = [Watching];

export function ViewerHome() {
  return <div className="grid min-w-0 grid-cols-1 gap-8">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-semibold" tabIndex={-1}>{strings.layout.home}</h1>
      <LinkButton to="/titles">{strings.viewer.browse}</LinkButton>
    </div>
    {rows.map(Row => <Row key={Row.name} />)}
  </div>;
}

function Watching() {
  const { data, error, refetch, isFetching } = useContinueWatching();
  if (error && !(error instanceof AuthenticationSupersededError)) {
    return <ErrorState title={strings.viewer.cwFailed} error={error}
      isRetrying={isFetching} onRetry={() => void refetch()} />;
  }
  if (!data) return <LoadingState label={strings.progress.loading}>
    <div className="h-64 rounded-panel bg-surface" />
  </LoadingState>;
  if (!data.length) return <p className="text-text-muted">{strings.viewer.cwEmpty}</p>;
  return <section aria-labelledby="watching" className="grid min-w-0 grid-cols-1 gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="watching" className="text-2xl font-semibold">{strings.viewer.watching}</h2>
      <Link className="text-accent" to="/library?tab=resume">{strings.viewer.allTitles}</Link>
    </div>
    <ul className="flex snap-x gap-4 overflow-x-auto p-2" onKeyDown={event => {
      const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>('li > a'));
      const current = links.indexOf(event.target as HTMLAnchorElement);
      const steps: Record<string, number> = { ArrowLeft: current - 1, ArrowRight: current + 1,
        Home: 0, End: links.length - 1 };
      if (current >= 0 && links[steps[event.key]]) {
        event.preventDefault();
        links[steps[event.key]].focus();
      }
    }}>
      {data.map(item => <li className="relative grid w-44 shrink-0 snap-start gap-2 lg:w-52" key={item.movie.id}>
        <ContinueWatchingCard item={item} />
        <More card="movie" label={item.movie.title}>
          <Link to={`/titles/${item.movie.id}`}>{strings.viewer.detail}</Link>
          <Action label={strings.library.hide} change={{ feedback: strings.library.hidden,
            path: `/me/continue-watching/${item.movie.id}/hidden`, method: 'PUT' }} />
        </More>
      </li>)}
    </ul>
  </section>;
}
