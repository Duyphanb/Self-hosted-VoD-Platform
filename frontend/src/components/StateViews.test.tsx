import { vietnameseStrings as strings } from '../strings/vi';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../lib/api/client';
import { EmptyState, ErrorState, LoadingState } from './StateViews';

describe('LoadingState', () => {
  it('announces the label next to a static indicator when there is no skeleton', () => {
    render(<LoadingState label={strings.auth.checking} />);

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(strings.auth.checking);
    const indicator = status.querySelector('[aria-hidden="true"]');
    expect(indicator).toHaveClass('border-t-accent');
    expect(indicator).not.toHaveClass('animate-spin');
  });

  it('keeps the label in the status and hides the skeleton from assistive technology', () => {
    render(
      <LoadingState label={strings.catalog.loadingTitles}>
        <div data-testid="skeleton">placeholder card</div>
      </LoadingState>
    );

    const status = screen.getByRole('status');
    expect(within(status).getByText(strings.catalog.loadingTitles)).toHaveClass('sr-only');
    expect(screen.getByTestId('skeleton').parentElement).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('skeleton').closest('[role="status"]')).toBe(status);
  });
});

describe('EmptyState', () => {
  it('renders an h2 title, the description and the actions', () => {
    render(
      <EmptyState description="Try another genre." title="No movies match">
        <button type="button">{strings.catalog.clearFilters}</button>
      </EmptyState>
    );

    expect(screen.getByRole('heading', { level: 2, name: 'No movies match' })).toBeInTheDocument();
    expect(screen.getByText('Try another genre.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: strings.catalog.clearFilters })).toBeInTheDocument();
  });

  it('renders an h1 title when it is the whole page', () => {
    render(<EmptyState headingLevel={1} title={strings.catalog.titleMissing} />);

    expect(screen.getByRole('heading', { level: 1, name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
  });
});

describe('ErrorState', () => {
  const apiError = (requestId?: string | null, code = 'UPSTREAM_UNAVAILABLE') => new ApiRequestError(503, {
    timestamp: '2026-10-28T00:00:00Z',
    status: 503,
    code,
    message: 'The catalog is temporarily unavailable.',
    ...(requestId === undefined ? {} : { requestId })
  });

  it('shows the Vietnamese code message and request id in an alert', () => {
    render(<ErrorState error={apiError('req-7f3a')} title={strings.catalog.titlesLoadFailed} />);

    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('heading', { level: 2, name: strings.catalog.titlesLoadFailed })).toBeInTheDocument();
    expect(alert).toHaveTextContent(strings.errors.byCode.UPSTREAM_UNAVAILABLE);
    expect(alert).toHaveTextContent(strings.common.requestIdText('req-7f3a'));
    expect(alert).not.toHaveTextContent('The catalog is temporarily unavailable.');
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([undefined, null, ''])('leaves out the request id when it is %j', (requestId) => {
    render(<ErrorState error={apiError(requestId)} title={strings.catalog.titlesLoadFailed} />);

    expect(screen.getByRole('alert')).not.toHaveTextContent(strings.common.requestId);
  });

  it('shows the Vietnamese fallback and request id for an unknown API code', () => {
    render(<ErrorState error={apiError('req-unknown', 'SERVICE_UNAVAILABLE')} title={strings.catalog.titlesLoadFailed} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(strings.errors.fallback);
    expect(alert).toHaveTextContent(strings.common.requestIdText('req-unknown'));
    expect(alert).not.toHaveTextContent('The catalog is temporarily unavailable.');
  });

  it('shows a generic message for a failure that is not an API error', () => {
    render(<ErrorState error={new TypeError('Failed to fetch')} title={strings.catalog.titlesLoadFailed} />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      strings.common.unreachable
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('Failed to fetch');
  });

  it('retries on request and disables Retry while retrying', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<ErrorState error={apiError()} onRetry={onRetry} title="Failed" />);

    fireEvent.click(screen.getByRole('button', { name: strings.common.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<ErrorState error={apiError()} isRetrying onRetry={onRetry} title="Failed" />);

    const button = screen.getByRole('button', { name: strings.common.retrying });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders an h1 title when it is the whole page', () => {
    render(<ErrorState error={apiError()} headingLevel={1} title={strings.catalog.titleLoadFailed} />);

    expect(screen.getByRole('heading', { level: 1, name: strings.catalog.titleLoadFailed })).toBeInTheDocument();
  });
});
