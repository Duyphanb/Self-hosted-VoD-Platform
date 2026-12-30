import { createContext } from 'react';
import { ApiRequestError } from '../../lib/api/client';

export function titleAccessDenied(error: unknown) {
  return error instanceof ApiRequestError && (error.status === 403 || error.status === 404);
}

// A denial for one title covers every projection of it during this authenticated Home visit.
export const HomeVisibility = createContext<{
  withdrawn: ReadonlySet<string>;
  withdraw: (id: string) => void;
}>({ withdrawn: new Set(), withdraw: () => undefined });
