import { createContext } from 'react';
import { ApiRequestError } from '../../lib/api/client';

export function titleAccessDenied(error: unknown) {
  return error instanceof ApiRequestError && (error.status === 403 || error.status === 404);
}

// A denial covers every card for that title during the current authenticated page visit.
export const HomeVisibility = createContext<{
  withdrawn: ReadonlySet<string>;
  withdraw: (id: string) => void;
}>({ withdrawn: new Set(), withdraw: () => undefined });
