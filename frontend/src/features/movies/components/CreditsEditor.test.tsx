import { jsonResponse } from '../../../test/http';
import { AuthenticatedTestProvider } from '../../../test/authenticatedQueries';
import { renderWithQueryClient } from '../../../test/queryClient';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthSession} from '../../auth/authStorage';
import { installCookieSession as writeAuthSession } from '../../../test/cookieSession';
import type { MovieFormCredit, MovieFormErrors } from '../movieFormModel';
import { CreditsEditor } from './CreditsEditor';

const firstId = '26ccfbce-e5c8-4c7d-a1a8-fc98a7441371';
const secondId = '67be4de0-c697-45f7-9737-f201a4a79eda';
const fetchMock = vi.fn<typeof fetch>();

describe('CreditsEditor', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(peopleResponse());
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('edits and removes an appended credit independently of keys restored from another page', async () => {
    const restored = { ...credit(firstId, 'First Person'), key: 'new-credit-1' };
    renderEditor({ initial: [restored] });
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.add }));
    fireEvent.change(screen.getByLabelText(strings.credits.roleAt(2)), { target: { value: 'DIRECTOR' } });
    expect(credits()[0]).toEqual(restored);
    expect(credits()[1].role).toBe('DIRECTOR');
    fireEvent.click(screen.getByRole('button', { name: strings.credits.removeCredit(2) }));
    expect(credits()).toEqual([restored]);
  });

  it('adds distinct credit rows when randomUUID is unavailable on an HTTP origin', async () => {
    vi.stubGlobal('crypto', { randomUUID: undefined });
    renderEditor();
    const add = await screen.findByRole('button', { name: strings.credits.add });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(screen.getByLabelText(strings.credits.personAt(1))).toHaveValue('');
    expect(screen.getByLabelText(strings.credits.personAt(2))).toHaveValue('');
    expect(new Set(credits().map((row) => row.key)).size).toBe(2);
  });

  it('preserves both person IDs when two explicit creations finish in the same render batch', async () => {
    let finishAlpha: (response: Response) => void = () => undefined;
    let finishBeta: (response: Response) => void = () => undefined;
    const alpha = new Promise<Response>((resolve) => {
      finishAlpha = resolve;
    });
    const beta = new Promise<Response>((resolve) => {
      finishBeta = resolve;
    });
    fetchMock.mockImplementation(async (_input, init) => init?.method === 'POST'
      ? JSON.parse(String(init.body)).name === 'Alpha' ? alpha : beta
      : peopleResponse());
    renderEditor({ initial: [
      { key: 'alpha', personId: '', name: 'Alpha', role: 'ACTOR' },
      { key: 'beta', personId: '', name: 'Beta', role: 'DIRECTOR' }
    ] });
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.create("Alpha") }));
    fireEvent.click(screen.getByRole('button', { name: strings.credits.create("Beta") }));
    await act(async () => {
      finishAlpha(jsonResponse({ id: firstId, name: 'Alpha', slug: 'alpha' }, 201));
      finishBeta(jsonResponse({ id: secondId, name: 'Beta', slug: 'beta' }, 201));
    });
    await waitFor(() => expect(credits().map((row) => row.personId)).toEqual([firstId, secondId]));
    expect(screen.queryByRole('button', { name: strings.credits.create('Alpha') })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: strings.credits.create('Beta') })).not.toBeInTheDocument();
    expect(postRequests()).toHaveLength(2);
  });

  it('keeps search feedback in the same mounted live region from loading through no results', async () => {
    let finishSearch: (response: Response) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => {
      finishSearch = resolve;
    }));
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.add }));
    const status = screen.getByRole('status', { name: strings.credits.feedback(1) });
    expect(status).toBeEmptyDOMElement();
    fireEvent.focus(screen.getByLabelText(strings.credits.personAt(1)));
    expect(screen.getByRole('status', { name: strings.credits.feedback(1) })).toBe(status);
    expect(status).toHaveTextContent(strings.credits.searching);
    const empty = jsonResponse({ items: [], page: { page: 0, size: 20, totalElements: 0, totalPages: 0 } });
    await act(async () => finishSearch(empty));
    await waitFor(() => expect(status).toHaveTextContent(strings.credits.noMatches));
    fireEvent.keyDown(screen.getByLabelText(strings.credits.personAt(1)), { key: 'Escape' });
    expect(screen.getByRole('status', { name: strings.credits.feedback(1) })).toBe(status);
    expect(status).toBeEmptyDOMElement();
  });

  it('keeps focus on the moved row controls without opening a people search', async () => {
    renderEditor({ initial: [
      { key: 'one', personId: '', name: '', role: 'ACTOR' },
      { key: 'two', personId: '', name: '', role: 'ACTOR' }
    ] });
    const down = await screen.findByRole('button', { name: /^Xuống · .+, vị trí 1/ });
    down.focus();
    fireEvent.click(down);
    await waitFor(() => expect(screen.getByRole('button', { name: /^Lên · .+, vị trí 2/ })).toHaveFocus());
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Lên · .+, vị trí 2/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Xuống · .+, vị trí 1/ })).toHaveFocus());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('debounces person search, supports keyboard selection and retains the selected person ID', async () => {
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.add }, { timeout: 5_000 }));
    const input = screen.getByRole('combobox', { name: strings.credits.personAt(1) });
    fireEvent.change(input, { target: { value: 'First' } });
    fireEvent.change(input, { target: { value: 'First Person' } });
    expect(fetchMock).not.toHaveBeenCalled();
    await screen.findByRole('option', { name: new RegExp(`First Person.*${firstId}`) });
    const url = new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost');
    expect(url.pathname).toBe('/api/v1/admin/people');
    expect(url.searchParams.get('q')).toBe('First Person');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(credits()[0]).toMatchObject({ personId: firstId, name: 'First Person', role: 'ACTOR' });
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: strings.credits.create('First Person') })).not.toBeInTheDocument();
  });

  it('keeps credits in user-defined order and supports changing roles and removing rows', async () => {
    renderEditor({ initial: [credit(firstId, 'First Person'), credit(secondId, 'Second Person')] });
    await screen.findByRole('combobox', { name: strings.credits.personAt(1) });
    fireEvent.change(screen.getByRole('combobox', { name: strings.credits.roleAt(1) }), { target: { value: 'DIRECTOR' } });
    fireEvent.click(screen.getByRole('button', { name: /^Lên · .+, vị trí 2/ }));
    expect(credits().map((row) => row.personId)).toEqual([secondId, firstId]);
    expect(credits()[1].role).toBe('DIRECTOR');
    fireEvent.click(screen.getByRole('button', { name: strings.credits.removeCredit(1) }));
    expect(credits()).toHaveLength(1);
    expect(credits()[0].personId).toBe(firstId);
  });

  it('browses people with a blank search and selects an existing ID from another results page', async () => {
    let releaseSecondPage: (response: Response) => void = () => undefined;
    const secondPage = new Promise<Response>((resolve) => {
      releaseSecondPage = resolve;
    });
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      const page = Number(url.searchParams.get('page'));
      if (page === 1) return secondPage;
      return jsonResponse({
        items: [{ id: page === 0 ? firstId : secondId, name: 'Same Name', slug: page === 0 ? 'same-name' : 'same-name-2' }],
        page: { page, size: 20, totalElements: 21, totalPages: 2 }
      });
    });
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.add }));
    const input = screen.getByRole('combobox', { name: strings.credits.personAt(1) });
    fireEvent.focus(input);
    await screen.findByRole('option', { name: new RegExp(`Same Name.*${firstId}`) });
    expect(new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost').searchParams.has('q')).toBe(false);
    input.focus();
    screen.getByRole('button', { name: strings.credits.next }).focus();
    expect(input).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: strings.credits.next }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => new URL(String(url), 'http://localhost').searchParams.get('page') === '1')).toBe(true));
    // A slower second page must not be reset by the initial blank-query debounce timer.
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
    });
    expect(screen.queryByRole('option', { name: new RegExp(`Same Name.*${firstId}`) })).not.toBeInTheDocument();
    act(() => releaseSecondPage(jsonResponse({ items: [{ id: secondId, name: 'Same Name', slug: 'same-name-2' }], page: { page: 1, size: 20, totalElements: 21, totalPages: 2 } })));
    await screen.findByRole('option', { name: new RegExp(`Same Name.*${secondId}`) });
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(credits()[0].personId).toBe(secondId);
    expect(postRequests()).toHaveLength(0);
  });

  it('searches names without an ASCII slug instead of silently excluding them', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ items: [{ id: firstId, name: '王明', slug: 'person' }], page: { page: 0, size: 20, totalElements: 1, totalPages: 1 } }));
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.add }));
    const input = screen.getByRole('combobox', { name: strings.credits.personAt(1) });
    fireEvent.change(input, { target: { value: '王明' } });
    await screen.findByRole('option', { name: new RegExp(`王明.*${firstId}`) });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(credits()[0].personId).toBe(firstId);
  });

  it('blocks a duplicate person and role pair without changing existing IDs', async () => {
    renderEditor({ initial: [credit(firstId, 'First Person')] });
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.add }));
    const input = screen.getByRole('combobox', { name: strings.credits.personAt(2) });
    fireEvent.change(input, { target: { value: 'First' } });
    await screen.findByRole('option', { name: new RegExp(`First Person.*${firstId}`) });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert')).toHaveTextContent(strings.credits.sameRole);
    expect(credits()[1].personId).toBe('');
    expect(credits()[0].personId).toBe(firstId);
  });

  it('creates a person only after explicit action and guards against double submission', async () => {
    let complete: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    fetchMock.mockImplementation(async (_input, init) => init?.method === 'POST' ? pending : peopleResponse());
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.add }));
    fireEvent.change(screen.getByRole('combobox', { name: strings.credits.personAt(1) }), { target: { value: 'Brand New Person' } });
    expect(postRequests()).toHaveLength(0);
    const create = screen.getByRole('button', { name: strings.credits.create("Brand New Person") });
    create.focus();
    fireEvent.click(create);
    fireEvent.click(create);
    expect(postRequests()).toHaveLength(1);
    expect(JSON.parse(String(postRequests()[0][1]?.body))).toEqual({ name: 'Brand New Person' });
    expect(screen.getByText(strings.credits.instructions)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: strings.credits.creditAt(1) })).toHaveFocus();
    await act(async () => complete(jsonResponse({ id: secondId, name: 'Brand New Person', slug: 'brand-new-person' }, 201)));
    await waitFor(() => expect(credits()[0].personId).toBe(secondId));
    await waitFor(() => expect(screen.getByLabelText(strings.credits.personAt(1))).toHaveFocus());
  });

  it('rejects invalid person names locally and maps a create-person name error to that row', async () => {
    fetchMock.mockImplementation(async (_input, init) => init?.method === 'POST'
      ? jsonResponse({ timestamp: '2026-10-28T00:00:00Z', status: 400, code: 'VALIDATION_ERROR', message: 'Invalid person', fieldErrors: [{ field: 'name', message: 'Pick another name' }] }, 400)
      : peopleResponse());
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: strings.credits.add }));
    const input = screen.getByRole('combobox', { name: strings.credits.personAt(1) });
    fireEvent.change(input, { target: { value: 'a'.repeat(256) } });
    fireEvent.click(screen.getByRole('button', { name: strings.credits.create('a'.repeat(256)) }));
    expect(postRequests()).toHaveLength(0);
    expect(screen.getByRole('alert')).toHaveTextContent(/255/);
    fireEvent.change(input, { target: { value: 'Valid Name' } });
    const create = screen.getByRole('button', { name: strings.credits.create('Valid Name') });
    create.focus();
    fireEvent.click(create);
    expect(await screen.findByRole('alert')).toHaveTextContent(strings.errors.invalidField(strings.errors.fieldLabels.name));
    expect(input).toHaveAccessibleDescription(strings.errors.invalidField(strings.errors.fieldLabels.name));
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('associates indexed server errors with person and role controls and respects the credit limit', async () => {
    renderEditor({ initial: Array.from({ length: 50 }, (_, index) => ({ ...credit(firstId, `Name ${index}`), key: String(index) })), errors: {
      'people[0].personId': 'Select a different person', 'people[0].role': 'Choose a supported role'
    } });
    const input = await screen.findByLabelText(strings.credits.personAt(1));
    expect(input).toHaveAccessibleDescription('Select a different person');
    expect(screen.getByLabelText(strings.credits.roleAt(1))).toHaveAccessibleDescription('Choose a supported role');
    // Keep the 50-row boundary coverage without computing accessible names for every row control.
    expect(screen.getByText(strings.credits.add, { selector: 'button' })).toBeDisabled();
  });

  it('clears a selected ID when its name is edited and closes search with Escape', async () => {
    renderEditor({ initial: [credit(firstId, 'First Person')] });
    const input = await screen.findByRole('combobox', { name: strings.credits.personAt(1) });
    fireEvent.change(input, { target: { value: 'Second' } });
    expect(credits()[0].personId).toBe('');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('signals forbidden lookup responses to the page and renders person names as plain text', async () => {
    const forbidden = vi.fn();
    fetchMock.mockResolvedValue(jsonResponse({ timestamp: '2026-10-28T00:00:00Z', status: 403, code: 'FORBIDDEN', message: 'Forbidden' }, 403));
    renderEditor({ initial: [credit(firstId, '<script>alert(1)</script>')], forbidden });
    const input = await screen.findByRole('combobox', { name: strings.credits.personAt(1) });
    expect(input).toHaveValue('<script>alert(1)</script>');
    expect(document.querySelector('script')).toBeNull();
    fireEvent.change(input, { target: { value: 'Search' } });
    await waitFor(() => expect(forbidden).toHaveBeenCalled());
  });
});

