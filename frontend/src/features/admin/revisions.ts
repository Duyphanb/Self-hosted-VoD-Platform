import { ApiRequestError, AuthenticationSupersededError } from '../../lib/api/client';

const largest = '9223372036854775807';

export function revision(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value) || value.length > largest.length
    || (value.length === largest.length && value > largest)) {
    throw new Error('Invalid catalog revision');
  }
  return value;
}

export function uncertain(error: unknown) {
  return !(error instanceof AuthenticationSupersededError)
    && (!(error instanceof ApiRequestError) || error.status >= 500 || error.status === 408);
}

export function conflict(error: unknown) {
  return error instanceof ApiRequestError && error.status === 409
    && ['CATALOG_VERSION_CONFLICT', 'FRANCHISE_ORDER_CONFLICT', 'EPISODE_ORDER_CONFLICT',
      'EDITORIAL_REVISION_CONFLICT'].includes(error.apiError?.code ?? '');
}
