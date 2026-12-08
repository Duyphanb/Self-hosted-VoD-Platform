import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';

export function createTestQueryClient(staleTime?: number): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, ...(staleTime === undefined ? {} : { staleTime }) } }
  });
}

export function renderWithQueryClient(element: ReactNode, queryClient = createTestQueryClient()) {
  return {
    ...render(<QueryClientProvider client={queryClient}>{element}</QueryClientProvider>),
    queryClient
  };
}

export function renderWithMemoryRouter(
  element: ReactNode,
  router: Omit<ComponentProps<typeof MemoryRouter>, 'children'> = {},
  queryClient = createTestQueryClient()
) {
  return {
    ...render(
      <MemoryRouter {...router}>
        <QueryClientProvider client={queryClient}>{element}</QueryClientProvider>
      </MemoryRouter>
    ),
    queryClient
  };
}
