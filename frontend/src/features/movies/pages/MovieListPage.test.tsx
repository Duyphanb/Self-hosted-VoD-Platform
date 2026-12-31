import { renderWithMemoryRouter } from '../../../test/queryClient';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { titleFixture, titleJsonResponse as jsonResponse } from '../../../test/titleWireFixture';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, AuthenticationSupersededError } from '../../../lib/api/client';
import type { AuthResponse, PageMeta, UserProfile } from '../../../lib/api/types';
import { AuthProvider } from '../../auth/AuthContext';
import { createAuthSession} from '../../auth/authStorage';
import { installCookieSession as writeAuthSession } from '../../../test/cookieSession';
import { ProtectedRoute } from '../../auth/RouteGuards';
import { movieKeys, type MovieSummary } from '../moviesApi';
import { SearchPage } from '../../search/SearchPage';
import { MovieListPage } from './MovieListPage';

const regularUser: UserProfile = {
  id: '3fcf25c2-f096-4462-ae63-4ba4702a9078',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  roles: ['ROLE_USER']
};

const otherUser: UserProfile = {
  id: 'b5f7c0f4-1d2e-4c3b-9a8f-7e6d5c4b3a21',
  email: 'other@example.com',
  displayName: 'Other viewer',
  roles: ['ROLE_USER']
};


const fetchMock = vi.fn<typeof fetch>();

