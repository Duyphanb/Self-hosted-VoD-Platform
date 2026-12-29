import { isCanonicalUuid } from '../../lib/uuid';

const ADMIN_MOVIES_PATH = '/admin/titles';

/** Only a local admin list URL may be carried back from an edit/create form. */
export function getAdminMoviesReturnTo(state: unknown): string {
  if (!state || typeof state !== 'object' || !('returnTo' in state) || typeof state.returnTo !== 'string') return ADMIN_MOVIES_PATH;
  return /^\/admin\/titles(?:\?[^#]*)?$/.test(state.returnTo) && !/\p{Cc}/u.test(state.returnTo)
    ? state.returnTo : ADMIN_MOVIES_PATH;
}

/** Keep the source list through nested pages. A series is a valid origin only for its own title. */
export function adminTitleNavigation(state: unknown, franchiseId?: string) {
  const returnTo = getAdminMoviesReturnTo(state);
  const series = state && typeof state === 'object' && 'series' in state && isCanonicalUuid(franchiseId)
    && state.series === franchiseId ? franchiseId : undefined;
  return { origin: { returnTo, series }, back: series ? '/admin/franchises/' + series : returnTo };
}
