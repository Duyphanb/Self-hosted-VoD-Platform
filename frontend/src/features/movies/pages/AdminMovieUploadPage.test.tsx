import { jsonResponse } from '../../../test/http';
import { createTestQueryClient } from '../../../test/queryClient';
import { studio } from '../../../strings/encodingStudio';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { filmEpisodeId, adminTitleJsonResponse as json } from '../../../test/titleWireFixture';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayout } from '../../../components/AppLayout';
import type { AuthResponse, UserProfile } from '../../../lib/api/types';
import { FakeXhr } from '../../../test/fakeXhr';
import { AuthProvider } from '../../auth/AuthContext';
import { AdminRoute } from '../../auth/RouteGuards';
import { createAuthSession} from '../../auth/authStorage';
import { installCookieSession as writeAuthSession } from '../../../test/cookieSession';
import { movieKeys, type MovieDetail } from '../moviesApi';
import { MAX_UPLOAD_SIZE_BYTES } from '../uploadLimits';
import { AdminEpisodesPage } from './AdminContentPages';
import { AdminMovieUploadPage } from './AdminMovieUploadPage';

const movieId = '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';
const assetId = 'd614036c-ff08-4304-b70d-839b793e467e';
const uploadPath = `/admin/titles/${movieId}/video`;
const admin: UserProfile = { id: '3fcf25c2-f096-4462-ae63-4ba4702a9078', email: 'admin@example.com',
  displayName: 'Admin', roles: ['ROLE_USER', 'ROLE_ADMIN'] };
const fetchMock = vi.fn<typeof fetch>();