describe('MovieListPage', () => {
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    scrollIntoView.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    // jsdom does not implement scrolling.
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('list', () => {
    it('requests the first page with the bearer token and renders each card as one link', async () => {
      serveMovies(() => moviePage([
        movieSummary(1, { title: 'The Long Night', releaseYear: 2019, genres: ['Drama', 'Thriller', 'Mystery'] }),
        movieSummary(2, { title: 'Untitled Draft Cut', releaseYear: null, genres: [] })
      ]));
      renderMovieList();

      const list = await screen.findByRole('list');
      const cards = within(list).getAllByRole('listitem');
      expect(cards).toHaveLength(2);
      expect(within(cards[0]).getByRole('heading', { level: 2, name: 'The Long Night' })).toBeInTheDocument();
      expect(within(cards[0]).getByText('2019', { selector: 'p' })).toBeInTheDocument();
      expect(within(cards[0]).getByText('Drama · Thriller')).toHaveClass('line-clamp-2');
      expect(within(cards[0]).queryByText(/Mystery/)).not.toBeInTheDocument();
      expect(within(cards[1]).getByRole('heading', { level: 2, name: 'Untitled Draft Cut' })).toBeInTheDocument();
      expect(cards[1]).not.toHaveTextContent(/\d{4}/);

      // The whole card is one link to the detail page, with nothing interactive inside it.
      cards.forEach((card, index) => {
        const links = within(card).getAllByRole('link');
        expect(links).toHaveLength(1);
        expect(links[0]).toHaveAttribute('href', `/titles/${movieSummary(index + 1).id}`);
        expect(within(links[0]).getByRole('heading', { level: 2 })).toBeInTheDocument();
        expect(links[0].querySelectorAll('a, button, input, select, textarea, [tabindex]')).toHaveLength(0);
      });

      expect(apiQueries()).toEqual([{ page: '0', size: '24', sort: 'added' }]);
      const [input, init] = fetchMock.mock.calls[0];
      expect(new URL(String(input), 'http://localhost').pathname).toBe('/api/v1/titles');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token');

      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(screen.getByRole('heading', { level: 1, name: strings.catalog.titles })).toBeInTheDocument();
      expect(screen.getByText(/1–2/)).toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: strings.common.pagination })).not.toBeInTheDocument();
    });
    it('renders HTML in movie metadata as literal text', async () => {
      const title = '<img src=x onerror="window.__xss = 1">';
      serveMovies(() => moviePage([movieSummary(1, {
        title,
        description: '<img src=x onerror=alert(1)><script>alert(2)</script>',
        genres: ['<b>Bold</b>', '<a href="javascript:alert(3)">Link</a>']
      })]));
      const { container } = renderMovieList();

      expect(await screen.findByRole('heading', { level: 2, name: title })).toBeInTheDocument();
      expect(screen.getByText('<b>Bold</b> · <a href="javascript:alert(3)">Link</a>')).toBeInTheDocument();
      expect(container.querySelector('img, script, b')).toBeNull();
      const anchors = [...container.querySelectorAll('a')];
      expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual([`/titles/${movieSummary(1).id}`]);
      expect((window as Window & { __xss?: number }).__xss).toBeUndefined();
    });
  });

  it('applies drafts together, restores history, removes chips and keeps legacy order on reset', async () => {
    serveMovies(() => moviePage([movieSummary(1)], {totalPages: 4, totalElements: 78}));
    renderMovieList(['/titles?genre=Drama&year=2019&sort=title&page=2']);
    await screen.findByText('Movie 1');
    expect(lastApiQuery()).toEqual({ genre:'Drama', year:'2019', page:'1', size:'24', sort:'title' });
    fireEvent.change(screen.getByLabelText('Chọn năm'), {target:{value:'range'}});
    fireEvent.change(screen.getByLabelText('Từ năm'), {target:{value:'2020'}});
    fireEvent.change(screen.getByLabelText('Điểm từ'), {target:{value:'8.7'}});
    expect(apiQueries()).toHaveLength(1);
    fireEvent.click(screen.getByText('Áp dụng'));
    await waitFor(() => expect(lastApiQuery()).toEqual({
      genre:'Drama', yearFrom:'2020', ratingMin:'8.7', sort:'title', page:'0', size:'24'
    }));
    expect(document.activeElement?.tagName).toBe('H2');
    fireEvent.click(screen.getByText('History back'));
    expect(screen.getByLabelText('Năm cụ thể', {selector:'input'})).toHaveValue(2019);
    fireEvent.click(screen.getByText('History forward'));
    expect(screen.getByLabelText('Từ năm')).toHaveValue(2020);
    fireEvent.click(screen.getByLabelText('Bỏ Drama'));
    expect(currentLocation()).not.toContain('genre=');
    fireEvent.click(screen.getByText('Xóa bộ lọc'));
    await waitFor(() => expect(lastApiQuery()).toEqual({page:'0',size:'24',sort:'title'}));
  });

  it('replaces a past-end entry, announces the last page and restores the preceding entry', async () => {
    serveMovies(query => moviePage(query.page === '2' ? [movieSummary(49)] : [],
      {page:Number(query.page), totalPages:3, totalElements:49}));
    renderMovieList(['/elsewhere','/titles?page=9']);
    await screen.findByText('Movie 49');
    expect(screen.getByText(/Đã chuyển/)).toHaveFocus();
    expect(currentLocation()).toContain('page=3');
    fireEvent.click(screen.getByText('History back'));
    expect(currentLocation()).toBe('/elsewhere');
  });

  it('preserves filter input when a delayed response corrects the current page', async () => {
    const held = holdResponses(query => query.page === '1');
    serveMovies(query => held.respond(query, moviePage(query.page === '1' ? [] : [movieSummary(1)],
      { page: Number(query.page), totalPages: 1, totalElements: 1 })));
    renderMovieList(['/titles?page=2']);
    await waitFor(() => expect(held.count()).toBe(1));
    const year = screen.getByLabelText('Năm cụ thể', { selector: 'input' });
    year.focus();
    fireEvent.change(year, { target: { value: '2020' } });
    held.release();
    await screen.findByText('Movie 1');
    expect(currentLocation()).toContain('page=1');
    expect(currentLocation()).not.toContain('2020');
    expect(year).toHaveFocus();
    expect(year).toHaveDisplayValue('2020');
    fireEvent.click(screen.getByText('Áp dụng'));
    await waitFor(() => expect(lastApiQuery()?.year).toBe('2020'));
  });

  it('retains rejected filters, retries and distinguishes zero results', async () => {
    fetchMock.mockResolvedValueOnce(validationError(['year'])).mockResolvedValueOnce(moviePage([]));
    renderMovieList(['/titles?year=2019']);
    const alert = await screen.findByRole('alert');
    expect(currentLocation()).toContain('year=2019');
    fireEvent.click(within(alert).getByRole('button',{name:strings.common.retry}));
    await screen.findByText(strings.search.empty);
    expect(lastApiQuery()?.year).toBe('2019');
  });

  it('ignores a late page after a filter change', async () => {
    const held = holdResponses(query => query.page === '1');
    serveMovies(query => held.respond(query, moviePage([movieSummary(query.year ? 3 : Number(query.page)+1)],
      {page:Number(query.page), totalPages:2, totalElements:25})));
    renderMovieList();
    await screen.findByText('Movie 1');
    fireEvent.click(screen.getByRole('button',{name:strings.common.next}));
    await waitFor(() => expect(held.count()).toBe(1));
    expect(screen.getByText(strings.catalog.loadingTitles)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Năm cụ thể',{selector:'input'}), {target:{value:'2020'}});
    fireEvent.click(screen.getByText('Áp dụng'));
    await screen.findByText('Movie 3');
    held.release();
    await settle();
    expect(screen.queryByText('Movie 2')).toBeNull();
  });

  it.each([
    ['type=MOVIE', []],
    ['section=movies', ['MOVIE']],
    ['section=series', ['TV_SEASON', 'OVA', 'ONA', 'SPECIAL']],
    ['anime=1', []]
  ] as const)('resets %s to the route preset after an explicit type override', async (route, preset) => {
    const calls: URLSearchParams[] = [];
    fetchMock.mockImplementation(async input => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/genre-options')) {
        return Response.json([{id: regularUser.id, name: 'Anime', slug: 'anime'}]);
      }
      calls.push(url.searchParams);
      return moviePage([movieSummary(1)]);
    });
    renderMovieList(['/titles?' + route + '&sort=rating-asc&year=2020']);
    await screen.findByText('Movie 1');
    const original = route === 'type=MOVIE' ? ['MOVIE'] as const : preset;
    expect(calls[0].getAll('type')).toEqual(original);
    for (const type of original) fireEvent.click(screen.getByLabelText(strings.contentTypes[type]));
    if (!original.length) fireEvent.click(screen.getByLabelText(strings.contentTypes.MOVIE));
    fireEvent.click(screen.getByText(strings.viewer.apply));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].getAll('type')).toEqual(original.length ? [] : ['MOVIE']);
    if (preset.length) expect(currentLocation()).toContain('type=all');
    fireEvent.click(screen.getByText(strings.viewer.reset));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].getAll('type')).toEqual(preset);
    expect(calls[2].get('sort')).toBe('rating-asc');
    expect(calls[2].get('page')).toBe('0');
    expect(calls[2].has('year')).toBe(false);
    for (const call of calls) {
      expect(call.has('section')).toBe(false);
      expect(call.get('requiredGenreId')).toBe(route === 'anime=1' ? regularUser.id : null);
    }
    fireEvent.click(screen.getByText('History back'));
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(calls[3].getAll('type')).toEqual(calls[1].getAll('type'));
  });

  it.each(['/titles?list=invalid', '/search#list=invalid'])('ignores invalid list context on %s', path => {
    serveMovies(() => moviePage([]));
    renderMovieList([path]);
    expect(screen.queryByRole('link', {name: /Trở về danh sách/})).toBeNull();
  });
  it('migrates legacy Search groups atomically and never sends keywords or list context in the target', async () => {
    const requests: Record<string, unknown>[] = [];
    fetchMock.mockImplementation(async (input,init) => {
      const url = new URL(String(input),'http://localhost');
      if (url.pathname.endsWith('/genre-options')) return Response.json([
        {id:regularUser.id,slug:'drama',name:'Drama'}, {id:otherUser.id,slug:'anime',name:'Anime'}
      ]);
      expect(url.pathname + url.search).toBe('/api/v1/search?page=0&size=24');
      expect(init?.method).toBe('POST');
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({query:'private',approximate:false,items:[],
        page:{page:0,size:24,totalElements:0,totalPages:0}});
    });
    renderMovieList(['/search#q=private&genre=Drama&year=2019&type=MOVIE&list=' + regularUser.id]);
    await screen.findByText(strings.search.empty);
    expect(screen.getByRole('link', {name: /Trở về danh sách/}))
      .toHaveAttribute('href', '/library?tab=lists&list=' + regularUser.id);
    expect(requests[0]).toEqual({q:'private',genre:'Drama',year:2019,type:'MOVIE',sort:'relevance'});
    fireEvent.click(screen.getByText('Thể loại'));
    await screen.findByLabelText('Anime');
    fireEvent.click(screen.getByLabelText('Anime'));
    fireEvent.click(screen.getByLabelText(strings.contentTypes.OVA));
    fireEvent.change(screen.getByLabelText('Chọn năm'),{target:{value:'range'}});
    fireEvent.change(screen.getByLabelText('Đến năm'),{target:{value:'2020'}});
    fireEvent.click(screen.getByText('Áp dụng'));
    await waitFor(() => expect(requests[1]).toEqual({q:'private',genreId:[regularUser.id,otherUser.id],
      types:['MOVIE','OVA'],yearTo:2020,sort:'relevance'}));
  });

  it('keeps the explicit required genre separate from the type group and editable genre filters', async () => {
    const calls: URLSearchParams[] = [];
    fetchMock.mockImplementation(async input => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/genre-options')) {
        return Response.json([{ id: regularUser.id, name: 'Anime', slug: 'anime' },
          { id: otherUser.id, name: 'Drama', slug: 'drama' }]);
      }
      calls.push(url.searchParams);
      return moviePage([movieSummary(1)]);
    });
    renderMovieList(['/titles?requiredGenreId=' + otherUser.id + '&genreId=' + regularUser.id + '&genreMode=OR']);
    await screen.findByText('Movie 1');
    for (const label of [strings.viewer.movies, strings.viewer.series, strings.viewer.all]) {
      const groups = within(screen.getByRole('group', { name: strings.viewer.browse }));
      fireEvent.click(groups.getByRole('button', { name: label }));
      await screen.findByText('Movie 1');
      expect(Object.fromEntries(calls.at(-1)!)).toMatchObject({
        requiredGenreId: otherUser.id, genreId: regularUser.id, genreMode: 'OR'
      });
    }
    fireEvent.click(screen.getByText(strings.viewer.reset));
    await screen.findByText('Movie 1');
    expect(calls.at(-1)?.get('requiredGenreId')).toBe(otherUser.id);
    expect(calls.at(-1)?.has('genreId')).toBe(false);
    const groups = within(screen.getByRole('group', { name: strings.viewer.browse }));
    fireEvent.click(groups.getByRole('button', { name: strings.viewer.anime }));
    await screen.findByText('Movie 1');
    expect(calls.at(-1)?.get('requiredGenreId')).toBe(regularUser.id);
    expect(calls.at(-1)?.getAll('genreId')).toEqual([otherUser.id]);
    expect(currentLocation()).toContain('requiredGenreId=' + otherUser.id);
  });

  it('does not broaden two required topics and an unrelated OR group into a different query', async () => {
    const query = vi.fn();
    fetchMock.mockImplementation(async input => {
      if (String(input).includes('genre-options')) {
        return Response.json([{ id: regularUser.id, name: 'Anime', slug: 'anime' }]);
      }
      query();
      return moviePage([]);
    });
    renderMovieList(['/titles?anime=1&requiredGenreId=' + otherUser.id + '&genreMode=OR&genreId='
      + movieSummary(1).id + '&genreId=' + movieSummary(2).id]);
    await screen.findByText(strings.viewer.topicConflict);
    expect(query).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(strings.viewer.reset));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
  });

  it('changes the catalog group without dropping the applied sort, year or list context', async () => {
    const calls: URLSearchParams[] = [];
    fetchMock.mockImplementation(async input => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/genre-options')) {
        return Response.json([{ id: regularUser.id, name: 'Anime', slug: 'anime' }]);
      }
      calls.push(url.searchParams);
      return moviePage([movieSummary(1)], { totalPages: 3, totalElements: 49 });
    });
    renderMovieList(['/titles?list=' + regularUser.id + '&year=2025&sort=rating-desc&page=2']);
    await screen.findByText('Movie 1');
    const groups = () => within(screen.getByRole('group', { name: strings.viewer.browse }));
    for (const label of [strings.viewer.movies, strings.viewer.series, strings.viewer.anime, strings.viewer.all]) {
      fireEvent.click(groups().getByRole('button', { name: label }));
      const current = await screen.findByRole('group', { name: strings.viewer.browse });
      expect(within(current).getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
      await screen.findByText('Movie 1');
      expect(screen.getByRole('link', { name: /Movie 1/ })).toHaveAttribute('href',
        '/titles/' + movieSummary(1).id + '?list=' + regularUser.id);
    }
    expect(calls.slice(1).map(p => p.getAll('type'))).toEqual([
      ['MOVIE'], ['TV_SEASON', 'OVA', 'ONA', 'SPECIAL'], [], []
    ]);
    expect(calls[3].get('requiredGenreId')).toBe(regularUser.id);
    expect(calls[4].has('requiredGenreId')).toBe(false);
    for (const call of calls.slice(1)) {
      expect(Object.fromEntries(call)).toMatchObject({ year: '2025', sort: 'rating-desc', size: '24', page: '0' });
      expect(call.has('list')).toBe(false);
    }
  });

  it('does not broaden Anime without a matching genre', async () => {
    fetchMock.mockResolvedValue(Response.json([]));
    renderMovieList(['/titles?anime=1']);
    await screen.findByText(strings.search.empty);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/genre-options$/);
  });

  it('preserves legacy latest, context and year on paging without leaking list into the API', async () => {
    serveMovies(query => moviePage([movieSummary(Number(query.page)+1)],
      {page:Number(query.page), totalPages:2, totalElements:25}));
    renderMovieList(['/titles?sort=latest&year=2019&list=' + regularUser.id]);
    await screen.findByText('Movie 1');
    fireEvent.click(screen.getByRole('button',{name:strings.common.next}));
    await screen.findByText('Movie 2');
    expect(lastApiQuery()).toEqual({page:'1',size:'24',sort:'latest',year:'2019'});
    expect(screen.getByText('Movie 2').closest('a')).toHaveAttribute('href',
      '/titles/' + movieSummary(2).id + '?list=' + regularUser.id);
    expect(currentLocation()).not.toContain('m3=');
  });
  it('keeps progress independent of NONE and unrated and rejects reversed bounds before Apply', async () => {
    serveMovies(() => moviePage([]));
    renderMovieList();
    await screen.findByText('Chưa có phim trong danh mục');
    fireEvent.change(screen.getByLabelText('Tiến độ xem'),{target:{value:'IN_PROGRESS'}});
    fireEvent.click(screen.getByLabelText(strings.library.statuses.PLANNING));
    fireEvent.click(screen.getByLabelText('Chưa có trong thư viện'));
    fireEvent.change(screen.getByLabelText('Điểm từ'),{target:{value:'8.7'}});
    fireEvent.change(screen.getByLabelText('Điểm đến'),{target:{value:'8.6'}});
    fireEvent.click(screen.getByText('Áp dụng'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(apiQueries()).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Chưa chấm'));
    fireEvent.click(screen.getByText('Áp dụng'));
    await waitFor(() => expect(lastApiQuery()).toEqual({page:'0',size:'24',sort:'added',
      progress:'IN_PROGRESS',libraryStatus:'NONE',unrated:'true'}));
  });
  it('distinguishes processing and unavailable in Search and leaves playable hits unbadged', async () => {
    const items = [movieSummary(1),movieSummary(2,{videoStatus:'PROCESSING'}),movieSummary(3,{videoStatus:'READY'})]
      .map(movie => ({title:titleFixture(movie), matchedName:null}));
    fetchMock.mockResolvedValue(Response.json({query:'film',approximate:false,items,
      page:{page:0,size:24,totalElements:3,totalPages:1}}));
    renderMovieList(['/search#q=film']);
    const cards = await screen.findAllByRole('listitem');
    expect(cards[0]).toHaveTextContent(strings.search.noEpisodes);
    expect(cards[1]).toHaveTextContent(strings.catalog.processing);
    expect(cards[2]).not.toHaveTextContent(/Chưa có tập|Đang xử lý|Sắp có/);
    expect(screen.queryByText(strings.catalog.comingSoon)).toBeNull();
  });

  it('shows Browse availability, retries a service error and retains the request ID and legacy sort', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({status:503,code:'SERVICE_UNAVAILABLE',
      timestamp:'2026-10-28T00:00:00Z',message:'Unavailable',requestId:'req-7f3a'},503))
      .mockResolvedValueOnce(moviePage([movieSummary(1),movieSummary(2,{videoStatus:'PROCESSING'})]));
    renderMovieList(['/titles?sort=latest']);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(strings.common.requestIdText('req-7f3a'));
    fireEvent.click(within(alert).getByRole('button',{name:strings.common.retry}));
    expect(await screen.findAllByText(strings.catalog.comingSoon)).toHaveLength(2);
    expect(lastApiQuery()?.sort).toBe('latest');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  describe('sign-in changes', () => {
    it('stays silent when the request was superseded and the session has not changed', async () => {
      const request = vi.spyOn(ApiClient.prototype, 'request')
        .mockRejectedValue(new AuthenticationSupersededError());
      const { queryClient } = renderMovieList();

      await waitFor(() => expect(queryClient.getQueryCache()
        .findAll({ queryKey: movieKeys.all })[0]?.state.status).toBe('error'));
      await settle();
      expect(request).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText(strings.catalog.loadingTitles)).toBeInTheDocument();
    });

    it("loads the movies once the same user's new session is in place", async () => {
      const held = holdResponses(() => fetchMock.mock.calls.length === 1);
      serveMovies((query) => held.respond(query, moviePage([movieSummary(1)])));
      const { queryClient } = renderMovieList();
      await waitFor(() => expect(held.count()).toBe(1));

      // Another tab rotates the tokens; this tab's response arrives before its storage event.
      persistSession(regularUser, 'rotated');
      held.release();
      await waitFor(() => expect(queryClient.getQueryCache()
        .findAll({ queryKey: movieKeys.all })[0]?.state.error).toBeInstanceOf(AuthenticationSupersededError));
      expect(screen.getByText(strings.catalog.loadingTitles)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      announceStoredSession();

      expect(await screen.findByRole('heading', { level: 2, name: 'Movie 1' })).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(authorizationOf(1)).toBe('Bearer rotated-access-token');
    });

    it('blocks protected sends until a changed marker is reconciled', async () => {
      serveMovies((query) => moviePage([movieSummary(Number(query.page) + 1)], {
        page: Number(query.page), totalElements: 45, totalPages: 3
      }));
      renderMovieList();
      await screen.findByRole('heading', { level: 2, name: 'Movie 1' });
      persistSession(regularUser, 'rotated');
      fireEvent.click(screen.getByRole('button', { name: strings.common.next }));
      await settle();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      announceStoredSession();
      expect(await screen.findByRole('heading', { level: 2, name: 'Movie 2' })).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(authorizationOf(1)).toBe('Bearer rotated-access-token');
    });

    it("shows the other user's movies when another user signs in while the list loads", async () => {
      const held = holdResponses((_query, authorization) => authorization === 'Bearer access-token');
      fetchMock.mockImplementation(async (input, init) => {
        const query = Object.fromEntries(new URL(String(input), 'http://localhost').searchParams);
        const authorization = new Headers(init?.headers).get('Authorization');
        return authorization === 'Bearer other-access-token'
          ? moviePage([movieSummary(2, { title: 'Movie for the other user' })])
          : held.respond(query, moviePage([movieSummary(1, { title: 'Movie for the first user' })]), authorization);
      });
      renderMovieList();
      await waitFor(() => expect(held.count()).toBe(1));

      persistSession(otherUser, 'other');
      announceStoredSession();

      expect(await screen.findByRole('heading', { level: 2, name: 'Movie for the other user' })).toBeInTheDocument();
      held.release();
      await settle();
      expect(screen.queryByRole('heading', { level: 2, name: 'Movie for the first user' })).not.toBeInTheDocument();
    });
  });
});

