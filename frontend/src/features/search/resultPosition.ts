import { matchPath, useLocation } from 'react-router-dom';
import { isCanonicalUuid } from '../../lib/uuid';
import { withList } from '../library/listApi';

// The search term stays in the fragment. Each history entry remembers just its own selection.
export interface Position {
  key: string;
  userId: string;
  generation: number;
  id: string;
  top: number;
}

export function resultPosition(value: Position | undefined, userId?: string, generation?: number) {
  if (value && userId && value.userId === userId && generation !== undefined && value.generation === generation &&
    typeof value.key === 'string' && typeof value.id === 'string' && isCanonicalUuid(value.id)
    && Number.isFinite(value.top)) return value;
}

export function rememberResult(position: Position) {
  // Preserve the router's key, index and user state. Do not create another Back step.
  try {
    window.history.replaceState({ ...window.history.state, yuumeResult: position }, '');
  } catch {
    // Navigation still works if the browser refuses to update this entry.
  }
}

export function useTitleDestination(id: string) {
  const location = useLocation();
  const isSearch = !!matchPath('/search', location.pathname);
  const params = new URLSearchParams(isSearch ? location.hash.slice(1) : location.search);
  const search = withList(new URLSearchParams(), params, !!matchPath('/library', location.pathname)).toString();
  return { to: { pathname: '/titles/' + encodeURIComponent(id), search }, isSearch };
}
