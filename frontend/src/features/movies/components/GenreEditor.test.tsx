import { jsonResponse } from '../../../test/http';
import { AuthenticatedTestProvider } from '../../../test/authenticatedQueries';
import { renderWithQueryClient } from '../../../test/queryClient';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthSession} from '../../auth/authStorage';
import { installCookieSession as writeAuthSession } from '../../../test/cookieSession';
import type { MovieFormErrors } from '../movieFormModel';
import { GenreEditor } from './GenreEditor';

const fetchMock = vi.fn<typeof fetch>();

function entry(name: string, index: number) {
  return { id: '26ccfbce-e5c8-4c7d-a1a8-fc98a744137' + index, name, slug: name.toLowerCase() };
}

describe('GenreEditor', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(jsonResponse(['Drama', 'Comedy', 'Action Thriller',
      'a'.repeat(49) + ' ' + 'b'.repeat(50)].map(entry)));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('loads genre suggestions and adds normalized chips with Enter or comma', async () => {
    const draftChanged = vi.fn();
    const { container } = renderEditor({ draftChanged });
    const input = await screen.findByLabelText(strings.catalog.addGenre, {}, { timeout: 5_000 });
    await waitFor(() => expect(container.querySelector('datalist option')).toHaveAttribute('value', 'Drama'));
    fireEvent.change(input, { target: { value: '  Action  Thriller  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'Drama' } });
    fireEvent.keyDown(input, { key: ',' });

    expect(screen.getByTestId('genres-value')).toHaveTextContent('["Action Thriller","Drama"]');
    expect(input).toHaveValue('');
    expect(draftChanged).toHaveBeenCalledWith(true);
    expect(draftChanged).toHaveBeenLastCalledWith(false);
    expect(new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost').pathname).toBe('/api/v1/admin/genres');
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer access-token');
  });

  it('removes the last chip with Backspace only when the input is empty and supports named removal', async () => {
    renderEditor({ initial: ['Drama', 'Comedy'] });
    const input = await screen.findByLabelText(strings.catalog.addGenre);
    fireEvent.change(input, { target: { value: 'A' } });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.getByTestId('genres-value')).toHaveTextContent('["Drama","Comedy"]');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.queryByRole('button', { name: strings.catalog.removeGenre("Comedy") })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.removeGenre("Drama") }));
    expect(screen.getByTestId('genres-value')).toHaveTextContent('[]');
  });

  it('keeps keyboard focus on the next chip or genre input after removing a focused chip', async () => {
    renderEditor({ initial: ['Drama', 'Comedy'] });
    const removeDrama = await screen.findByRole('button', { name: strings.catalog.removeGenre("Drama") });
    removeDrama.focus();
    fireEvent.click(removeDrama);
    expect(screen.getByRole('button', { name: strings.catalog.removeGenre("Comedy") })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.removeGenre("Comedy") }));
    expect(screen.getByLabelText(strings.catalog.addGenre)).toHaveFocus();
  });

  it('accepts whitespace-padded genre names when their normalized payload is within the limit', async () => {
    renderEditor();
    const input = await screen.findByLabelText(strings.catalog.addGenre);
    await waitFor(() => expect(document.querySelector('datalist option')).toBeTruthy());
    fireEvent.change(input, { target: { value: `  ${'a'.repeat(49)}   ${'b'.repeat(50)}  ` } });
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.addGenre }));
    expect(screen.getByTestId('genres-value')).toHaveTextContent(JSON.stringify([`${'a'.repeat(49)} ${'b'.repeat(50)}`]));
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('aria-invalid', 'false');
  });

  it('rejects slug duplicates, empty slugs, controls, oversize names and an eleventh chip', async () => {
    renderEditor({ initial: ['Drama', ...Array.from({ length: 9 }, (_, index) => `Genre ${index}`)] });
    const input = await screen.findByLabelText(strings.catalog.addGenre);
    const add = screen.getByRole('button', { name: strings.catalog.addGenre });
    for (const name of ['!!!', 'Bad\u0000Name', 'a'.repeat(101), 'Another']) {
      fireEvent.change(input, { target: { value: name } });
      fireEvent.click(add);
      expect(input).toHaveAttribute('aria-invalid', 'true');
    }
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.removeGenre("Genre 0") }));
    fireEvent.change(input, { target: { value: 'Drama' } });
    fireEvent.click(add);
    expect(screen.getByRole('alert')).toHaveTextContent(strings.catalog.existingGenre);
    expect(JSON.parse(screen.getByTestId('genres-value').textContent ?? '[]')).toHaveLength(9);
  });

  it('associates indexed server errors with the input and preserves API text literally', async () => {
    renderEditor({ initial: ['<img src=x onerror=alert(1)>'], errors: { 'genres[0]': 'Invalid genre' } });
    const input = await screen.findByLabelText(strings.catalog.addGenre);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/Invalid genre/);
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('handles a forbidden lookup through the page callback', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ timestamp: '2026-10-28T00:00:00Z', status: 403, code: 'FORBIDDEN', message: 'Forbidden' }, 403));
    const forbidden = vi.fn();
    renderEditor({ forbidden });
    await waitFor(() => expect(forbidden).toHaveBeenCalled());
  });
});

function renderEditor({ initial = [], errors = {}, draftChanged = vi.fn(), forbidden = vi.fn() }: {
  initial?: string[]; errors?: MovieFormErrors; draftChanged?: (dirty: boolean) => void; forbidden?: () => void;
} = {}) {
  writeAuthSession(createAuthSession({
    user: { id: '3fcf25c2-f096-4462-ae63-4ba4702a9078', email: 'admin@example.com', displayName: 'Admin', roles: ['ROLE_ADMIN'] },
    accessToken: 'access-token', expiresInSeconds: 900
  }), window.localStorage);
  function ControlledEditor() {
    const [value, setValue] = useState(initial.map((name, index) =>
      entry(name, name === 'Drama' ? 0 : name === 'Comedy' ? 1 : index + 4)));
    return <><GenreEditor errors={errors} onChange={setValue} onDraftChange={draft => draftChanged(!!draft)} onForbidden={forbidden} value={value} /><output data-testid="genres-value">{JSON.stringify(value.map(row => row.name))}</output></>;
  }
  return renderWithQueryClient(<AuthenticatedTestProvider><ControlledEditor /></AuthenticatedTestProvider>);
}