function renderMovieList(initialEntries: string[] = ['/titles']) {
  persistSession(regularUser);
  return renderWithMemoryRouter(
    <AuthProvider redirectToLogin={vi.fn()}>
      <LocationProbe />
      <Routes>
        <Route element={<ProtectedRoute />}>
          <Route path="/search" element={<SearchPage />} />
          <Route path="/titles" element={<MovieListPage />} />
        </Route>
        <Route path="*" element={<p>Somewhere else</p>} />
      </Routes>
    </AuthProvider>,
    { initialEntries, initialIndex: initialEntries.length - 1 }
  );
}

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span className="sr-only" data-testid="current-location">
        {`${location.pathname}${location.search}`}
      </span>
      <span className="sr-only" data-testid="location-state">{JSON.stringify(location.state)}</span>
      <button onClick={() => navigate(-1)} type="button">History back</button>
      <button onClick={() => navigate(1)} type="button">History forward</button>
    </>
  );
}

function currentLocation(): string {
  return screen.getByTestId('current-location').textContent ?? '';
}



/** Stores a session as another tab would; `tokenPrefix` names its tokens. */
function persistSession(user: UserProfile, tokenPrefix?: string) {
  const response: AuthResponse = {
    user,
    accessToken: tokenPrefix ? `${tokenPrefix}-access-token` : 'access-token',

    expiresInSeconds: 900
  };
  writeAuthSession(createAuthSession(response), window.localStorage);
}

