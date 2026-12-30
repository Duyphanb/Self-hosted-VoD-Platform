import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { vietnameseStrings as strings } from '../../strings/vi';
import { editorial as copy } from '../../strings/editorial';
import { decodeDetail, decodeDirectory, decodeHero, decodePins } from './editorial';
import { Hero } from './Hero';

const id = (n: number) => '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e2' + n;
const slides = Array.from({ length: 5 }, (_, i) => ({
  titleId: id(i), title: 'Phim ' + i, episodeId: id(i + 5), action: 'WATCH' as const, backdrop: null
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(reduced = false, count = 5) {
  vi.useFakeTimers();
  const media = Object.assign(new EventTarget(), { matches: reduced });
  vi.stubGlobal('matchMedia', () => media);
  const view = render(<MemoryRouter>
    <Hero slides={slides.slice(0, count)} error={null} retry={vi.fn()} fetching={false} settled />
  </MemoryRouter>);
  return {
    unmount: view.unmount,
    refresh: (items: typeof slides) => view.rerender(<MemoryRouter>
      <Hero slides={items} error={null} retry={vi.fn()} fetching={false} settled />
    </MemoryRouter>),
    motion: (on: boolean) => act(() => {
      media.matches = on;
      media.dispatchEvent(new Event('change'));
    }),
    hidden: (value: boolean) => act(() => {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(value);
      document.dispatchEvent(new Event('visibilitychange'));
    })
  };
}

const advance = (ms: number) => act(() => {
  vi.advanceTimersByTime(ms);
});
const button = (name: string) => screen.getByRole('button', { name });
const heading = () => screen.getByRole('heading').textContent;

it('wraps every 2.5 seconds, exposes only the current targets and announces only manual changes', () => {
  const { unmount } = mount();
  const live = document.querySelector('[aria-live=polite]');
  for (let index = 0; index < slides.length; index++) {
    expect(document.querySelectorAll('.hero-indicators > span')).toHaveLength(5);
    expect(document.querySelector('[data-active=true] .hero-timer')).toHaveStyle({ animationDuration: '2500ms' });
    advance(2499);
    expect(heading()).toBe(slides[index].title);
    expect(screen.getAllByRole('link').map(link => link.getAttribute('href')))
      .toEqual(['/watch/' + id(index + 5), '/titles/' + id(index)]);
    advance(1);
  }
  expect(heading()).toBe(slides[0].title);
  expect(live).toBeEmptyDOMElement();
  fireEvent.click(button(copy.previous));
  advance(9000);
  expect(live).toHaveTextContent(copy.position(5, 5, slides[4].title));
  expect(heading()).toBe(slides[4].title);
  fireEvent.click(button(copy.play));
  advance(2500);
  expect(heading()).toBe(slides[0].title);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('restarts progress with the full interval only when the next slide changes on refresh', () => {
  const { refresh } = mount();
  const timer = () => document.querySelector('.hero-timer');
  const initial = timer();
  expect(initial).toBeInTheDocument();
  advance(1500);
  refresh(slides.slice(0, 3));
  expect(timer()).toBe(initial);
  refresh([slides[0], slides[2]]);
  expect(timer()).toBeInTheDocument();
  expect(timer()).not.toBe(initial);
  advance(2499);
  expect(heading()).toBe(slides[0].title);
  advance(1);
  expect(heading()).toBe(slides[2].title);
});

it('restarts a full interval after hover and visibility, while focus and manual pause survive live motion changes', () => {
  const { hidden, motion } = mount();
  const target = button(copy.next);
  advance(1900);
  fireEvent.mouseEnter(target);
  expect(document.querySelector('.hero-timer')).toBeNull();
  advance(6000);
  fireEvent.mouseLeave(target);
  advance(2300);
  hidden(true);
  advance(8100);
  hidden(false);
  advance(2499);
  expect(heading()).toBe('Phim 0');
  advance(1);
  expect(heading()).toBe('Phim 1');
  act(() => target.focus());
  motion(true);
  advance(9000);
  motion(false);
  advance(9000);
  expect(target).toHaveFocus();
  expect(heading()).toBe('Phim 1');
  fireEvent.click(button(copy.play));
  advance(2500);
  expect(heading()).toBe('Phim 2');
  fireEvent.click(button(copy.pause));
  motion(true);
  motion(false);
  advance(6000);
  expect(heading()).toBe('Phim 2');
});

it('starts with no timer in reduce mode, responds instantly to manual steps and never auto-resumes a step', () => {
  const { motion } = mount(true);
  expect(document.querySelector('.hero-timer')).toBeNull();
  advance(8200);
  expect(heading()).toBe('Phim 0');
  motion(false);
  advance(2500);
  expect(heading()).toBe('Phim 1');
  motion(true);
  fireEvent.click(button(copy.next));
  expect(heading()).toBe('Phim 2');
  motion(false);
  advance(2500);
  expect(heading()).toBe('Phim 2');
});

it.each([0, 1])('omits controls for %i slides and never shows stale art', count => {
  mount(false, count);
  advance(2600);
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(heading()).toBe(count ? 'Phim 0' : copy.explore);
  if (!count) expect(screen.getByRole('link')).toHaveAttribute('href', '/titles');
  expect(document.querySelector('img')).toBeNull();
});

it('rejects invalid viewer cards, thresholds and unsafe paths, while retaining missing collage slots', () => {
  const invalid = { version: id(0), variants: [{ id: 'p192', width: 192, height: 288, byteLength: 30,
    path: `/admin/titles/${id(0)}/images/poster/${id(0)}/p192` }] };
  const header = { name: 'Biển', id: id(1), visibleCount: 3, posters: [null, invalid, null] };
  const page = { page: 0, size: 20, totalElements: 1, items: [header] };
  expect(decodeDirectory(page, 0).items[0].posters).toEqual([null, null, null]);
  expect(() => decodePins([{ ...header, items: [] }])).toThrow();
  expect(() => decodeHero([{ ...slides[0], episodeId: '../watch' }])).toThrow();
  expect(() => decodeHero([...slides, slides[0]])).toThrow();
  expect(() => decodeDetail({ ...header, description: '', members: page }, 0)).toThrow();
  expect(decodeDirectory({ ...page, page: 1, items: [] }, 1).totalElements).toBe(1);
});

it('clears the manual announcement on reorder or withdrawal while keeping only the current links', () => {
  const view = (items: typeof slides) => <MemoryRouter>
    <Hero slides={items} error={null} retry={vi.fn()} fetching={false} settled />
  </MemoryRouter>;
  const { rerender } = render(view(slides));
  fireEvent.click(button(copy.next));
  const live = document.querySelector('[aria-live=polite]');
  expect(live).toHaveTextContent(copy.position(2, 5, slides[1].title));
  rerender(view([slides[1], slides[2], slides[3]]));
  expect(live).toBeEmptyDOMElement();
  fireEvent.click(button(copy.next));
  expect(live).toHaveTextContent(slides[2].title);
  rerender(view([slides[1], slides[3]]));
  expect(live).toBeEmptyDOMElement();
  expect(document.body).not.toHaveTextContent(slides[2].title);
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href')))
    .toEqual(['/watch/' + id(6), '/titles/' + id(1)]);
});

it.each(['failure', 'empty'])('preserves manual pause through %s and recovery until explicit Play', state => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const view = (items?: typeof slides, error?: Error) => <MemoryRouter>
    <Hero slides={items} error={error} retry={retry} fetching={!items && !error} settled />
  </MemoryRouter>;
  const { rerender } = render(view(slides));
  fireEvent.click(button(copy.next));
  expect(heading()).toBe('Phim 1');
  if (state === 'failure') {
    rerender(view(slides, new Error()));
    fireEvent.click(button(strings.common.retry));
    expect(retry).toHaveBeenCalledOnce();
    rerender(view());
  } else {
    rerender(view([]));
    expect(heading()).toBe(copy.explore);
  }
  rerender(view(slides));
  const current = heading();
  advance(9000);
  expect(heading()).toBe(current);
  fireEvent.click(button(copy.play));
  advance(2500);
  expect(heading()).not.toBe(current);
});

it('does not repeat an earlier manual announcement on focus after automatic rotation', () => {
  mount(false, 3);
  const live = document.querySelector('[aria-live=polite]');
  fireEvent.click(button(copy.next));
  expect(live).toHaveTextContent(copy.position(2, 3, slides[1].title));
  fireEvent.click(button(copy.play));
  expect(live).toBeEmptyDOMElement();
  advance(2600);
  const watch = screen.getByRole('link', { name: copy.WATCH });
  act(() => watch.focus());
  expect(watch).toHaveFocus();
  expect(watch).toHaveAttribute('href', '/watch/' + slides[2].episodeId);
  expect(heading()).toBe(slides[2].title);
  expect(live).toBeEmptyDOMElement();
  advance(2600);
  expect(heading()).toBe(slides[2].title);
  fireEvent.click(button(copy.previous));
  expect(live).toHaveTextContent(copy.position(2, 3, slides[1].title));
});
