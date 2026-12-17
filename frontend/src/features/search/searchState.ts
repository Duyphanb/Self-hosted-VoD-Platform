import { withList } from '../library/listApi';
import { applied } from './viewer';

export function searchLocation(pathname: string, hash: string, query: string, keyword: string) {
  const path = pathname.toLowerCase().replace(/\/$/, '');
  const params = applied(path === '/search' ? hash.slice(1) : '', true);
  if (path === '/titles') withList(params, new URLSearchParams(query).get('list'));
  params.set('q', keyword);
  params.set('page', '1');
  return { pathname: '/search', hash: '#' + params, search: '' };
}
