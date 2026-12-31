import { vietnameseStrings as strings } from '../strings/vi';
import { useEffect, useRef, type RefObject } from 'react';
import { matchPath, useLocation, useNavigationType } from 'react-router-dom';
import { editorial } from '../strings/editorial';

const titles = [
  ['/collections', editorial.collections],
  ['/collections/:id', editorial.collection],
  ['/admin/collections/:editor?', editorial.admin],
  ['/', strings.layout.home],
  ['/home', strings.layout.home],
  ['/login', strings.auth.signIn],
  ['/register', strings.auth.register],
  ['/forbidden', strings.layout.accessForbidden],
  ['/titles', strings.catalog.titles],
  ['/search', strings.search.heading],
  ['/franchises/:id', strings.series.franchise],
  ['/titles/:id', strings.catalog.details],
  ['/watch/:id', strings.layout.watch],
  ['/movies/:id/watch', strings.layout.watch],
  ['/account', strings.settings.heading],
  ['/library', strings.library.title],
  ['/continue-watching', strings.progress.continueWatching],
  ['/admin/titles', strings.layout.adminTitles],
  ['/admin/titles/new', strings.catalog.newTitle],
  ['/admin/titles/:id/edit', strings.catalog.editTitle],
  ['/admin/titles/:id/video', strings.upload.heading],
  ['/admin/franchises', strings.admin.franchises],
  ['/admin/franchises/:id', strings.admin.franchises],
  ['/admin/titles/:id/episodes', strings.admin.episodes],
  ['/admin/titles/:id/episodes/:episodeId/video', strings.upload.heading]
];

/** Moves focus to the page's focus target: a marked element, else its heading, else the main region itself. */
function focusPage(region: HTMLElement) {
  const target = region.querySelector<HTMLElement>('[data-route-focus]') ?? region.querySelector('h1') ?? region;
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus();
}

/**
 * The shell owns focus on page changes (UI-BRIEF section 8): after an in-app navigation it focuses the new page, and
 * when the focused element is removed (a loading heading replaced, a menu or its trigger unmounted) it moves focus to
 * the page instead of leaving it on the document body.
 */
export function useRoutePresentation(main: RefObject<HTMLElement>) {
  const { pathname } = useLocation();
  const navigation = useNavigationType();
  const previous = useRef(pathname);
  const navigated = useRef(false);

  useEffect(() => {
    const markInteraction = () => {
      navigated.current = true;
    };
    document.addEventListener('click', markInteraction, true);
    document.addEventListener('submit', markInteraction, true);
    return () => {
      document.removeEventListener('click', markInteraction, true);
      document.removeEventListener('submit', markInteraction, true);
    };
  }, []);

  useEffect(() => {
    // Only focus that code or the keyboard placed is rescued; a pointer press is the user's own choice of focus.
    let lastFocused: Element | null = null;
    const remember = (event: FocusEvent) => {
      lastFocused = event.target instanceof Element ? event.target : null;
    };
    const forget = () => {
      lastFocused = null;
    };
    // Focus that leaves to nowhere while its element stays on the page was moved away on purpose (a blur); a later
    // removal of that element must not pull focus back.
    const leave = (event: FocusEvent) => {
      const target = event.target;
      if (event.relatedTarget || !(target instanceof Element)) return;
      queueMicrotask(() => {
        if (target.isConnected && lastFocused === target) lastFocused = null;
      });
    };
    const rescue = () => {
      const region = main.current;
      const active = document.activeElement;
      if (!region || !lastFocused || lastFocused.isConnected) return;
      if (active && active !== document.body) return;
      lastFocused = null;
      focusPage(region);
    };
    const observer = new MutationObserver(rescue);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('focusin', remember);
    document.addEventListener('focusout', leave);
    document.addEventListener('pointerdown', forget, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', remember);
      document.removeEventListener('focusout', leave);
      document.removeEventListener('pointerdown', forget, true);
    };
  }, [main]);

  useEffect(() => {
    const title = titles.find(([path]) => matchPath({ path, end: true }, pathname))?.[1] ?? strings.layout.notFound;
    document.title = `${title} · Yuumé`;
    if (previous.current === pathname) return;
    previous.current = pathname;
    // Bootstrap redirects replace the initial entry. A later replacement keeps the focus policy of its visit.
    if (!navigated.current && navigation === 'REPLACE') return;
    navigated.current = true;
    const region = main.current;
    if (!region || (region !== document.activeElement && region.contains(document.activeElement))) return;
    focusPage(region);
  }, [main, navigation, pathname]);
}
