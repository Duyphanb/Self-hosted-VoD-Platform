import { vietnameseStrings as strings } from '../../../strings/vi';
import { type ReactNode, useContext, useRef } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ResultPosition } from '../../search/resultPosition';
import { CardVisit } from '../components/CardVisit';
import { useAuth } from '../../auth/AuthContext';
import type { MovieDetail } from '../moviesApi';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { withList } from '../../library/listApi';
import { MovieDetails } from '../components/MovieDetails';
import { useMovieDetail } from '../movieQueries';

export function MovieDetailPage() {
  const { state } = useLocation();
  const { generation, user } = useAuth();
  const { position } = useContext(ResultPosition);
  const search = state?.browseSearch;
  const fromBrowse = typeof search === 'string' && (search === '' || search.startsWith('?'));
  const [params] = useSearchParams();
  const context = withList(new URLSearchParams(), params.get('list')).toString();
  const browse = fromBrowse ? '/titles' + search : context ? '/titles?' + context : '/titles';
  const movieId = (useParams().movieId ?? '').toLowerCase();
  const source = position && position.key === state?.resultsKey && position.generation === generation
    && position.id === movieId ? position.key : undefined;
  const { data, error, isError, isFetching, refetch } = useMovieDetail(movieId);
  const pageRef = useRef<HTMLDivElement>(null);
  const failed = isError && !(error instanceof AuthenticationSupersededError);
  const notFound = !isCanonicalUuid(movieId)
    || (failed && error instanceof ApiRequestError && (error.status === 400 || error.status === 404));

  const retry = () => {
    // The Retry button can disappear while loading. Keep keyboard focus on the stable page region.
    pageRef.current?.focus({ preventScroll: true });
    void refetch();
  };

  let content: ReactNode;
  if (notFound) {
    content = (
      <>
        {source && !fromBrowse && <ReturnToSearch />}
        <NotFoundPage
          description={strings.catalog.titleMissingDescription}
          link={{ to: browse, label: strings.catalog.backToTitles }}
          title={strings.catalog.titleMissing}
        />
      </>
    );
  } else {
    content = (
      <>
        <Breadcrumb movie={failed ? undefined : data} fallback={browse} fromBrowse={fromBrowse} source={source} />
        {failed ? (
          <ErrorState
            error={error}
            headingLevel={1}
            isRetrying={isFetching}
            onRetry={retry}
            title={strings.catalog.titleLoadFailed}
          />
        ) : data ? (
          <CardVisit key={user?.id + ':' + generation + ':' + movieId}>
            <MovieDetails movie={data} />
          </CardVisit>
        ) : (
          <>
            <h1 className="text-3xl font-semibold text-white">{strings.catalog.details}</h1>
            <LoadingState label={strings.catalog.loadingTitle}><MovieDetailSkeleton /></LoadingState>
          </>
        )}
      </>
    );
  }

  return (
    <div aria-label={strings.catalog.details} className="grid min-w-0 grid-cols-1 gap-4"
      ref={pageRef} role="region" tabIndex={-1}>
      {content}
    </div>
  );
}

function ReturnToSearch() {
  const navigate = useNavigate();
  return <button type="button" className="min-h-9 justify-self-start hover:text-accent"
    onClick={() => void navigate(-1)}>{strings.search.heading}</button>;
}

function Breadcrumb({ movie, fallback, fromBrowse, source }: {
  movie?: MovieDetail; fallback: string; fromBrowse: boolean; source?: string
}) {
  const params = new URLSearchParams(fallback.split('?')[1]);
  const typed = movie && movie.contentType !== 'UNKNOWN' && !fromBrowse && fallback === '/titles';
  const section = typed ? movie.contentType === 'MOVIE' ? 'movies' : 'series' : params.get('section');
  const label = params.has('anime') ? strings.viewer.anime
    : section === 'series' ? strings.viewer.series : section === 'movies' ? strings.viewer.movies : strings.viewer.browse;
  const to = !typed ? fallback : section === 'movies' ? '/titles?section=movies&type=MOVIE'
    : '/titles?section=series&type=TV_SEASON&type=OVA&type=ONA&type=SPECIAL';
  return <nav aria-label={strings.series.breadcrumb}
    className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-text-muted">
    <Link className="py-1 hover:text-accent" to="/home">{strings.layout.home}</Link>
    <span aria-hidden="true">›</span>
    {source && !fromBrowse ? <ReturnToSearch /> :
      <Link className="py-1 hover:text-accent" to={to} state={source ? { returnKey: source } : undefined}>{label}</Link>}
    {movie && <>
      <span aria-hidden="true">›</span>
      <span aria-current="page" className="max-w-full truncate">{movie.title}</span>
    </>}
  </nav>;
}

function MovieDetailSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-6 motion-safe:animate-pulse p-5 md:grid-cols-[180px_minmax(0,1fr)]">
      <div className="aspect-[2/3] w-32 max-w-full rounded-lg bg-slate-800 md:w-full" />
      <div className="space-y-5">
        <div className="h-9 w-3/4 rounded bg-slate-800" />
        <div className="h-5 w-1/2 rounded bg-slate-800" />
        <div className="h-9 w-28 max-w-full rounded bg-slate-800" />
        <div className="h-32 rounded bg-slate-800" />
      </div>
    </div>
  );
}
