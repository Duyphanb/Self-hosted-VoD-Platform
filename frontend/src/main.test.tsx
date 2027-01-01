import { jsonResponse } from './test/http';
import { vietnameseStrings as strings } from './strings/vi';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthSession} from './features/auth/authStorage';
import { installCookieSession as writeAuthSession } from './test/cookieSession';

const entry = vi.hoisted(() => ({
  roots: [] as Array<{ unmount(): void }>,
  routers: [] as Array<ReturnType<typeof import('react-router-dom')['createBrowserRouter']>>
}));

// Wrap the real boot APIs solely to dispose the actual main.tsx app after the test.
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>();
  const createRoot: typeof actual.createRoot = (...args) => {
    const root = actual.createRoot(...args);
    entry.roots.push(root);
    return root;
  };
  return { ...actual, createRoot, default: { createRoot, hydrateRoot: actual.hydrateRoot } };
});
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  const createBrowserRouter: typeof actual.createBrowserRouter = (...args) => {
    const router = actual.createBrowserRouter(...args);
    entry.routers.push(router);
    return router;
  };
  return { ...actual, createBrowserRouter };
});

describe('production main entry', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>';
    window.history.replaceState(null, '', '/admin/titles/new');
    writeAuthSession(createAuthSession({
      user: { id: '3fcf25c2-f096-4462-ae63-4ba4702a9078', email: 'admin@example.com', displayName: 'Admin', roles: ['ROLE_ADMIN'] },
      accessToken: 'access-token', expiresInSeconds: 900
    }), window.localStorage);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path.endsWith('/editor-drafts')) return jsonResponse({ version: '0', savedAt: null, payload: null });
      return jsonResponse(path.endsWith('/genres') ? [] : {
        items: [], page: { page: 0, size: 20, totalElements: 0, totalPages: 0 }
      });
    }));
  });
  afterEach(() => {
    act(() => entry.roots.splice(0).forEach((root) => root.unmount()));
    entry.routers.splice(0).forEach((router) => router.dispose());
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  it('boots the actual main.tsx provider/router host and supports a dirty admin form', async () => {
    await act(async () => {
      await import('./main');
    });
    expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.newTitle })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(strings.catalog.title), { target: { value: 'Unsaved in production' } });
    fireEvent.click(screen.getByRole('link', { name: strings.common.cancel }));
    expect(await screen.findByRole('dialog', { name: strings.catalog.discardPrompt })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.keepEditing }));
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('Unsaved in production');
  }, 10_000);
});
