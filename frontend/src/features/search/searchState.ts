import { withList } from '../library/listApi';
import { applied } from './viewer';

export function searchLocation(pathname: string, hash: string, query: string, keyword: string) {
  const path = pathname.toLowerCase().replace(/\/$/, '');
  const params = applied(path === '/search' ? hash.slice(1) : '', true);
  if (path === '/titles' || path === '/library' || path.startsWith('/titles/')) {
    withList(params, new URLSearchParams(query), path === '/library');
  }
  params.set('q', keyword);
  params.set('page', '1');
  return { pathname: '/search', hash: '#' + params, search: '' };
}