/** The storage event another tab's write sends to this tab. */
function announceStoredSession() {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'vod.auth.marker.v2' }));
  });
}

function serveMovies(handler: (query: Record<string, string>) => Response | Promise<Response>) {
  fetchMock.mockImplementation(async (input) => handler(
    Object.fromEntries(new URL(String(input), 'http://localhost').searchParams)
  ));
}

/**
 * Holds back the responses that `shouldHold` picks until `release` is called, which answers them
 * with their own response or with `override`.
 */
function holdResponses(shouldHold: (query: Record<string, string>, authorization: string | null) => boolean) {
  const pending: Array<{ response: Response; resolve: (response: Response) => void }> = [];
  return {
    respond(query: Record<string, string>, response: Response, authorization: string | null = null) {
      if (!shouldHold(query, authorization)) {
        return Promise.resolve(response);
      }
      return new Promise<Response>((resolve) => {
        pending.push({ response, resolve });
      });
    },
    count: () => pending.length,
    release(override?: Response) {
      act(() => {
        for (const { response, resolve } of pending.splice(0)) {
          resolve(override ?? response);
        }
      });
    }
  };
}

function apiQueries(): Record<string, string>[] {
  return fetchMock.mock.calls.map(([input]) => Object.fromEntries(
    new URL(String(input), 'http://localhost').searchParams
  ));
}

