import type { ReactNode } from 'react';
import { createBrowserRouter, type RouteObject } from 'react-router-dom';
import { AppProviders } from './AppProviders';
import { AppRoutes } from './AppRoutes';

/** Production and memory-router integration tests share the complete provider/route composition. */
export function createAppRoutes(extraContent?: ReactNode): RouteObject[] {
  return [{ path: '*', element: <AppProviders>{extraContent}<AppRoutes /></AppProviders> }];
}

export function createAppBrowserRouter(): ReturnType<typeof createBrowserRouter> {
  return createBrowserRouter(createAppRoutes());
}
