import { revisionText as r } from '../../../strings/revision';
import { createTestQueryClient } from '../../../test/queryClient';
import { studio } from '../../../strings/encodingStudio';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { adminGenres, titleJsonResponse, adminTitleJsonResponse as json } from '../../../test/titleWireFixture';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../../app/AppRoutes';
import type { AuthResponse, UserProfile } from '../../../lib/api/types';
import { AuthProvider } from '../../auth/AuthContext';
import { createAuthSession} from '../../auth/authStorage';
import { installCookieSession as writeAuthSession } from '../../../test/cookieSession';
import { movieKeys, type MovieDetail } from '../moviesApi';

const movieId = '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';
const actorId = '0b8f3a52-6a3e-4d0c-9a4b-3f2e1d0c9b8a';
const directorId = '1c9e4b63-7b4f-4e1d-8b5c-4a3f2e1d0c9b';
const admin: UserProfile = {
  id: '3fcf25c2-f096-4462-ae63-4ba4702a9078', email: 'admin@example.com', displayName: 'Admin', roles: ['ROLE_USER', 'ROLE_ADMIN']
};
const fetchMock = vi.fn<typeof fetch>();

// Query native actions by label/text to avoid accessible-name scans over the whole form.
// Keep role queries for the navigation, modal and focus/accessibility assertions.
describe('AdminMovieFormPage through the data router', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    serve();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts a new movie as Draft and suggests a Vietnamese slug until it is manually edited', async () => {
    renderForm();
    await screen.findByLabelText(strings.catalog.title);
    expect(screen.getByText(studio.draftBack, { selector: 'button' })).toHaveAccessibleName(studio.draftBack);
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('');
    expect(screen.getByLabelText(strings.catalog.description)).toHaveValue('');
    expect(screen.getByLabelText(strings.catalog.optionalYear)).toHaveValue('');
    expect(screen.getByLabelText(strings.catalog.maturity)).toHaveValue('');
    expect(screen.getByLabelText(strings.catalog.status)).toHaveValue('DRAFT');
    expect(screen.queryByLabelText(strings.credits.personAt(1))).not.toBeInTheDocument();
    change(strings.catalog.title, 'Đất Rừng Phương Nam');
    expect(screen.getByLabelText(strings.admin.slug)).toHaveValue('dat-rung-phuong-nam');
    change(strings.catalog.title, 'Đất Rừng Phương Nam II');
    expect(screen.getByLabelText(strings.admin.slug)).toHaveValue('dat-rung-phuong-nam-ii');
    change(strings.admin.slug, 'owner-selected-slug');
    change(strings.catalog.title, 'A different title');
    expect(screen.getByLabelText(strings.admin.slug)).toHaveValue('owner-selected-slug');
    expect(mutations()).toHaveLength(0);
  });

  it('validates required fields, focuses a linked error summary and makes no mutation', async () => {
    renderForm();
    fireEvent.click(await screen.findByText(studio.draftBack, { selector: 'button' }));
    const summary = errorSummary();
    expect(summary).toHaveFocus();
    expect(summary).toHaveTextContent(strings.catalog.requiredText(strings.catalog.title));
    expect(summary).toHaveTextContent(strings.catalog.requiredText(strings.catalog.description));
    expect(summary).toHaveTextContent(strings.catalog.genreRange);
    expect(screen.getByLabelText(strings.catalog.title)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(strings.catalog.description)).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(within(summary).getByRole('link', { name: strings.catalog.requiredText(strings.catalog.title) }));
    expect(screen.getByLabelText(strings.catalog.title)).toHaveFocus();
    expect(mutations()).toHaveLength(0);
  });

  it('shows a blur validation error without taking focus from the next field', async () => {
    renderForm();
    const title = await screen.findByLabelText(strings.catalog.title);
    title.focus();
    screen.getByLabelText(strings.admin.slug).focus();
    fireEvent.blur(title);
    expect(screen.getByLabelText(strings.catalog.title)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(strings.admin.slug)).toHaveFocus();
    expect(screen.queryByRole('heading', { name: strings.catalog.titleSaveFailed })).not.toBeInTheDocument();
    change(strings.catalog.title, 'A valid title');
    expect(screen.getByLabelText(strings.catalog.title)).toHaveAttribute('aria-invalid', 'false');
  });

  it('creates a movie with a full replacement payload, invalidates movie caches and shows success', async () => {
    const { queryClient, router } = renderForm();
    queryClient.setQueryData(movieKeys.detail(movieId), movieDetail());
    await fillCreate({ title: '  Đất Rừng Phương Nam  ', description: '  A story.\nThe next line.  ' });
    fireEvent.click(screen.getByText(studio.draftBack, { selector: 'button' }));

    expect(await screen.findByText(strings.catalog.created)).toHaveAttribute('role', 'status');
    expect(router.state.location.pathname).toBe('/admin/titles');
    expect(screen.queryByRole('dialog', { name: strings.catalog.discardPrompt })).not.toBeInTheDocument();
    const [[input, init]] = mutations();
    expect(new URL(String(input), 'http://localhost').pathname).toBe('/api/v1/admin/titles');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token');
    expect(JSON.parse(String(init?.body))).toEqual({
      title: 'Đất Rừng Phương Nam', slug: 'dat-rung-phuong-nam', description: 'A story.\nThe next line.',
      releaseYear: null, maturityRating: null, genreIds: [adminGenres[0].id], people: [], status: 'DRAFT', partLabel: null,
      contentType: 'MOVIE', franchiseId: null, franchiseOrder: null
    });
    expect(queryClient.getQueryState(movieKeys.adminDetail(movieId))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(movieKeys.detail(movieId))).toBeUndefined();
  });

  it.each(['MOVIE', 'TV_SEASON'] as const)('continues only to the returned %s ID and creates no episodes', async type => {
    const series = type === 'TV_SEASON';
    const created = movieDetail({ status: 'DRAFT', contentType: type });
    serve((url, init) => {
      if (url.pathname.endsWith('/episodes')) {
        return json({ items: [], page: { page: 0, size: 20, totalPages: 0, totalElements: 0 } });
      }
      if (init?.method === 'POST' || url.pathname.endsWith(movieId)) return json(series ? {
        ...created, episodeCount: 0, episode: null, playableEpisodeCount: 0, expectedEpisodeCount: 10,
        availability: 'UNAVAILABLE', completedPlayableEpisodeCount: 0
      } : created, init?.method === 'POST' ? 201 : 200);
    });
    const { router } = renderForm();
    await fillCreate();
    if (series) {
      change(strings.admin.titleType, type);
      change(strings.series.expected, '10');
    }
    fireEvent.click(screen.getByText(series ? studio.draftSeries : studio.draftMovie, { selector: 'button' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/titles/' + movieId
      + (series ? '/episodes' : '/video')));
    expect(router.state.location.state).toEqual({ returnTo: '/admin/titles' });
    expect(mutations()).toHaveLength(1);
    expect(JSON.parse(String(mutations()[0][1]?.body))).toMatchObject({
      status: 'DRAFT', contentType: type, ...(series ? { expectedEpisodeCount: 10 } : {})
    });
  });

  it('locks both create actions after a lost response until the library has been checked', async () => {
    serve((_url, init) => init?.method === 'POST' ? Promise.reject(new TypeError('offline')) : undefined);
    const { router } = renderForm();
    await fillCreate();
    const action = screen.getByText(studio.draftMovie, { selector: 'button' });
    fireEvent.click(action);
    expect(await screen.findByText(r.unknown)).toBeVisible();
    expect(action).toBeDisabled();
    expect(screen.getByText(studio.draftBack, { selector: 'button' })).toBeDisabled();
    expect(router.state.location.pathname).toBe('/admin/titles/new');
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('New movie title');
    fireEvent.submit(action.closest('form')!);
    expect(mutations()).toHaveLength(1);
    fireEvent.click(await screen.findByLabelText(r.confirm));
    for (const option of screen.getAllByRole('radio', { name: new RegExp(r.mine) })) fireEvent.click(option);
    fireEvent.click(screen.getByText(r.apply));
    expect(action).toBeEnabled();
  });

  it('maps indexed server errors to controls and keeps unknown fields in the focused summary', async () => {
    serve((_url, init) => init?.method === 'PUT' ? apiError(400, 'VALIDATION_ERROR', [
      { field: 'title', message: 'Title was rejected' },
      { field: 'genres[0]', message: 'Genre was rejected' },
      { field: 'people[0].name', message: 'More than one person has this name' },
      { field: 'otherField', message: 'An unexpected field error' }
    ], 'form-request-90') : undefined);
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    fireEvent.click(await screen.findByText(strings.common.saveChanges, { selector: 'button' }));
    await waitFor(() => expect(errorSummary()).toHaveFocus());
    const summary = errorSummary();
    expect(summary).toHaveTextContent(strings.errors.invalidField(strings.errors.fieldLabels.title));
    expect(summary).toHaveTextContent(strings.errors.unknownField);
    expect(summary).toHaveTextContent(strings.common.requestIdText("form-request-90"));
    expect(screen.getByLabelText(strings.catalog.title)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(strings.catalog.addGenre)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(strings.credits.personAt(1))).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(strings.credits.personAt(1))).toHaveAccessibleDescription(strings.credits.ambiguous);
    fireEvent.click(within(summary).getByRole('link', { name: strings.credits.ambiguous }));
    expect(screen.getByLabelText(strings.credits.personAt(1))).toHaveFocus();
  });

  it('maps a duplicate slug conflict to the slug field and lets the admin correct it', async () => {
    serve((_url, init) => init?.method === 'POST' ? apiError(409, 'TITLE_SLUG_CONFLICT') : undefined);
    renderForm();
    await fillCreate();
    fireEvent.click(screen.getByText(studio.draftBack, { selector: 'button' }));
    await waitFor(() => expect(screen.getByLabelText(strings.admin.slug)).toHaveAttribute('aria-invalid', 'true'));
    expect(errorSummary()).toHaveFocus();
    expect(screen.getByLabelText(strings.admin.slug)).toHaveAccessibleDescription(strings.catalog.slugUsed);
    act(() => screen.getByLabelText(strings.admin.slug).focus());
    act(() => screen.getByLabelText(strings.catalog.title).focus());
    expect(screen.getByLabelText(strings.admin.slug)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(strings.admin.slug)).toHaveAccessibleDescription(strings.catalog.slugUsed);
    expect(errorSummary()).toHaveTextContent(strings.catalog.slugUsed);
    change(strings.admin.slug, 'a-unique-slug');
    expect(screen.getByLabelText(strings.admin.slug)).toHaveAttribute('aria-invalid', 'false');
    expect(mutations()).toHaveLength(1);
  });

  it('retains a server error on another credit when focus or a different person changes', async () => {
    serve((_url, init) => init?.method === 'PUT' ? apiError(400, 'VALIDATION_ERROR', [
      { field: 'people[1].personId', message: 'must identify an existing person' }
    ]) : undefined);
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    fireEvent.click(await screen.findByText(strings.common.saveChanges, { selector: 'button' }));
    const secondPerson = screen.getByLabelText(strings.credits.personAt(2));
    await waitFor(() => expect(secondPerson).toHaveAttribute('aria-invalid', 'true'));

    act(() => screen.getByLabelText(strings.credits.personAt(1)).focus());
    act(() => screen.getByLabelText(strings.credits.roleAt(1)).focus());
    expect(secondPerson).toHaveAttribute('aria-invalid', 'true');
    change(strings.credits.personAt(1), 'A different person to select');
    expect(secondPerson).toHaveAttribute('aria-invalid', 'true');
    expect(secondPerson).toHaveAccessibleDescription(strings.credits.unknownPerson);
    expect(errorSummary()).toHaveTextContent(strings.credits.unknownPerson);
  });

  it('does not invalidate a newly added untouched credit or show a failed-save summary', async () => {
    renderForm();
    await fillCreate();
    const add = screen.getByText(strings.credits.add, { selector: 'button' });
    act(() => add.focus());
    fireEvent.click(add);
    const person = screen.getByLabelText(strings.credits.personAt(1));
    act(() => person.focus());
    expect(person).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('heading', { name: strings.catalog.titleSaveFailed })).not.toBeInTheDocument();
    expect(screen.queryByText(strings.credits.choosePerson)).not.toBeInTheDocument();
    change(strings.credits.personAt(1), 'A new person');
    act(() => screen.getByText(strings.credits.create("A new person"), { selector: 'button' }).focus());
    expect(screen.queryByRole('heading', { name: strings.catalog.titleSaveFailed })).not.toBeInTheDocument();
    expect(mutations()).toHaveLength(0);
  });

  it.each(['DRAFT'])('prefills every edit field and restores an archived movie to %s', async (status) => {
    serve((url, init) => url.pathname === `/api/v1/admin/titles/${movieId}` && !init?.method
      ? json(movieDetail({ status: 'ARCHIVED' })) : undefined);
    const { router } = renderForm({ path: `/admin/titles/${movieId.toUpperCase()}/edit` });
    await screen.findByText(strings.common.saveChanges, { selector: 'button' });
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('Existing movie');
    expect(screen.getByLabelText(strings.admin.slug)).toHaveValue('existing-movie');
    expect(screen.getByLabelText(strings.catalog.description)).toHaveValue('An existing description.');
    expect(screen.getByLabelText(strings.catalog.optionalYear)).toHaveValue('2020');
    expect(screen.getByLabelText(strings.catalog.maturity)).toHaveValue('T16');
    expect(screen.getByLabelText(strings.catalog.status)).toHaveValue('ARCHIVED');
    expect(screen.queryByRole('option', { name: strings.catalog.published })).toBeNull();
    expect(screen.getByText(strings.catalog.archivedHelp)).toBeInTheDocument();
    expect(screen.getByLabelText(strings.credits.personAt(1))).toHaveValue('Existing actor');
    expect(screen.getByLabelText(strings.credits.roleAt(1))).toHaveValue('ACTOR');
    expect(screen.getByLabelText(strings.credits.personAt(2))).toHaveValue('Existing director');
    change(strings.catalog.title, 'Retitled movie');
    expect(screen.getByLabelText(strings.admin.slug)).toHaveValue('existing-movie');
    change(strings.catalog.status, status);
    change(strings.catalog.optionalYear, '');
    fireEvent.click(screen.getByRole('button', { name: /^Lên · Existing director, vị trí 2/ }));
    fireEvent.click(screen.getByText(strings.common.saveChanges, { selector: 'button' }));
    expect(await screen.findByText(strings.catalog.updated)).toHaveAttribute('role', 'status');
    expect(router.state.location.pathname).toBe('/admin/titles');
    const [[input, init]] = mutations();
    expect(new URL(String(input), 'http://localhost').pathname).toBe(`/api/v1/admin/titles/${movieId}`);
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({
      title: 'Retitled movie', slug: 'existing-movie', description: 'An existing description.', releaseYear: null,
      maturityRating: 'T16', genreIds: [adminGenres[0].id, adminGenres[1].id], expectedVersion: '4',
      people: [{ personId: directorId, role: 'DIRECTOR' }, { personId: actorId, role: 'ACTOR' }], status,
      partLabel: null, contentType: 'MOVIE', franchiseId: null, franchiseOrder: null
    });
  });

  it('sends only one request for repeated submit events while saving', async () => {
    const held = deferredResponse();
    serve((_url, init) => init?.method === 'POST' ? held.promise : undefined);
    renderForm();
    await fillCreate();
    const form = screen.getByText(studio.draftBack, { selector: 'button' }).closest('form');
    if (!form) throw new Error('Movie form is missing');
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(screen.getByText(strings.common.saving, { selector: 'button' })).toBeDisabled();
    expect(screen.getByLabelText(strings.catalog.title)).toBeDisabled();
    held.release(json(movieDetail(), 201));
    expect(await screen.findByText(strings.catalog.created)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each(['header', 'back', 'sign-out'] as const)('waits for an already-sent save when leaving through %s', async (departure) => {
    const held = deferredResponse();
    serve((_url, init) => init?.method === 'POST' ? held.promise : undefined);
    const { router, queryClient } = renderForm({ entries: ['/account', '/admin/titles/new'] });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await fillCreate();
    fireEvent.click(screen.getByText(studio.draftBack, { selector: 'button' }));
    if (departure === 'header') chooseAccountAction(strings.layout.admin);
    else if (departure === 'sign-out') chooseAccountAction(strings.auth.signOut);
    else await act(async () => {
      await router.navigate(-1);
    });

    const dialog = await screen.findByRole('dialog', { name: strings.catalog.savingTitle });
    expect(within(dialog).queryByRole('button', { name: strings.catalog.discard })).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/titles/new');
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('New movie title');
    expect(mutations()).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: strings.catalog.stay }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/titles/new');
    held.release(json(movieDetail(), 201));
    expect(await screen.findByText(strings.catalog.created)).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: movieKeys.all });
  });

  it('still invalidates movie queries when a sent save completes after a forced unmount', async () => {
    const held = deferredResponse();
    serve((_url, init) => init?.method === 'POST' ? held.promise : undefined);
    const view = renderForm();
    const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries');
    await fillCreate();
    fireEvent.click(screen.getByText(studio.draftBack, { selector: 'button' }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    const signal = mutations()[0][1]?.signal;
    view.unmount();
    expect(signal?.aborted ?? false).toBe(false);
    held.release(json(movieDetail(), 201));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: movieKeys.all }));
  });

  it('searches for an existing person and sends their ID and selected role when creating a movie', async () => {
    serve((url) => url.pathname === '/api/v1/admin/people' ? json({
      items: [{ id: actorId, name: 'Existing actor', slug: 'existing-actor' }],
      page: { page: 0, size: 20, totalPages: 1, totalElements: 1 }
    }) : undefined);
    renderForm();
    await fillCreate();
    fireEvent.click(screen.getByText(strings.credits.add, { selector: 'button' }));
    await searchPerson(strings.credits.personAt(1), 'Existing');
    const results = await screen.findByRole('listbox', { name: strings.credits.peopleFor(1) });
    const person = await within(results).findByRole('option', { name: /Existing actor/ });
    fireEvent.click(person);
    change(strings.credits.roleAt(1), 'DIRECTOR');
    fireEvent.click(screen.getByText(studio.draftBack, { selector: 'button' }));
    expect(await screen.findByText(strings.catalog.created)).toBeInTheDocument();
    expect(JSON.parse(String(mutations()[0][1]?.body)).people).toEqual([{ personId: actorId, role: 'DIRECTOR' }]);
    expect(fetchMock.mock.calls.some(([input]) => {
      const url = new URL(String(input), 'http://localhost');
      return url.pathname === '/api/v1/admin/people' && url.searchParams.get('q') === 'Existing';
    })).toBe(true);
    expect(mutations()).toHaveLength(1);
  });

  it('explicitly creates a person before saving the movie and submits the returned person ID', async () => {
    serve((url, init) => url.pathname === '/api/v1/admin/people' && init?.method === 'POST'
      ? json({ id: actorId, name: 'New person', slug: 'new-person' }, 201) : undefined);
    renderForm();
    await fillCreate();
    fireEvent.click(screen.getByText(strings.credits.add, { selector: 'button' }));
    change(strings.credits.personAt(1), 'New person');
    fireEvent.click(screen.getByText(strings.credits.create("New person"), { selector: 'button' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: strings.credits.create('New person') })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: strings.credits.creating })).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(studio.draftBack, { selector: 'button' }));
    expect(await screen.findByText(strings.catalog.created)).toBeInTheDocument();
    const requests = mutations();
    expect(requests).toHaveLength(2);
    expect(new URL(String(requests[0][0]), 'http://localhost').pathname).toBe('/api/v1/admin/people');
    expect(JSON.parse(String(requests[0][1]?.body))).toEqual({ name: 'New person' });
    expect(new URL(String(requests[1][0]), 'http://localhost').pathname).toBe('/api/v1/admin/titles');
    expect(JSON.parse(String(requests[1][1]?.body)).people).toEqual([{ personId: actorId, role: 'ACTOR' }]);
  });

  it('handles detail loading before the edit form is available', async () => {
    const held = deferredResponse();
    serve((url) => url.pathname === `/api/v1/admin/titles/${movieId}` ? held.promise : undefined);
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(strings.catalog.loadingTitle));
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
    held.release(json(movieDetail()));
    expect(await screen.findByLabelText(strings.catalog.title)).toHaveValue('Existing movie');
  });

  it('keeps an unsaved edit draft through a failed background refresh and a successful Retry', async () => {
    let failRefresh = false;
    serve((url, init) => url.pathname === `/api/v1/admin/titles/${movieId}` && !init?.method && failRefresh
      ? apiError(500, 'INTERNAL_ERROR') : undefined);
    const { queryClient } = renderForm({ path: `/admin/titles/${movieId}/edit` });
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'An unsaved title');
    change(strings.catalog.description, 'An unsaved description.');
    failRefresh = true;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: movieKeys.adminDetail(movieId), exact: true });
    });
    expect(await screen.findByRole('heading', { name: strings.catalog.titleRefreshFailed })).toBeInTheDocument();
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('An unsaved title');
    expect(screen.getByLabelText(strings.catalog.description)).toHaveValue('An unsaved description.');
    failRefresh = false;
    fireEvent.click(screen.getByText(strings.common.retry, { selector: 'button' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: strings.catalog.titleRefreshFailed })).not.toBeInTheDocument());
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('An unsaved title');
    expect(screen.getByLabelText(strings.catalog.description)).toHaveValue('An unsaved description.');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('fetches after entering Edit instead of using cached public metadata, even when the cache is fresh', async () => {
    const freshResponse = deferredResponse();
    const freshMovie = movieDetail({ description: 'Description changed on the server.', genres: ['Comedy'] });
    let detailReads = 0;
    serve((url, init) => {
      if (url.pathname === `/api/v1/titles/${movieId}` && !init?.method) {
        return titleJsonResponse(movieDetail());
      }
      if (url.pathname === `/api/v1/admin/titles/${movieId}` && !init?.method) {
        detailReads += 1;
        return freshResponse.promise;
      }
      if (init?.method === 'PUT') return json(movieDetail({ ...freshMovie, version: '5', title: 'Retitled after a fresh GET' }));
      return undefined;
    });
    const { queryClient } = renderForm({ path: `/titles/${movieId}` });
    await screen.findByRole('heading', { level: 1, name: 'Existing movie' });
    queryClient.setQueryDefaults(movieKeys.detail(movieId), { staleTime: Infinity });
    fireEvent.click(screen.getByText(strings.catalog.editTitle, { selector: 'a' }));
    await waitFor(() => expect(detailReads).toBe(1));
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
    expect(screen.getByText(strings.catalog.loadingTitle)).toBeInTheDocument();
    freshResponse.release(json(freshMovie));
    expect(await screen.findByLabelText(strings.catalog.description)).toHaveValue(freshMovie.description);
    expect(screen.getByLabelText(strings.catalog.removeGenre("Comedy"))).toBeInTheDocument();
    change(strings.catalog.title, 'Retitled after a fresh GET');
    fireEvent.click(screen.getByText(strings.common.saveChanges, { selector: 'button' }));
    expect(await screen.findByText(strings.catalog.updated)).toBeInTheDocument();
    expect(JSON.parse(String(mutations()[0][1]?.body))).toMatchObject({
      description: freshMovie.description, genreIds: [adminGenres[2].id]
    });
  });

  it('reopens Edit with Archived status after Cancel and Archive, without republishing on a metadata save', async () => {
    let serverMovie = movieDetail();
    serve((url, init) => {
      if (url.pathname === '/api/v1/admin/titles') return adminPage(serverMovie);
      if (url.pathname !== `/api/v1/admin/titles/${movieId}`) return undefined;
      if (init?.method === 'DELETE') {
        serverMovie = { ...serverMovie, status: 'ARCHIVED' };
        return new Response(null, { status: 204 });
      }
      if (init?.method === 'PUT') {
        serverMovie = { ...serverMovie, ...JSON.parse(String(init.body)), version: '5', people: serverMovie.people };
      }
      return json(serverMovie);
    });
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    await screen.findByLabelText(strings.catalog.title);
    fireEvent.click(screen.getByText(strings.common.cancel, { selector: 'a' }));
    fireEvent.click(await screen.findByRole('button', { name: /Thao tác cho Existing movie/ }));
    fireEvent.click(await screen.findByLabelText(strings.catalog.archiveAction("Existing movie")));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(await screen.findByLabelText(strings.catalog.editAction("Existing movie")));
    expect(await screen.findByLabelText(strings.catalog.status)).toHaveValue('ARCHIVED');
    expect(screen.getByText(strings.catalog.archivedHelp)).toBeInTheDocument();
    change(strings.catalog.description, 'Metadata update while the movie stays archived.');
    fireEvent.click(screen.getByText(strings.common.saveChanges, { selector: 'button' }));
    expect(await screen.findByText(strings.catalog.updated)).toBeInTheDocument();
    expect(JSON.parse(String(mutations()[0][1]?.body)).status).toBe('ARCHIVED');
    expect(serverMovie.status).toBe('ARCHIVED');
  });

  it('keeps a published film published when its type is changed and changed back', async () => {
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    expect(await screen.findByLabelText(strings.catalog.status)).toHaveValue('PUBLISHED');
    change('Loại nội dung', 'TV_SEASON');
    expect(screen.getByLabelText(strings.catalog.status)).toHaveValue('PUBLISHED');
    change(strings.series.expected, '0');
    fireEvent.click(screen.getByText(strings.common.saveChanges, { selector: 'button' }));
    await waitFor(() => expect(errorSummary()).toHaveFocus());
    expect(screen.getByLabelText(strings.series.expected)).toHaveAttribute('aria-invalid', 'true');
    expect(mutations()).toHaveLength(0);

    change('Loại nội dung', 'MOVIE');
    fireEvent.click(screen.getByText(strings.common.saveChanges, { selector: 'button' }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(JSON.parse(String(mutations()[0][1]?.body)).status).toBe('PUBLISHED');
  });

  it('caches the saved detail before a cancelled refetch and waits for a fresh GET on reopening', async () => {
    let serverMovie = movieDetail();
    let saved = false;
    const delayedReads: ReturnType<typeof deferredResponse>[] = [];
    serve((url, init) => {
      if (url.pathname === '/api/v1/admin/titles') return adminPage(serverMovie);
      if (url.pathname !== `/api/v1/admin/titles/${movieId}`) return undefined;
      if (init?.method === 'PUT') {
        serverMovie = { ...serverMovie, ...JSON.parse(String(init.body)), version: '5', people: serverMovie.people };
        saved = true;
        return json(serverMovie);
      }
      if (saved) {
        const response = deferredResponse();
        delayedReads.push(response);
        return response.promise;
      }
      return json(serverMovie);
    });
    const { queryClient } = renderForm({ path: `/admin/titles/${movieId}/edit` });
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'The saved title');
    fireEvent.click(screen.getByText(strings.common.saveChanges, { selector: 'button' }));
    expect(await screen.findByText(strings.catalog.updated)).toBeInTheDocument();
    expect(queryClient.getQueryData<MovieDetail>(movieKeys.adminDetail(movieId))?.title).toBe('The saved title');
    const previousReads = delayedReads.length;
    fireEvent.click(await screen.findByLabelText(strings.catalog.editAction("The saved title")));
    await waitFor(() => expect(delayedReads.length).toBeGreaterThan(previousReads));
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
    for (const response of delayedReads) response.release(json(serverMovie));
    expect(await screen.findByLabelText(strings.catalog.title)).toHaveValue('The saved title');
    expect(queryClient.getQueryData<MovieDetail>(movieKeys.adminDetail(movieId))?.title).toBe('The saved title');
  });

  it('keeps the initial archived status and its option when a background refresh returns Published', async () => {
    let currentStatus: MovieDetail['status'] = 'ARCHIVED';
    serve((url, init) => url.pathname === `/api/v1/admin/titles/${movieId}` && !init?.method
      ? json(movieDetail({ status: currentStatus })) : undefined);
    const { queryClient } = renderForm({ path: `/admin/titles/${movieId}/edit` });
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'Unsaved archived title');
    currentStatus = 'PUBLISHED';
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: movieKeys.adminDetail(movieId), exact: true });
    });
    await waitFor(() => expect(queryClient.getQueryData<MovieDetail>(movieKeys.adminDetail(movieId))?.status).toBe('PUBLISHED'));
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('Unsaved archived title');
    const status = screen.getByLabelText(strings.catalog.status);
    expect(status).toHaveValue('ARCHIVED');
    expect(within(status).getByRole('option', { name: strings.catalog.archivedCurrent })).toBeInTheDocument();
    expect(screen.getByText(strings.catalog.archivedHelp)).toBeInTheDocument();
    fireEvent.click(screen.getByText(strings.common.saveChanges, { selector: 'button' }));
    expect(await screen.findByText(strings.catalog.updated)).toBeInTheDocument();
    expect(JSON.parse(String(mutations()[0][1]?.body))).toMatchObject({ title: 'Unsaved archived title', status: 'ARCHIVED' });
  });

  it('never pairs another title’s form or artwork with the requested edit URL', async () => {
    serve(url => url.pathname === `/api/v1/admin/titles/${movieId}`
      ? json(movieDetail({ id: directorId, title: 'Another movie' })) : undefined);
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    expect(await screen.findByRole('heading', { name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
    expect(screen.queryByText('Another movie')).not.toBeInTheDocument();
    expect(mutations()).toHaveLength(0);
  });

  it('rejects an invalid edit UUID without calling any API', async () => {
    renderForm({ path: '/admin/titles/not-a-uuid/edit' });
    expect(await screen.findByRole('heading', { name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: strings.catalog.backToTitles })).toHaveAttribute('href', '/admin/titles');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([400, 404])('shows movie not found when the detail API responds %s', async (status) => {
    serve((url) => url.pathname === `/api/v1/admin/titles/${movieId}`
      ? apiError(status, 'TITLE_NOT_FOUND')
      : undefined);
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    expect(await screen.findByRole('heading', { name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
  });

  it('shows Forbidden when detail access is denied by the server', async () => {
    serve((url) => url.pathname === `/api/v1/admin/titles/${movieId}` ? apiError(403, 'FORBIDDEN') : undefined);
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeInTheDocument();
    expect(screen.queryByText(strings.common.saveChanges, { selector: 'button' })).not.toBeInTheDocument();
  });

  it('shows Forbidden when saving is denied, without an unsaved changes prompt', async () => {
    serve((_url, init) => init?.method === 'POST' ? apiError(403, 'FORBIDDEN') : undefined);
    renderForm();
    await fillCreate();
    fireEvent.click(screen.getByText(studio.draftBack, { selector: 'button' }));
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows Movie not found when the edit PUT reports that the movie disappeared', async () => {
    serve((_url, init) => init?.method === 'PUT' ? apiError(404, 'MOVIE_NOT_FOUND') : undefined);
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    fireEvent.click(await screen.findByText(strings.common.saveChanges, { selector: 'button' }));
    expect(await screen.findByRole('heading', { name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: strings.catalog.titleSaveFailed })).not.toBeInTheDocument();
  });

  it('keeps the edit draft and focuses the franchise error when the selected franchise disappeared', async () => {
    const franchiseId = 'cf6bc2b3-2690-4e99-ae60-c58d52b37faf';
    serve((url, init) => {
      if (init?.method === 'PUT') return apiError(404, 'FRANCHISE_NOT_FOUND', undefined, 'stale-franchise');
      if (url.pathname === `/api/v1/admin/titles/${movieId}`) {
        return json({ ...movieDetail({ franchise: { id: franchiseId, name: 'Old franchise', order: 1 } }),
          franchiseRole: 'MAIN' });
      }
      if (url.pathname === '/api/v1/admin/franchises') {
        return json({ items: [], page: { page: 0, size: 100, totalElements: 0, totalPages: 0 } });
      }
      return undefined;
    });
    renderForm({ path: `/admin/titles/${movieId}/edit` });
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'Keep this title draft');
    fireEvent.click(screen.getByText(strings.common.saveChanges, { selector: 'button' }));
    await screen.findByRole('heading', { name: strings.catalog.titleSaveFailed });
    const summary = errorSummary();
    expect(summary).toHaveFocus();
    expect(summary).toHaveTextContent(strings.common.requestIdText('stale-franchise'));
    const franchise = screen.getByLabelText(strings.admin.franchises);
    expect(franchise).toHaveValue(franchiseId);
    expect(screen.getByLabelText(strings.admin.partRole)).toHaveValue('MAIN');
    expect(franchise).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(within(summary).getByRole('link', { name: strings.admin.missingFranchiseSelection }));
    expect(franchise).toHaveFocus();
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('Keep this title draft');
  });

  it('shows Forbidden when explicit person creation is denied by the server', async () => {
    serve((url, init) => url.pathname === '/api/v1/admin/people' && init?.method === 'POST'
      ? apiError(403, 'FORBIDDEN') : undefined);
    renderForm();
    fireEvent.click(await screen.findByText(strings.credits.add, { selector: 'button' }));
    change(strings.credits.personAt(1), 'Someone');
    fireEvent.click(screen.getByText(strings.credits.create("Someone"), { selector: 'button' }));
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeInTheDocument();
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('surfaces a forbidden genre editor request as Forbidden for the whole page', async () => {
    serve((url) => url.pathname === '/api/v1/admin/genres' ? apiError(403, 'FORBIDDEN') : undefined);
    renderForm();
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeInTheDocument();
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
  });

  it('surfaces a forbidden people search as Forbidden for the whole page', async () => {
    serve((url) => url.pathname === '/api/v1/admin/people' ? apiError(403, 'FORBIDDEN') : undefined);
    renderForm();
    fireEvent.click(await screen.findByText(strings.credits.add, { selector: 'button' }));
    await searchPerson(strings.credits.personAt(1), 'Someone');
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('registers beforeunload only while there are unsaved changes', async () => {
    renderForm();
    await screen.findByLabelText(strings.catalog.title);
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    change(strings.catalog.title, 'Unsaved movie');
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
    change(strings.catalog.title, '');
    const reverted = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(reverted);
    expect(reverted.defaultPrevented).toBe(false);
  });

  it('warns on Cancel, traps focus, keeps edits on Escape and discards only after confirmation', async () => {
    const { router } = renderForm();
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'Keep this draft');
    const cancel = screen.getByText(strings.common.cancel, { selector: 'a' });
    cancel.focus();
    fireEvent.click(cancel);
    const dialog = await screen.findByRole('dialog', { name: strings.catalog.discardPrompt });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const keep = within(dialog).getByRole('button', { name: strings.catalog.keepEditing });
    const discard = within(dialog).getByRole('button', { name: strings.catalog.discard });
    expect(keep).toHaveFocus();
    fireEvent.keyDown(keep, { key: 'Tab', shiftKey: true });
    expect(discard).toHaveFocus();
    fireEvent.keyDown(discard, { key: 'Tab' });
    expect(keep).toHaveFocus();
    act(() => screen.getByLabelText(strings.catalog.title).focus());
    expect(keep).toHaveFocus();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('Keep this draft');
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    fireEvent.click(await screen.findByText(strings.catalog.discard, { selector: 'button' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/titles'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kho phim' })).toBeInTheDocument();
  });

  it('warns for header navigation and allows the confirmed destination', async () => {
    const { router } = renderForm();
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'Unsaved movie');
    fireEvent.click(screen.getByRole('link', { name: 'Về trang xem phim' }));
    expect(await screen.findByRole('dialog', { name: strings.catalog.discardPrompt })).toBeInTheDocument();
    fireEvent.click(screen.getByText(strings.catalog.discard, { selector: 'button' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/home'));
    await waitFor(() => expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument());
  });

  it('distinguishes signing out from discarding a draft and allows continued editing', async () => {
    serve((url) => url.pathname === '/api/v1/auth/logout' ? new Response(null, { status: 204 }) : undefined);
    renderForm();
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'Keep this draft until sign-out is confirmed');
    chooseAccountAction(strings.auth.signOut);
    const dialog = await screen.findByRole('dialog', { name: r.signOutPrompt });
    expect(dialog).toHaveAccessibleDescription(r.signOutHelp);
    expect(within(dialog).queryByRole('button', { name: strings.catalog.discard })).not.toBeInTheDocument();
    const logoutRequests = () => fetchMock.mock.calls.filter(([input]) => new URL(String(input), 'http://localhost').pathname === '/api/v1/auth/logout');
    expect(logoutRequests()).toHaveLength(0);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: strings.catalog.keepEditing }));
    });
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('Keep this draft until sign-out is confirmed');
    expect(logoutRequests()).toHaveLength(0);
    chooseAccountAction(strings.auth.signOut);
    fireEvent.click(await screen.findByText(strings.auth.signOut, { selector: 'button' }));
    expect(await screen.findByRole('heading', { level: 1, name: strings.auth.signIn })).toBeInTheDocument();
    expect(logoutRequests()).toHaveLength(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('blocks browser Back while dirty and proceeds after the admin confirms', async () => {
    const { router } = renderForm({ entries: ['/account', '/admin/titles/new'] });
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'Unsaved movie');
    await act(async () => {
      await router.navigate(-1);
    });
    expect(await screen.findByRole('dialog', { name: strings.catalog.discardPrompt })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.keepEditing }));
    expect(router.state.location.pathname).toBe('/admin/titles/new');
    expect(screen.getByLabelText(strings.catalog.title)).toHaveValue('Unsaved movie');
    await act(async () => {
      await router.navigate(-1);
    });
    fireEvent.click(await screen.findByText(strings.catalog.discard, { selector: 'button' }));
    expect(await screen.findByRole('heading', { name: strings.settings.heading })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/account');
  });

  it('leaves a clean form without a discard prompt', async () => {
    const { router } = renderForm();
    fireEvent.click(await screen.findByText(strings.common.cancel, { selector: 'a' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/titles'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each(['new', 'edit'] as const)('returns the %s form to its filtered list and replaces the submitted history entry', async (mode) => {
    const listPath = '/admin/titles?status=PUBLISHED&page=2&sort=title';
    serve((url, init) => url.pathname === '/api/v1/admin/titles' && !init?.method
      ? adminPage(movieDetail(), 1)
      : init?.method === 'PUT' ? json(movieDetail({ version: '5', title: 'Saved from filtered list' })) : undefined);
    const { router } = renderForm({ entries: ['/account', listPath] });
    fireEvent.click(mode === 'new'
      ? await screen.findByText(strings.catalog.newTitle, { selector: 'a' })
      : await screen.findByLabelText(strings.catalog.editAction("Existing movie")));
    expect(await screen.findByText(strings.common.cancel, { selector: 'a' })).toHaveAttribute('href', listPath);
    if (mode === 'new') await fillCreate();
    else change(strings.catalog.title, 'Saved from filtered list');
    fireEvent.click(screen.getByText(mode === 'new' ? studio.draftBack : strings.common.saveChanges, { selector: 'button' }));
    expect(await screen.findByText(mode === 'new' ? strings.catalog.created : strings.catalog.updated)).toBeInTheDocument();
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(listPath);
    expect(screen.getByRole('heading', { level: 1, name: 'Kho phim' })).toHaveFocus();
    await act(async () => {
      await router.navigate(-1);
    });
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(listPath);
    expect(screen.queryByLabelText(strings.catalog.title)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not silently drop a typed genre that has not been added before saving', async () => {
    renderForm();
    await fillCreate();
    change(strings.catalog.addGenre, 'Uncommitted genre');
    fireEvent.click(screen.getByText(studio.draftBack, { selector: 'button' }));
    expect(errorSummary()).toHaveTextContent(strings.catalog.unresolvedGenre);
    expect(mutations()).toHaveLength(0);
  });

  it('drops the previous admin draft when another admin signs in', async () => {
    renderForm();
    await screen.findByLabelText(strings.catalog.title);
    change(strings.catalog.title, 'First admin private draft');
    const otherAdmin = { ...admin, id: 'b5f7c0f4-1d2e-4c3b-9a8f-7e6d5c4b3a21', displayName: 'Another admin' };
    persist(otherAdmin, 'other');
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'vod.auth.marker.v2' })));
    await waitFor(() => expect(screen.getByLabelText(strings.catalog.title)).toHaveValue(''));
    expect(screen.getByLabelText(strings.admin.slug)).toHaveValue('');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

function renderForm({ path = '/admin/titles/new', entries, user = admin }: { path?: string; entries?: string[]; user?: UserProfile } = {}) {
  persist(user);
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter([{
    path: '*',
    element: <QueryClientProvider client={queryClient}>
      <AuthProvider redirectToLogin={vi.fn()}><AppRoutes /></AuthProvider>
    </QueryClientProvider>
  }], { initialEntries: entries ?? [path], initialIndex: entries ? entries.length - 1 : 0 });
  const view = render(<RouterProvider router={router} />);
  return { ...view, router, queryClient };
}

async function fillCreate({ title = 'New movie title', description = 'A description.' }: { title?: string; description?: string } = {}) {
  await screen.findByLabelText(strings.catalog.title);
  change(strings.catalog.title, title);
  change(strings.catalog.description, description);
  await waitFor(() => expect(document.querySelector('datalist option')).toBeTruthy());
  change(strings.catalog.addGenre, 'Drama');
  fireEvent.click(screen.getByText(strings.catalog.addGenre, { selector: 'button' }));
}

// Keep real timers for router/Query waits. Fake only this interaction so the 250ms
// people-search debounce is explicit, including the next tick for Query notifications.
async function searchPerson(label: string, value: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    change(label, value);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  } finally {
    vi.useRealTimers();
  }
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function errorSummary(): HTMLElement {
  const summary = screen.getByText(strings.catalog.titleSaveFailed, { selector: 'h2' }).closest<HTMLElement>('[role="alert"]');
  if (!summary) throw new Error('Error summary is missing');
  return summary;
}
function mutations() {
  return fetchMock.mock.calls.filter(([path, init]) => !String(path).includes('/editor-drafts?') && ['POST', 'PUT'].includes(init?.method ?? 'GET'));
}
function persist(user: UserProfile, prefix = '') {
  const response: AuthResponse = { user, accessToken: `${prefix ? `${prefix}-` : ''}access-token`, expiresInSeconds: 900 };
  writeAuthSession(createAuthSession(response), window.localStorage);
}
function chooseAccountAction(name: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(strings.layout.accountMenu) }));
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

function serve(override?: (url: URL, init: RequestInit | undefined) => Response | Promise<Response> | undefined) {
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/editor-drafts')) {
      const payload = init?.method === 'PUT' ? JSON.parse(String(init.body)).payload : null;
      return json({ version: payload ? '1' : '0', savedAt: payload ? '2027-01-01T00:00:00Z' : null, payload });
    }
    const response = override?.(url, init);
    if (response !== undefined) return response;
    if (url.pathname === '/api/v1/admin/genres') return json(adminGenres);
    if (url.pathname === '/api/v1/admin/people') return json({ items: [], page: { page: 0, size: 20, totalPages: 0, totalElements: 0 } });
    if (url.pathname === '/api/v1/admin/titles' && !init?.method) {
      return json({ items: [], page: { page: 0, size: 20, totalPages: 0, totalElements: 0 } });
    }
    if (url.pathname === `/api/v1/admin/titles/${movieId}` || (url.pathname === '/api/v1/admin/titles' && init?.method === 'POST')) return json(movieDetail({ version: init?.method === 'PUT' ? '5' : '4' }), init?.method === 'POST' ? 201 : 200);
    throw new Error(`Unexpected test request ${init?.method ?? 'GET'} ${url.pathname}`);
  });
}
function movieDetail(overrides: Partial<MovieDetail> = {}): MovieDetail {
  return {
    id: movieId, title: 'Existing movie', slug: 'existing-movie', description: 'An existing description.', releaseYear: 2020,
    maturityRating: 'T16', genres: ['Drama', 'Mystery'], people: [
      { personId: actorId, name: 'Existing actor', role: 'ACTOR' }, { personId: directorId, name: 'Existing director', role: 'DIRECTOR' }
    ], posterUrl: null, status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null, videoStatus: null, userRating: null, libraryStatus: null, playbackProgress: null, episode: null, ...overrides
  };
}
function adminPage(movie: MovieDetail, page = 0): Response {
  return json({ items: [movie], page: { page, size: 20, totalElements: page * 20 + 1, totalPages: page + 1 } });
}
function apiError(
  status: number, code: string, fieldErrors?: Array<{ field: string; message: string }>, requestId?: string
) {
  return json({ timestamp: '2026-10-28T00:00:00Z', status, code, message: 'Request could not be completed', fieldErrors, requestId }, status);
}
function deferredResponse() {
  let resolveResponse: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    resolveResponse = resolve;
  });
  return { promise, release: (response: Response) => act(() => resolveResponse(response)) };
}