describe('AdminMovieUploadPage through the data router', () => {
  beforeEach(() => {
    FakeXhr.instances = [];
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    serve();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects a non-canonical route id with no requests', async () => {
    renderUpload({ path: '/admin/titles/not-a-uuid/video' });
    expect(await screen.findByRole('heading', { name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeXhr.instances.length).toBe(0);
  });

  it('does not automatically upload on a StrictMode mount', async () => {
    renderUpload({ strict: true });
    await screen.findByLabelText(strings.upload.file);
    expect(FakeXhr.instances.length).toBe(0);
    expect(uploadButton()).toBeDisabled();
  });

  it('labels the empty file picker and keeps Upload disabled until a valid selection', async () => {
    renderUpload();
    const input = await screen.findByLabelText(strings.upload.file);
    expect(input).toHaveAttribute('accept', '.mp4,.mov,.mkv,.webm');
    expect(screen.getByText(strings.upload.noFile)).toBeInTheDocument();
    expect(uploadButton()).toBeDisabled();
    const baseline = fetchMock.mock.calls.length;
    choose(new File(['text'], 'note.txt', { type: 'text/plain' }));
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('MP4, MOV, MKV hoặc WebM');
    expect(uploadButton()).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(baseline);
    expect(FakeXhr.instances.length).toBe(0);
    choose();
    expect(uploadButton()).toBeEnabled();
  });

  it('rejects an empty or over-limit file without a submit GET or XHR', async () => {
    renderUpload();
    await screen.findByLabelText(strings.upload.file);
    const baseline = fetchMock.mock.calls.length;
    choose(new File([], 'empty.mp4', { type: 'video/mp4' }));
    expect(screen.getByRole('alert')).toHaveTextContent(strings.upload.emptyFile);
    const oversize = video();
    Object.defineProperty(oversize, 'size', { value: MAX_UPLOAD_SIZE_BYTES + 1 });
    choose(oversize);
    expect(screen.getByRole('alert')).toHaveTextContent('2.048 MiB');
    expect(uploadButton()).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(baseline);
    expect(FakeXhr.instances.length).toBe(0);
  });

  it('does a fresh canonical GET before every click even with cached detail, and never lists video assets or refreshes a valid token', async () => {
    const observations: number[] = [];
    serve(() => {
      observations.push(FakeXhr.instances.length);
      return json(detail());
    });
    const { queryClient } = renderUpload({ path: `/admin/titles/${movieId.toUpperCase()}/video`, cached: detail() });
    await screen.findByLabelText(strings.upload.file);
    choose();
    fireEvent.click(uploadButton());
    await waitFor(() => expect(FakeXhr.instances.length).toBe(1));
    expect(observations[observations.length - 1]).toBe(0);
    respondError(409, 'VIDEO_UPLOAD_IN_PROGRESS');
    await outcome(strings.upload.alreadySending);
    expect(uploadButton()).toBeEnabled();
    fireEvent.click(uploadButton());
    await waitFor(() => expect(FakeXhr.instances.length).toBe(2));
    expect(observations[observations.length - 1]).toBe(1);
    expect(fetchMock.mock.calls.every(([url]) => String(url) === `/api/v1/admin/titles/${movieId}`)).toBe(true);
    expect(queryClient.getQueryData(movieKeys.adminDetail(movieId))).toBeDefined();
    expect(FakeXhr.instances[1].url).toBe(`/api/v1/admin/episodes/${filmEpisodeId(movieId)}/video`);
  });

  const secondMovie = '9a9e4ff8-128e-42a7-8bd2-6ee9643defb2';
  const series = [movieId, secondMovie].map((id, index) => ({
    ...detail({ id, title: ['Phim thứ nhất', 'Phim thứ hai'][index], contentType: 'TV_SEASON', slug: 'phim-' + index }),
    episodeCount: 3, playableEpisodeCount: 0, availability: 'UNAVAILABLE', expectedEpisodeCount: null
  }));

  it.each(series)('distinguishes direct upload links for same-named parents by $slug', async parent => {
    const sameName = { ...parent, title: 'Chuyến tàu', releaseYear: null };
    const episode = { id: filmEpisodeId(parent.id), titleId: parent.id, ordinal: 1, displayLabel: '1',
      name: 'Gặp lại', status: 'DRAFT', videoStatus: null };
    fetchMock.mockResolvedValueOnce(json(episode)).mockResolvedValueOnce(json(sameName));
    const list = `/admin/titles/${parent.id}/episodes`;
    renderUpload({ path: list + '/' + episode.id + '/video' });
    await screen.findByLabelText(strings.upload.file);
    expect(screen.getByRole('heading', { level: 1, name: 'Chuyến tàu' })).toBeVisible();
    expect(screen.getByText('Mã phim ' + parent.slug)).toBeVisible();
    expect(screen.getByText('Tập 1 · Gặp lại')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Về danh sách tập' })).toHaveAttribute('href', list);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(series)('keeps the selected parent $title from list to upload and back', async parent => {
    const list = `/admin/titles/${parent.id}/episodes`;
    const episode = { id: filmEpisodeId(parent.id), titleId: parent.id, ordinal: 1, displayLabel: 'SP1',
      name: 'Gặp lại', status: 'DRAFT', videoStatus: null };
    const other = { ...episode, id: assetId, ordinal: 2, displayLabel: null, name: null };
    const duplicate = { ...episode, id: '5587386c-97d3-441e-9eb2-18de025fab29', ordinal: 3 };
    const episodePath = '/api/v1/admin/episodes/' + episode.id;
    const parentPath = '/api/v1/admin/titles/' + parent.id;
    fetchMock.mockImplementation(async input => {
      if (String(input).includes('/editor-drafts?')) return json({ version: '0', payload: null, savedAt: null });
      if (String(input) === parentPath) return json(parent);
      if (String(input) === episodePath) return json(episode);
      if (String(input) === '/api/v1' + list + '?page=0&size=100') return json({
        orderVersion: '7', items: [episode, other, duplicate], page: { page: 0, size: 100, totalPages: 1, totalElements: 3 }
      });
      throw new Error('Unexpected request');
    });
    const { router } = renderUpload({ path: list });
    const prefix = strings.admin.upload + ' · ' + parent.title + ' · ';
    const suffix = ' · 2026 · Mã phim ' + parent.slug;
    await screen.findByText('2026 · Mã phim ' + parent.slug);
    const link = await screen.findByRole('link', { name: prefix + 'Thứ tự 1 · Tập SP1 · Gặp lại' + suffix });
    expect(screen.getByRole('link', { name: prefix + 'Thứ tự 3 · Tập SP1 · Gặp lại' + suffix }))
      .toHaveAttribute('href', list + '/' + duplicate.id + '/video');
    expect(screen.getByRole('link', { name: prefix + 'Tập 2' + suffix })).toHaveAttribute('href', list + '/' + assetId + '/video');
    fireEvent.click(link);
    await screen.findByLabelText(strings.upload.file);
    expect(screen.getByRole('heading', { level: 1, name: parent.title })).toBeVisible();
    expect(screen.getByText('2026 · Mã phim ' + parent.slug)).toBeVisible();
    expect(screen.getByText('Thứ tự 1 · Tập SP1 · Gặp lại')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByRole('link', { name: 'Về danh sách tập' }));
    expect(await screen.findByRole('heading', { level: 1, name: parent.title })).toBeVisible();
    expect(router.state.location.pathname).toBe(list);
  });

  it.each([
    ['bad title', 'invalid', assetId, 0],
    ['bad episode', movieId, 'invalid', 0],
    ['wrong parent', secondMovie, assetId, 1],
    ['wrong episode', movieId, filmEpisodeId(movieId), 1]
  ] as const)('blocks %s before reading parent detail', async (_, parent, episode, count) => {
    fetchMock.mockImplementation(async () => json({ id: assetId, titleId: movieId, ordinal: 1 }));
    renderUpload({ path: `/admin/titles/${parent}/episodes/${episode}/video` });
    await screen.findByRole('heading', { name: strings.layout.notFound });
    expect(fetchMock).toHaveBeenCalledTimes(count);
    expect(screen.queryByLabelText(strings.upload.file)).not.toBeInTheDocument();
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it.each(['forbidden', 'wrong id'])('does not offer a file picker for a parent with %s', async failure => {
    fetchMock.mockResolvedValueOnce(json({ id: assetId, titleId: movieId, ordinal: 1 }))
      .mockResolvedValueOnce(failure === 'forbidden' ? apiError(403, 'FORBIDDEN') : json(series[1]));
    renderUpload({ path: `/admin/titles/${movieId}/episodes/${assetId}/video` });
    const name = failure === 'forbidden' ? strings.layout.accessForbidden : strings.catalog.titleMissing;
    expect(await screen.findByRole('heading', { name })).toBeVisible();
    expect(screen.queryByLabelText(strings.upload.file)).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('handles a missing episode on submit with a link to its own episode list', async () => {
    const list = `/admin/titles/${movieId}/episodes`;
    fetchMock.mockResolvedValueOnce(json({ id: assetId, titleId: movieId, ordinal: 7, name: null, status: 'DRAFT', videoStatus: null }))
      .mockResolvedValueOnce(json(series[0]))
      .mockResolvedValueOnce(apiError(404, 'EPISODE_NOT_FOUND'));
    renderUpload({ path: list + '/' + assetId + '/video' });
    expect(await screen.findByText('Tập 7')).toBeVisible();
    choose();
    fireEvent.click(uploadButton());
    await screen.findByRole('heading', { name: strings.catalog.titleMissing });
    expect(screen.getByRole('link', { name: 'Về danh sách tập' })).toHaveAttribute('href', list);
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it.each(['parent', 'episode'])('keeps the accepted receipt through a slow or failed %s refresh', async resource => {
    const episode = { id: assetId, titleId: movieId, ordinal: 1, name: 'Gặp lại', status: 'DRAFT', videoStatus: null };
    const reload = deferred<Response>();
    const list = `/admin/titles/${movieId}/episodes`;
    let episodeReads = 0;
    let parentReads = 0;
    fetchMock.mockImplementation(async input => {
      if (String(input).includes('/editor-drafts?')) return json({ version: '0', payload: null, savedAt: null });
      if (String(input) === '/api/v1/admin/titles/' + movieId) {
        parentReads += 1;
        return parentReads === 2 && resource === 'parent' ? reload.promise : json(series[0]);
      }
      if (String(input) === '/api/v1' + list + '?page=0&size=100') {
        return json({ orderVersion: '7', items: [episode], page: { page: 0, size: 100, totalPages: 1, totalElements: 1 } });
      }
      expect(String(input)).toBe('/api/v1/admin/episodes/' + assetId);
      episodeReads += 1;
      return episodeReads === 3 && resource === 'episode' ? reload.promise : json(episode);
    });
    const { queryClient } = renderUpload({ path: list });
    fireEvent.click(await screen.findByRole('link', { name: /^Tải video lên · / }));
    await start();
    expect(parentReads).toBe(1);
    expect(episodeReads).toBe(2);
    const accepted = { videoAssetId: filmEpisodeId(movieId), status: 'QUEUED' };
    act(() => FakeXhr.instances[0].respond(202, JSON.stringify(accepted)));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(7));
    const message = strings.upload.accepted(strings.videoStatuses.QUEUED);
    const receipt = await outcome(message);
    await waitFor(() => expect(queryClient.isFetching()).toBe(1));
    reload.resolve(apiError(503, 'UNAVAILABLE'));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(await outcome(message)).toBe(receipt);
    expect(FakeXhr.instances).toHaveLength(1);
  });

  it('checks the explicitly selected series episode before opening the upload request', async () => {
    const episodeId = filmEpisodeId(movieId);
    const detailPath = `/api/v1/admin/episodes/${episodeId}`;
    const route = `/admin/titles/${movieId}/episodes/${episodeId}/video`;
    const observed: number[] = [];
    fetchMock.mockImplementation(async input => {
      if (String(input) === '/api/v1/admin/titles/' + movieId) return json(series[0]);
      expect(String(input)).toBe(detailPath);
      observed.push(FakeXhr.instances.length);
      return json({
        id: episodeId, titleId: movieId, ordinal: 2, name: 'Tập thử', status: 'DRAFT', videoStatus: null
      });
    });
    renderUpload({ path: route });
    await start();
    expect(screen.getByRole('heading', { level: 1, name: series[0].title })).toBeVisible();
    expect(screen.getByText('2026 · Mã phim phim-0')).toBeVisible();
    expect(screen.getByText('Tập 2 · Tập thử')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(observed).toEqual([0, 0]);
    expect(FakeXhr.instances[0].url).toBe(`${detailPath}/video`);
  });

  it('sends nothing when the click-time check finds the episode under another title', async () => {
    const episodeId = filmEpisodeId(movieId);
    const otherTitleId = '0f0e0d0c-0b0a-4908-8706-050403020100';
    const route = `/admin/titles/${movieId}/episodes/${episodeId}/video`;
    let reads = 0;
    fetchMock.mockImplementation(async input => {
      if (String(input) === '/api/v1/admin/titles/' + movieId) return json(series[0]);
      reads += 1;
      // The page load sees the expected title; the check made by the click sees another one.
      const titleId = reads === 1 ? movieId : otherTitleId;
      return json({ id: episodeId, titleId, ordinal: 2, name: 'Tập thử', status: 'DRAFT', videoStatus: null });
    });
    renderUpload({ path: route });
    await screen.findByLabelText(strings.upload.file);
    choose();
    fireEvent.click(uploadButton());
    await screen.findByText(/Không tìm thấy tập trong tựa phim này/);
    expect(reads).toBe(2);
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it.each(['PUBLISHED', 'ARCHIVED'] as const)('requires withdrawal of a %s movie before upload', async status => {
    serve(() => json(detail({ status })));
    renderUpload();
    expect(await screen.findByLabelText(strings.upload.file)).toBeDisabled();
    expect(uploadButton()).toBeDisabled();
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it('rechecks movie draft status after the click before sending any multipart data', async () => {
    let requests = 0;
    serve(() => json(detail({ status: ++requests === 1 ? 'DRAFT' : 'PUBLISHED' })));
    renderUpload();
    await screen.findByLabelText(strings.upload.file);
    choose();
    fireEvent.click(uploadButton());
    await outcome(studio.mustWithdraw);
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it.each(['QUEUED', 'PROCESSING', 'READY', 'FAILED', null] as const)('never gates upload on videoStatus %s', async (videoStatus) => {
    serve(() => json(detail({ videoStatus })));
    renderUpload();
    // Draft and archived titles have no viewer page, so this is where an admin sees a FAILED encode.
    expect(await screen.findByText(`${strings.upload.videoStatusLabel} ${videoStatus === null ? strings.common.none : strings.videoStatuses[videoStatus]}`)).toBeInTheDocument();
    await start();
    expect(FakeXhr.instances.length).toBe(1);
  });

  it.each(['404', '403', '500', 'network', 'invalid'])('a submit-time GET %s failure sends no body and reaches a focused outcome', async (failure) => {
    let count = 0;
    serve(() => {
      if (++count === 1) return json(detail());
      if (failure === 'network') return Promise.reject(new TypeError('Connection lost'));
      if (failure === 'invalid') return json({});
      return apiError(Number(failure), failure === '404' ? 'MOVIE_NOT_FOUND' : 'CHECK_FAILED');
    });
    renderUpload();
    await screen.findByLabelText(strings.upload.file);
    choose();
    fireEvent.click(uploadButton());
    const heading = await screen.findByRole('heading', { name: failure === '404' ? strings.catalog.titleMissing : failure === '403' ? strings.layout.accessForbidden : strings.upload.checkFailed });
    await waitFor(() => expect(document.activeElement?.contains(heading)).toBe(true));
    expect(FakeXhr.instances.length).toBe(0);
    if (!['404', '403'].includes(failure)) expect(uploadButton()).toBeEnabled();
  });

  it('unmounts during a deferred checking GET without starting a late XHR', async () => {
    const check = deferred<Response>();
    let calls = 0;
    serve(() => ++calls === 1 ? json(detail()) : check.promise);
    const view = renderUpload();
    await screen.findByLabelText(strings.upload.file);
    choose();
    fireEvent.click(uploadButton());
    await screen.findByText(strings.upload.checking);
    view.unmount();
    await act(async () => {
      check.resolve(json(detail()));
      await check.promise;
    });
    expect(FakeXhr.instances.length).toBe(0);
  });

  it('disables its controls during checking, sending and saving, suppresses duplicate clicks, and preserves focus', async () => {
    const check = deferred<Response>();
    let calls = 0;
    serve(() => ++calls === 1 ? json(detail()) : check.promise);
    renderUpload();
    const input = await screen.findByLabelText(strings.upload.file);
    choose();
    uploadButton().focus();
    fireEvent.click(uploadButton());
    fireEvent.click(uploadButton());
    expect(uploadButton()).toBeDisabled();
    expect(input).toBeDisabled();
    expect(screen.getByRole('status', { name: strings.upload.status })).toHaveFocus();
    expect(screen.queryByText(strings.upload.cancelUpload, { selector: 'button' })).not.toBeInTheDocument();
    await act(async () => {
      check.resolve(json(detail()));
      await check.promise;
    });
    await waitFor(() => expect(FakeXhr.instances.length).toBe(1));
    expect(FakeXhr.instances[0].sendCount).toBe(1);
    act(() => FakeXhr.instances[0].progress(996, 1000));
    expect(screen.getByText(strings.upload.sent(99))).toBeInTheDocument();
    screen.getByText(strings.upload.cancelUpload, { selector: 'button' }).focus();
    act(() => FakeXhr.instances[0].finishBody(1000, { load: false }));
    expect(screen.getByText(strings.upload.saving)).toBeInTheDocument();
    expect(screen.queryByText(strings.upload.cancelUpload, { selector: 'button' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: strings.upload.status })).toHaveFocus();
    expect(uploadButton()).toBeDisabled();
    expect(input).toBeDisabled();
  });

  it('switches to saving on upload load when progress length was not computable', async () => {
    renderUpload();
    await start();
    act(() => FakeXhr.instances[0].progress(50, 0, false));
    expect(screen.getByText(strings.upload.sending)).toBeInTheDocument();
    act(() => FakeXhr.instances[0].uploadLoad(100));
    expect(screen.getByText(strings.upload.saving)).toBeInTheDocument();
  });

  it.each([false, true])('upload 401 with bodySent=%s shows session expired, keeps the selection, and never refreshes or replays', async (sent) => {
    renderUpload();
    await start();
    if (sent) act(() => FakeXhr.instances[0].finishBody(100));
    const requests = fetchMock.mock.calls.length;
    respondError(401, 'UNAUTHORIZED');
    await outcome(strings.upload.sessionExpired);
    expect(uploadButton()).toBeEnabled();
    expect(screen.queryByText(strings.upload.noFile)).not.toBeInTheDocument();
    expect(FakeXhr.instances.length).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(requests);
  });

  it('refreshes only a submit GET 401 and then sends exactly one upload', async () => {
    let movieCalls = 0;
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === '/api/v1/auth/refresh') return json({ user: admin, accessToken: 'renewed-access', expiresInSeconds: 900 });
      if (String(input) === `/api/v1/admin/titles/${movieId}`) return ++movieCalls === 2 ? apiError(401, 'UNAUTHORIZED') : json(detail());
      throw new Error('Unexpected request in upload refresh test');
    });
    renderUpload();
    await start();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/v1/auth/refresh').length).toBe(1);
    expect(movieCalls).toBe(3);
    expect(FakeXhr.instances.length).toBe(1);
    expect(FakeXhr.instances[0].sendCount).toBe(1);
  });

  it('Cancel aborts once, keeps the file, focuses a conditional cancelled outcome and does not imply server rollback', async () => {
    renderUpload();
    await start();
    fireEvent.click(screen.getByText(strings.upload.cancelUpload, { selector: 'button' }));
    const panel = await outcome(strings.upload.cancelled);
    expect(panel).toHaveTextContent(strings.upload.cancelled);
    expect(panel.textContent?.split(strings.upload.cancelCaveat).length).toBe(2);
    guidance(panel);
    expect(FakeXhr.instances[0].abortCount).toBe(1);
    expect(FakeXhr.instances.length).toBe(1);
    expect(uploadButton()).toBeEnabled();
    expect(screen.queryByText(strings.upload.saving)).not.toBeInTheDocument();
  });

  it('a cancellation that settles after the body was fully sent is unknown', async () => {
    renderUpload();
    await start();
    FakeXhr.instances[0].deferAbort = true;
    fireEvent.click(screen.getByText(strings.upload.cancelUpload, { selector: 'button' }));
    act(() => {
      FakeXhr.instances[0].finishBody(100);
      FakeXhr.instances[0].fail('abort');
    });
    guidance(await outcome(strings.upload.unknownOutcome));
  });

  it.each([false, true])('status 0 with bodySent=%s has optional request details and no automatic replay', async (sent) => {
    renderUpload();
    await start();
    if (sent) act(() => FakeXhr.instances[0].finishBody(100));
    act(() => FakeXhr.instances[0].fail('error'));
    const panel = await outcome(sent ? strings.upload.unknownOutcome : strings.upload.tooLargeOrOffline);
    expect(panel).not.toHaveTextContent(strings.common.requestId);
    expect(uploadButton().hasAttribute('disabled')).toBe(sent);
    expect(FakeXhr.instances.length).toBe(1);
  });

  it.each([[502, 'UPSTREAM_UNAVAILABLE'], [503, 'UPSTREAM_UNAVAILABLE'], [504, 'UPSTREAM_TIMEOUT'],
    [500, 'UPLOAD_OUTCOME_UNKNOWN'], [500, 'INTERNAL_ERROR'], [500, 'UNMAPPED'], [503, 'UPLOAD_DATABASE_ERROR']] as const)(
    'classifies %s/%s as unknown with requestId and conditional re-upload guidance', async (status, code) => {
      renderUpload();
      await start();
      respondError(status, code);
      const panel = await outcome(strings.upload.unknownOutcome);
      expect(panel).toHaveTextContent(strings.common.requestIdText("upload-test-request"));
      guidance(panel);
      expect(uploadButton()).toBeDisabled();
      fireEvent.click(screen.getByLabelText(studio.replace));
      expect(uploadButton()).toBeEnabled();
      expect(FakeXhr.instances.length).toBe(1);
    });

  it.each([
    [503, 'AUTH_STATE_UNAVAILABLE', strings.upload.authUnavailable],
    [503, 'UPLOAD_CAPACITY_UNAVAILABLE', strings.upload.capacityUnavailable],
    [503, 'UPLOAD_STORAGE_UNAVAILABLE', strings.upload.storageUnavailable],
    [500, 'UPLOAD_DATABASE_ERROR', strings.upload.databaseUnavailable]
  ] as const)(
    'classifies %s/%s as not accepted and only retries on a new click', async (status, code, message) => {
      renderUpload();
      await start();
      respondError(status, code);
      const panel = await outcome(message);
      expect(panel).toHaveTextContent(strings.upload.retryManually);
      expect(panel).toHaveTextContent(strings.common.requestIdText('upload-test-request'));
      expect(FakeXhr.instances.length).toBe(1);
      fireEvent.click(uploadButton());
      await waitFor(() => expect(FakeXhr.instances.length).toBe(2));
    });

  it.each([[400, 'UNSUPPORTED_VIDEO_TYPE', strings.upload.invalidVideo], [413, 'PAYLOAD_TOO_LARGE', strings.upload.requestTooLarge(2048)],
    [409, 'VIDEO_UPLOAD_IN_PROGRESS', strings.upload.alreadySending]] as const)(
    'shows a focused specific %s/%s rejection', async (status, code, message) => {
      renderUpload();
      await start();
      respondError(status, code);
      await outcome(message);
      if (status === 413) expect(uploadButton()).toBeDisabled();
      else expect(uploadButton()).toBeEnabled();
    });

  it('a non-ApiError 400 and non-JSON 500 do not invent Request ID details', async () => {
    renderUpload();
    await start();
    act(() => FakeXhr.instances[0].respond(400, '<html>Bad request</html>'));
    expect(await outcome(strings.upload.rejected)).not.toHaveTextContent(strings.common.requestId);
    fireEvent.click(uploadButton());
    await waitFor(() => expect(FakeXhr.instances.length).toBe(2));
    act(() => FakeXhr.instances[1].respond(500, '<html>Error</html>'));
    expect(await outcome(strings.upload.unknownOutcome)).not.toHaveTextContent(strings.common.requestId);
  });

  it.each([undefined, 'invalid'])('accepts 202 with %s optional/undecodable body and clears the selection', async (variant) => {
    const { queryClient } = renderUpload();
    await start();
    const invalidation = vi.spyOn(queryClient, 'invalidateQueries');
    act(() => FakeXhr.instances[0].respond(202, variant === 'invalid' ? 'unreadable' : JSON.stringify({ videoAssetId: assetId, status: 'QUEUED' })));
    const panel = await outcome(variant === 'invalid' ? strings.upload.acceptedUnknown : strings.upload.accepted(strings.videoStatuses.QUEUED));
    guidance(panel);
    expect(screen.getByText(strings.upload.noFile)).toBeInTheDocument();
    expect(uploadButton()).toBeDisabled();
    expect(invalidation).toHaveBeenCalledWith({ queryKey: movieKeys.all });
  });

  it('a 200 is unknown rather than accepted', async () => {
    renderUpload();
    await start();
    act(() => FakeXhr.instances[0].respond(200, JSON.stringify({ videoAssetId: assetId, status: 'QUEUED' })));
    await outcome(strings.upload.unknownOutcome);
    expect(uploadButton()).toBeDisabled();
  });

  it('lost replacement response stays unknown even when a later detail refresh still says READY', async () => {
    serve(() => json(detail({ videoStatus: 'READY' })));
    const { queryClient } = renderUpload();
    await start();
    act(() => {
      FakeXhr.instances[0].finishBody(100);
      FakeXhr.instances[0].fail('error');
    });
    guidance(await outcome(strings.upload.unknownOutcome));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: movieKeys.all });
    });
    expect(screen.getByRole('heading', { name: strings.upload.unknownOutcome })).toBeInTheDocument();
    expect(FakeXhr.instances.length).toBe(1);
  });

  it.each([false, true])('a superseded upload session bodySent=%s ends in a focused terminal state', async (sent) => {
    renderUpload();
    await start();
    persist('replacement');
    if (sent) act(() => FakeXhr.instances[0].finishBody(100));
    act(() => FakeXhr.instances[0].respond(202, JSON.stringify({ videoAssetId: assetId, status: 'QUEUED' })));
    await outcome(sent ? strings.upload.unknownOutcome : strings.upload.sessionChanged);
    expect(uploadButton().hasAttribute('disabled')).toBe(sent);
  });

  it('a superseded checking GET terminates without sending a body', async () => {
    const check = deferred<Response>();
    let calls = 0;
    serve(() => ++calls === 1 ? json(detail()) : check.promise);
    renderUpload();
    await screen.findByLabelText(strings.upload.file);
    choose();
    fireEvent.click(uploadButton());
    persist('replacement');
    await act(async () => {
      check.resolve(json(detail()));
      await check.promise;
    });
    await outcome(strings.upload.sessionChanged);
    expect(uploadButton()).toBeEnabled();
    expect(FakeXhr.instances.length).toBe(0);
  });

  it('lets a saving upload finish after unmount and invalidates accepted queries without aborting it', async () => {
    const { queryClient, unmount } = renderUpload();
    await start();
    const invalidation = vi.spyOn(queryClient, 'invalidateQueries');
    act(() => FakeXhr.instances[0].finishBody(100));
    unmount();
    expect(FakeXhr.instances[0].abortCount).toBe(0);
    await act(async () => FakeXhr.instances[0].respond(202, JSON.stringify({ videoAssetId: assetId, status: 'QUEUED' })));
    expect(invalidation).toHaveBeenCalledWith({ queryKey: movieKeys.all });
  });

  it('aborts only the owned sender when unmounted during transfer', async () => {
    const { unmount } = renderUpload();
    await start();
    unmount();
    expect(FakeXhr.instances[0].abortCount).toBe(1);
    expect(FakeXhr.instances.length).toBe(1);
  });

  it('uses the filtered return link, blocks checking/saving navigation and removes beforeunload after settling', async () => {
    const check = deferred<Response>();
    let calls = 0;
    serve(() => ++calls === 1 ? json(detail()) : check.promise);
    renderUpload({ returnTo: '/admin/titles?status=ARCHIVED&page=2' });
    await screen.findByLabelText(strings.upload.file);
    expect(screen.getByText(strings.catalog.backToTitles)).toHaveAttribute('href', '/admin/titles?status=ARCHIVED&page=2');
    choose();
    fireEvent.click(uploadButton());
    expect(beforeUnload().defaultPrevented).toBe(true);
    fireEvent.click(screen.getByText(strings.catalog.backToTitles));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(strings.upload.cancelAndLeave)).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: strings.upload.status })).toHaveFocus();
    await act(async () => {
      check.resolve(json(detail()));
      await check.promise;
    });
    await waitFor(() => expect(FakeXhr.instances.length).toBe(1));
    act(() => FakeXhr.instances[0].finishBody(100));
    fireEvent.click(screen.getByText(strings.catalog.backToTitles));
    expect(within(await screen.findByRole('dialog')).queryByText(strings.upload.cancelAndLeave)).not.toBeInTheDocument();
    respondError(503, 'UPLOAD_STORAGE_UNAVAILABLE');
    await outcome(strings.upload.storageUnavailable);
    expect(beforeUnload().defaultPrevented).toBe(false);
  });

  it('a response while the leave dialog is open resets navigation, closes it and focuses the outcome', async () => {
    const { router } = renderUpload();
    await start();
    fireEvent.click(screen.getByText(strings.catalog.backToTitles));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    act(() => FakeXhr.instances[0].respond(202, JSON.stringify({ videoAssetId: assetId, status: 'QUEUED' })));
    await outcome(strings.upload.accepted(strings.videoStatuses.QUEUED));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe(uploadPath);
    expect([...router.state.blockers.values()].every((entry) => entry.state === 'unblocked')).toBe(true);
  });

  it('a rejected response resets blocked navigation before a manual retry', async () => {
    const { router } = renderUpload();
    await start();
    fireEvent.click(screen.getByText(strings.catalog.backToTitles));
    await screen.findByRole('dialog');
    respondError(503, 'UPLOAD_STORAGE_UNAVAILABLE');
    await outcome(strings.upload.storageUnavailable);
    expect([...router.state.blockers.values()].every((entry) => entry.state === 'unblocked')).toBe(true);
    fireEvent.click(uploadButton());
    await waitFor(() => expect(FakeXhr.instances.length).toBe(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps keyboard focus elsewhere when sending finishes', async () => {
    renderUpload();
    await start();
    const back = screen.getByText(strings.catalog.backToTitles);
    back.focus();
    act(() => FakeXhr.instances[0].finishBody(100));
    expect(back).toHaveFocus();
  });

  it('sending to saving removes Cancel upload and leave from an open modal without losing focus', async () => {
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
      if (!this.closest('[inert]')) focus.call(this, options);
    });
    renderUpload();
    await start();
    fireEvent.click(screen.getByText(strings.catalog.backToTitles));
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText(strings.upload.cancelAndLeave).focus();
    act(() => FakeXhr.instances[0].finishBody(100));
    expect(within(dialog).queryByText(strings.upload.cancelAndLeave)).not.toBeInTheDocument();
    expect(within(dialog).getByText(strings.catalog.stay)).toHaveFocus();
    expect(screen.getByText(strings.upload.saving)).toBeInTheDocument();
    expect(fireEvent.mouseDown(dialog.parentElement!)).toBe(false);
    fireEvent.click(within(dialog).getByText(strings.catalog.stay));
    expect(screen.getByRole('status', { name: strings.upload.status })).toHaveFocus();
  });

  it('an explicit Cancel upload and leave aborts the sender and follows the blocked link', async () => {
    const { router } = renderUpload();
    await start();
    fireEvent.click(screen.getByText(strings.catalog.backToTitles));
    fireEvent.click(within(await screen.findByRole('dialog')).getByText(strings.upload.cancelAndLeave));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/titles'));
    expect(FakeXhr.instances[0].abortCount).toBe(1);
  });

  it.each(['stay', 'escape'])('returns focus to the menu with %s without aborting or signing out', async dismissal => {
    renderUpload({ shell: true });
    await start();
    const trigger = requestSignOut();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: strings.catalog.stay })).toHaveFocus();
    if (dismissal === 'stay') fireEvent.click(within(dialog).getByRole('button', { name: strings.catalog.stay }));
    else fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(FakeXhr.instances[0].abortCount).toBe(0);
    expect(logoutRequests()).toHaveLength(0);
  });

  it('can abort a sending upload and sign out exactly once', async () => {
    const abortCountsAtLogout: number[] = [];
    serve(undefined, () => {
      abortCountsAtLogout.push(FakeXhr.instances[0].abortCount);
    });
    renderUpload({ shell: true });
    await start();
    requestSignOut();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: strings.upload.cancelAndSignOut }));
    // The guard cancels synchronously, before AppLayout can resume sign-out and unmount the page.
    expect(FakeXhr.instances[0].abortCount).toBe(1);
    expect(logoutRequests()).toHaveLength(0);
    await waitFor(() => expect(logoutRequests()).toHaveLength(1));
    expect(abortCountsAtLogout).toEqual([1]);
    expect(FakeXhr.instances[0].abortCount).toBe(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the sign-out dialog open when saving begins before Cancel can abort the upload', async () => {
    renderUpload({ shell: true });
    await start();
    requestSignOut();
    const dialog = await screen.findByRole('dialog');
    const cancel = within(dialog).getByRole('button', { name: strings.upload.cancelAndSignOut });
    cancel.focus();
    act(() => {
      FakeXhr.instances[0].finishBody(100);
      // The transport has entered saving, but React has not yet removed the Cancel action.
      fireEvent.click(cancel);
    });

    expect(dialog).toBeInTheDocument();
    expect(cancel).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: strings.catalog.stay })).toHaveFocus();
    expect(FakeXhr.instances[0].abortCount).toBe(0);
    expect(logoutRequests()).toHaveLength(0);
  });

  it('allows another sign-out after navigation unmounts an upload with an open sign-out prompt', async () => {
    const { router } = renderUpload({ shell: true });
    await start();
    requestSignOut();
    await screen.findByRole('dialog');

    await act(async () => {
      await router.navigate('/login');
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(logoutRequests()).toHaveLength(0);
    requestSignOut();
    await waitFor(() => expect(logoutRequests()).toHaveLength(1));
  });

  it.each(['checking', 'saving'])('only offers Stay while %s and focuses the result on settlement', async phase => {
    const check = deferred<Response>();
    let reads = 0;
    if (phase === 'checking') serve(() => ++reads === 1 ? json(detail()) : check.promise);
    renderUpload({ shell: true });
    if (phase === 'checking') {
      await screen.findByLabelText(strings.upload.file);
      choose();
      fireEvent.click(uploadButton());
      await screen.findByText(strings.upload.checking);
    } else {
      await start();
      act(() => FakeXhr.instances[0].finishBody(100));
    }
    requestSignOut();
    const dialog = await screen.findByRole('dialog');
    const stay = within(dialog).getByRole('button', { name: strings.catalog.stay });
    expect(within(dialog).getAllByRole('button')).toEqual([stay]);
    if (phase === 'checking') await act(async () => {
      check.resolve(apiError(503, 'UPSTREAM_UNAVAILABLE'));
    });
    else respondError(503, 'UPLOAD_STORAGE_UNAVAILABLE');
    await outcome(phase === 'checking' ? strings.upload.checkFailed : strings.upload.storageUnavailable);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(logoutRequests()).toHaveLength(0);
    requestSignOut();
    await waitFor(() => expect(logoutRequests()).toHaveLength(1));
  });

  it.each(['/login', '/forbidden'])('lets automatic %s navigation through while sending', async (destination) => {
    const { router } = renderUpload();
    await start();
    await act(async () => {
      await router.navigate(destination);
    });
    expect(router.state.location.pathname).toBe(destination);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

function renderUpload({ path = uploadPath, returnTo, cached, strict = false, shell = false }: {
  path?: string; returnTo?: string; cached?: MovieDetail; strict?: boolean; shell?: boolean;
} = {}) {
  persist();
  const queryClient = createTestQueryClient(60_000);
  if (cached) queryClient.setQueryData(movieKeys.adminDetail(movieId), cached);
  const providers = <QueryClientProvider client={queryClient}>
    <AuthProvider redirectToLogin={vi.fn()}><Outlet /></AuthProvider>
  </QueryClientProvider>;
  const routes = [
      { element: <AdminRoute />, children: [
        { path: '/admin/titles/:movieId/video', element: <AdminMovieUploadPage /> },
        { path: '/admin/titles/:movieId/episodes', element: <AdminEpisodesPage /> },
        { path: '/admin/titles/:movieId/episodes/:episodeId/video', element: <AdminMovieUploadPage /> }
      ] },
      { path: '/admin/titles', element: <h1>Movies list</h1> },
      { path: '/login', element: <h1>Sign in</h1> },
      { path: '/forbidden', element: <h1>Forbidden destination</h1> }
  ];
  const router = createMemoryRouter([{
    element: strict ? <StrictMode>{providers}</StrictMode> : providers,
    children: shell ? [{ element: <AppLayout />, children: routes }] : routes
  }], { initialEntries: [{ pathname: path, state: returnTo ? { returnTo } : null }] });
  return { ...render(<RouterProvider router={router} />), router, queryClient };
}
function persist(prefix = '') {
  const response: AuthResponse = { user: admin, accessToken: `${prefix}access`, expiresInSeconds: 900 };
  writeAuthSession(createAuthSession(response), window.localStorage);
}
function serve(get?: () => Response | Promise<Response>, onLogout?: () => void) {
  fetchMock.mockImplementation(async (input) => {
    if (String(input) === `/api/v1/admin/titles/${movieId}`) return get ? get() : json(detail());
    if (String(input) === '/api/v1/auth/logout') {
      onLogout?.();
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected request in upload page test');
  });
}

function requestSignOut() {
  const trigger = screen.getByRole('button', { name: new RegExp(strings.layout.accountMenu) });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('menuitem', { name: strings.auth.signOut }));
  return trigger;
}

function logoutRequests() {
  return fetchMock.mock.calls.filter(([input]) => String(input) === '/api/v1/auth/logout');
}
function detail(overrides: Partial<MovieDetail> = {}): MovieDetail {
  return { id: movieId, title: 'Upload movie', slug: 'upload-movie', description: 'Movie description', releaseYear: 2026,
    maturityRating: null, genres: [], people: [], posterUrl: null, status: 'DRAFT', contentType: 'MOVIE', partLabel: null, videoStatus: null,
    userRating: null, libraryStatus: null, playbackProgress: null, episode: null, ...overrides };
}
function video() {
  return new File(['synthetic'], 'movie.mp4', { type: 'video/mp4' });
}
function choose(file = video()) {
  fireEvent.change(screen.getByLabelText(strings.upload.file), { target: { files: [file] } });
}
function uploadButton() {
  return screen.getByText(strings.upload.button, { selector: 'button' });
}
async function start() {
  await screen.findByLabelText(strings.upload.file);
  choose();
  fireEvent.click(uploadButton());
  await waitFor(() => expect(FakeXhr.instances.length).toBe(1));
}
function respondError(status: number, code: string) {
  act(() => FakeXhr.instances[FakeXhr.instances.length - 1]?.respond(status, JSON.stringify({ timestamp: '2026-11-02T00:00:00Z', status,
    code, message: 'The request was rejected.', requestId: 'upload-test-request' })));
}
async function outcome(message: string) {
  const panel = await screen.findByRole('region', { name: (name) => name.toLowerCase().includes(message.toLowerCase()) });
  await waitFor(() => expect(panel).toHaveFocus());
  return panel;
}
function guidance(panel: HTMLElement) {
  expect(panel).toHaveTextContent(strings.upload.noExistingChanges);
  expect(panel).toHaveTextContent(strings.upload.busyNotice);
  expect(panel).toHaveTextContent('409');
  expect(panel).toHaveTextContent(strings.upload.newAssetNotice);
  expect(within(panel).getByRole('link')).toHaveAttribute('href',
    '/admin/queue?titleId=' + movieId + '&episodeId=' + filmEpisodeId(movieId));
}
function apiError(status: number, code: string) {
  return jsonResponse({
    timestamp: '2026-11-02T00:00:00Z', status, code, message: 'The movie could not be checked.'
  }, status);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function beforeUnload() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event;
}
