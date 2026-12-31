import { useContext } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError, AuthenticationSupersededError } from '../../lib/api/client';
import { isCanonicalUuid } from '../../lib/uuid';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { decodeMovieSummary } from '../movies/moviesApi';
import { LibraryFeedback } from './libraryApi';

const root = '/me/lists';
const t = strings.lists;
export const overview = '/library?tab=lists';
export const listPath = (id: string) => overview + '&list=' + id;

// Browse/Search are one-based. The private list keeps its own zero-based page.
export function listPage(value: string | null) {
  const page = Number(value);
  return Number.isInteger(page) && page >= 0 && page <= 41 ? page : 0;
}

export function withList(params: URLSearchParams, source: URLSearchParams, library = false) {
  const id = source.get('list');
  if (isCanonicalUuid(id)) {
    params.set('list', id);
    const page = listPage(source.get(library ? 'page' : 'listPage'));
    if (page) params.set('listPage', String(page));
  }
  return params;
}

function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid custom list response');
}

function decodeList(data: unknown, membership: boolean) {
  valid(data && typeof data === 'object');
  const { id, name, itemCount, containsTitle, updatedAt } = data as Record<string, unknown>;
  valid(isCanonicalUuid(id) && typeof name === 'string' && name.length > 0
    && typeof itemCount === 'number' && Number.isInteger(itemCount) && itemCount >= 0 && itemCount <= 1000
    && (membership ? typeof containsTitle === 'boolean' : containsTitle === null));
  return { id, name, itemCount, updatedAt: typeof updatedAt === 'string' ? updatedAt : null,
    checked: containsTitle === true };
}

export type PersonalList = ReturnType<typeof decodeList>;

export function useLists(titleId?: string) {
  const api = useApiClient();
  const { userId, generation } = api.getAuthenticationSnapshot() ?? {};
  return useQuery({
    queryKey: [root, titleId ?? null, userId, generation],
    gcTime: 0,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      const identity = api.getAuthenticationSnapshot();
      if (!identity || userId !== identity.userId || generation !== identity.generation) {
        throw new AuthenticationSupersededError();
      }
      const data = await api.request(root + (titleId ? '?titleId=' + titleId : ''), {
        authenticated: true, signal, identity
      });
      valid(Array.isArray(data) && data.length <= 50);
      return data.map(row => decodeList(row, !!titleId));
    }
  });
}

export function useItems(id: string, page: number) {
  const api = useApiClient();
  const { userId, generation } = api.getAuthenticationSnapshot() ?? {};
  return useQuery({
    queryKey: [root, id, page, userId, generation],
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const identity = api.getAuthenticationSnapshot();
      if (!identity || identity.userId !== userId || identity.generation !== generation) {
        throw new AuthenticationSupersededError();
      }
      valid(isCanonicalUuid(id));
      const path = root + '/' + id + '/items?page=' + page + '&size=24';
      const data = await api.request<{ list: unknown; items: { title: unknown }[];
        page: { size: number; page: number; totalElements: number; totalPages: number } }>(
        path, { authenticated: true, signal, identity });
      const list = decodeList(data.list, false);
      const pages = Math.ceil(list.itemCount / 24);
      valid(list.id === id && data.page.size === 24 && data.page.page === page
        && data.page.totalElements === list.itemCount && data.page.totalPages === pages
        && data.items.length === Math.max(0, Math.min(24, list.itemCount - page * 24)));
      const movies = data.items.map(item => {
        const movie = decodeMovieSummary(item.title);
        valid(movie);
        return movie;
      });
      return { list, movies, pages };
    }
  });
}

type Edit = { method: 'POST' | 'PUT' | 'DELETE'; id?: string; titleId?: string; name?: string };

export function listError(error: unknown, item = false) {
  const code = error instanceof ApiRequestError && error.apiError?.code;
  if (code === 'LIST_NAME_TAKEN') return t.duplicate;
  if (code === 'LIST_LIMIT_REACHED') return item ? t.full : t.limit;
  if (code === 'VALIDATION_ERROR') return t.invalid;
  if (code === 'LIST_NOT_FOUND' || code === 'TITLE_NOT_FOUND') return t.gone;
  return t.unknown;
}

export function useListEdit() {
  const api = useApiClient();
  const cache = useQueryClient();
  const announce = useContext(LibraryFeedback);
  const { userId: owner, generation } = api.getAuthenticationSnapshot() ?? {};
  return useMutation({
    retry: false,
    onMutate: () => announce?.(''),
    // Refresh can unmount the row even when DELETE was rejected (e.g. an archived title).
    // Hook callbacks survive that unmount. Only the write result can confirm removal.
    onSettled: (_, error, change) => {
      const now = api.getAuthenticationSnapshot();
      if (change.method !== 'DELETE' || !now || now.userId !== owner || now.generation !== generation) return;
      announce?.(error ? listError(error, !!change.titleId) : t.updated);
    },
    mutationFn: async ({ method, id, titleId, name }: Edit) => {
      const identity = api.getAuthenticationSnapshot();
      if (!identity || identity.userId !== owner || identity.generation !== generation) {
        throw new AuthenticationSupersededError();
      }
      const path = root + (id ? '/' + id : '') + (titleId ? '/items/' + titleId : '');
      let deleted = false;
      try {
        await api.request(path, { method, json: name ? { name } : undefined, authenticated: true, identity });
        deleted = method === 'DELETE' && !titleId;
      } catch (error) {
        if (method !== 'DELETE' || titleId || !(error instanceof ApiRequestError)
          || error.apiError?.code !== 'LIST_NOT_FOUND') throw error;
        deleted = true;
      } finally {
        // Even a lost response can mean the server committed the change.
        const current = () => {
          const now = api.getAuthenticationSnapshot();
          return now?.userId === identity.userId && now.generation === identity.generation;
        };
        if (current()) {
          await cache.cancelQueries({ queryKey: [root] });
          if (current()) {
            // A confirmed list deletion navigates away from its now-missing detail.
            cache.removeQueries({ queryKey: [root], type: 'inactive' });
            await cache.invalidateQueries({ queryKey: [root], refetchType: 'none' });
            if (current()) await cache.refetchQueries({ queryKey: [root], type: 'active',
              predicate: query => !deleted || query.queryKey[1] !== id });
          }
        }
      }
    }
  });
}
