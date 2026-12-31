import { createContext } from 'react';

// A display preference for this tab only. Never persist viewing or account data.
export const HomeHover = createContext({ enabled: true, toggle: () => {} });
