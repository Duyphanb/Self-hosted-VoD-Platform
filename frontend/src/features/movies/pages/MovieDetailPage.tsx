import { vietnameseStrings as strings } from '../../../strings/vi';
import { type ReactNode, useRef } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { secondaryButtonClass } from '../../../components/buttonStyles';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { withList } from '../../library/listApi';
import { MovieDetails } from '../components/MovieDetails';
import { useMovieDetail } from '../movieQueries';

export function MovieDetailPage() {
  const [params] = useSearchParams();
  const context = withList(new URLSearchParams(), params.get('list')).toString();
  const browse = context ? '/titles?' + context : '/titles';
  const movieId = (useParams().movieId ?? '').toLowerCase();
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
      <NotFoundPage
        description={strings.catalog.titleMissingDescription}
        link={{ to: browse, label: strings.catalog.backToTitles }}
        title={strings.catalog.titleMissing}
      />
    );
  } else {
    content = (
      <>
        <Link className={`${secondaryButtonClass} justify-self-start`} to={browse}>{strings.catalog.backToTitles}</Link>
        {failed ? (
          <ErrorState
            error={error}
            headingLevel={1}
            isRetrying={isFetching}
            onRetry={retry}
            title={strings.catalog.titleLoadFailed}
          />
        ) : data ? (
          <MovieDetails movie={data} />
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
    <div aria-label={strings.catalog.details} className="grid gap-6" ref={pageRef} role="region" tabIndex={-1}>
      {content}
    </div>
  );
}

function MovieDetailSkeleton() {
  return (
    <div className="grid gap-6 motion-safe:animate-pulse p-5 md:grid-cols-[180px_minmax(0,1fr)]">
      <div className="aspect-[2/3] w-32 rounded-lg bg-slate-800 md:w-full" />
      <div className="space-y-5">
        <div className="h-9 w-3/4 rounded bg-slate-800" />
        <div className="h-5 w-1/2 rounded bg-slate-800" />
        <div className="h-9 w-28 rounded bg-slate-800" />
        <div className="h-32 rounded bg-slate-800" />
      </div>
    </div>
  );
}