function renderEditor({ initial = [], errors = {}, forbidden = vi.fn() }: {
  initial?: MovieFormCredit[];
  errors?: MovieFormErrors;
  forbidden?: () => void;
} = {}) {
  writeAuthSession(createAuthSession({
    user: { id: '3fcf25c2-f096-4462-ae63-4ba4702a9078', email: 'admin@example.com', displayName: 'Admin', roles: ['ROLE_ADMIN'] },
    accessToken: 'access-token', expiresInSeconds: 900
  }), window.localStorage);
  function ControlledEditor() {
    const [value, setValue] = useState(initial);
    return <><CreditsEditor errors={errors} onChange={setValue} onForbidden={forbidden} value={value} /><output data-testid="credits-value">{JSON.stringify(value)}</output></>;
  }
  return renderWithQueryClient(<AuthenticatedTestProvider><ControlledEditor /></AuthenticatedTestProvider>);
}

function credit(personId: string, name: string): MovieFormCredit {
  return { key: personId, personId, name, role: 'ACTOR' };
}
function credits(): MovieFormCredit[] {
  return JSON.parse(screen.getByTestId('credits-value').textContent ?? '[]') as MovieFormCredit[];
}
function postRequests() {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
}
function peopleResponse() {
  return jsonResponse({ items: [{ id: firstId, name: 'First Person', slug: 'first-person' }, { id: secondId, name: 'Second Person', slug: 'second-person' }], page: { page: 0, size: 20, totalElements: 2, totalPages: 1 } });
}
