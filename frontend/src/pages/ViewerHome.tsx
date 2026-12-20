import { TitleRail } from '../components/TitleRail';
import { HomeAvailability } from '../features/movies/components/HomeAvailability';
import { DiscoveryShelf } from '../features/movies/components/DiscoveryShelf';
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
const rows = [Watching, DiscoveryShelf, HomeAvailability];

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
    // Keep the skeleton's space through failure and retry. Longer errors can still expand.
    return <div className="grid min-h-64 grid-cols-1 items-center">
      <ErrorState title={strings.viewer.cwFailed} error={error}
        isRetrying={isFetching} onRetry={() => void refetch()} />
    </div>;
  }
  if (!data) return <LoadingState label={strings.progress.loading}>
    <div className="h-64 rounded-panel bg-surface" />
  </LoadingState>;
  if (!data.length) return null;
  return (
    <TitleRail label={strings.viewer.watching} action={
      <Link className="text-accent" to="/library?tab=resume">{strings.viewer.allTitles}</Link>
    }>
      {data.map(item => <li className="relative grid min-w-0 content-start snap-start gap-2" key={item.movie.id}>
        <ContinueWatchingCard item={item} />
        <More card="movie" label={item.movie.title}>
          <Link to={`/titles/${item.movie.id}`}>{strings.viewer.detail}</Link>
          <Action label={strings.library.hide} change={{ feedback: strings.library.hidden,
            path: `/me/continue-watching/${item.movie.id}/hidden`, method: 'PUT' }} />
        </More>
      </li>)}
    </TitleRail>
  );
}
