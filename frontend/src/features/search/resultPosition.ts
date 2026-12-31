import { createContext } from 'react';
import { matchPath, useLocation } from 'react-router-dom';
import { withList } from '../library/listApi';

// The browser keeps the Search fragment. Only remember where the last card was, in this tab.
export interface Position {
  key: string;
  generation?: number;
  id: string;
  top: number;
}

export const ResultPosition = createContext<{
  position?: Position;
  remember: (position: Position) => void;
}>({ remember: () => {} });

export function useTitleDestination(id: string) {
  const location = useLocation();
  const isSearch = !!matchPath('/search', location.pathname);
  const params = new URLSearchParams(isSearch ? location.hash.slice(1) : location.search);
  const search = withList(new URLSearchParams(), params, !!matchPath('/library', location.pathname)).toString();
  const state = matchPath('/titles', location.pathname) ? { browseSearch: location.search, resultsKey: location.key }
    : isSearch ? { resultsKey: location.key } : undefined;
  return { to: { pathname: '/titles/' + encodeURIComponent(id), search }, state, isSearch };
}