function lastApiQuery(): Record<string, string> | undefined {
  const queries = apiQueries();
  return queries[queries.length - 1];
}

function authorizationOf(callIndex: number): string | null {
  return new Headers(fetchMock.mock.calls[callIndex]?.[1]?.headers).get('Authorization');
}



// Lets pending promises and deferred work run before asserting that nothing more happened.
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function movieSummary(index: number, overrides: Partial<MovieSummary> = {}): MovieSummary {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    title: `Movie ${index}`,
    slug: `movie-${index}`,
    description: `Description of movie ${index}`,
    releaseYear: 2000 + (index % 100),
    posterUrl: null,
    genres: ['Drama'],
    status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null,
    videoStatus: null,
    ...overrides
  };
}

function moviePage(items: MovieSummary[], page: Partial<PageMeta> = {}): Response {
  return jsonResponse({
    items,
    page: {
      page: 0,
      size: 24,
      totalElements: items.length,
      totalPages: items.length > 0 ? 1 : 0,
      ...page
    }
  });
}

function validationError(fields: string[]): Response {
  return jsonResponse({
    timestamp: '2026-10-28T00:00:00Z',
    status: 400,
    code: 'VALIDATION_ERROR',
    message: 'Invalid query parameters',
    ...(fields.length > 0
      ? { fieldErrors: fields.map((field) => ({ field, message: 'is not valid' })) }
      : {})
  }, 400);
}
