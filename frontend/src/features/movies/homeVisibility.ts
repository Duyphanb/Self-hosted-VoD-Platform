import { createContext } from 'react';

// A denial for one title covers every projection of it during this authenticated Home visit.
export const HomeVisibility = createContext<{
  withdrawn: ReadonlySet<string>;
  withdraw: (id: string) => void;
}>({ withdrawn: new Set(), withdraw: () => undefined });
