import { vietnameseStrings as strings } from '../strings/vi';
import type { PropsWithChildren, ReactNode } from 'react';
import { errorDetails } from '../lib/api/errorDetails';
import { Button } from './Button';

interface LoadingStateProps {
  label: string;
  /** Skeleton of the content being loaded; a spinner is shown without one. */
  children?: ReactNode;
}

/** Announces `label` as a status; the skeleton itself is hidden from assistive technology. */
export function LoadingState({ label, children }: LoadingStateProps) {
  if (!children) {
    return (
      <div className="flex min-h-48 items-center justify-center" role="status">
        <span className="inline-flex items-center gap-3 text-sm text-text-muted">
          <span
            aria-hidden="true"
            className="h-4 w-4 rounded-full border-2 border-slate-600 border-t-accent"
          />
          {label}
        </span>
      </div>
    );
  }
  return (
    <div role="status">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

/**
 * Level of a state view's title: 2 below a page's own `h1` (the default), or 1 when the state view is
 * the whole page, such as a detail page that has no title of its own before its data loads.
 */
export type StateHeadingLevel = 1 | 2;

interface EmptyStateProps extends PropsWithChildren {
  title: string;
  description?: string;
  headingLevel?: StateHeadingLevel;
}

/** Message for a result with nothing to show; `children` holds the follow-up actions. */
export function EmptyState({ title, description, headingLevel = 2, children }: EmptyStateProps) {
  return (
    <div className="rounded-panel border border-dashed border-line bg-surface px-6 py-12 text-center">
      <StateHeading className="text-lg font-semibold text-text" level={headingLevel}>{title}</StateHeading>
      {description ? <p className="mt-2 text-sm text-text-muted">{description}</p> : null}
      {children ? <div className="mt-6 flex flex-wrap justify-center gap-3">{children}</div> : null}
    </div>
  );
}

interface ErrorStateProps {
  title: string;
  error: unknown;
  onRetry?: () => void;
  isRetrying?: boolean;
  headingLevel?: StateHeadingLevel;
}

/** Failed request: the server message, its request id when present, and an optional Retry. */
export function ErrorState({ title, error, onRetry, isRetrying = false, headingLevel = 2 }: ErrorStateProps) {
  const { message, requestId } = errorDetails(error);
  return (
    <div className="rounded-panel border border-danger bg-raised p-6" role="alert">
      <StateHeading className="text-lg font-semibold text-danger" level={headingLevel}>{title}</StateHeading>
      <p className="mt-2 text-sm text-text">{message}</p>
      {requestId ? (
        <p className="mt-2 text-xs text-text">
          {strings.common.requestId} <span className="break-all font-mono">{requestId}</span>
        </p>
      ) : null}
      {onRetry ? (
        <Button
          variant="secondary"
          className="mt-4"
          disabled={isRetrying}
          onClick={onRetry}
          type="button"
        >
          {isRetrying ? strings.common.retrying : strings.common.retry}
        </Button>
      ) : null}
    </div>
  );
}

interface StateHeadingProps {
  level: StateHeadingLevel;
  className: string;
  children: ReactNode;
}

function StateHeading({ level, className, children }: StateHeadingProps) {
  return level === 1
    ? <h1 className={className}>{children}</h1>
    : <h2 className={className}>{children}</h2>;
}
