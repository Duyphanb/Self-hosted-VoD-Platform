import { useEffect, useRef, type RefObject } from 'react';
import { matchPath, useLocation, useNavigationType } from 'react-router-dom';

const titles = [
  ['/', 'Home'],
  ['/login', 'Sign in'],
  ['/register', 'Register'],
  ['/forbidden', 'Access forbidden'],
  ['/titles', 'Movies'],
  ['/titles/:id', 'Movie details'],
  ['/watch/:id', 'Watch'],
  ['/account', 'Account'],
  ['/continue-watching', 'Continue watching'],
  ['/admin/titles', 'Manage movies'],
  ['/admin/titles/new', 'New movie'],
  ['/admin/titles/:id/edit', 'Edit movie'],
  ['/admin/titles/:id/video', 'Upload video']
];

export function useRoutePresentation(main: RefObject<HTMLElement>) {
  const { pathname } = useLocation();
  const navigation = useNavigationType();
  const previous = useRef(pathname);
  const navigated = useRef(false);

  useEffect(() => {
    const markInteraction = () => { navigated.current = true; };
    document.addEventListener('click', markInteraction, true);
    document.addEventListener('submit', markInteraction, true);
    return () => {
      document.removeEventListener('click', markInteraction, true);
      document.removeEventListener('submit', markInteraction, true);
    };
  }, []);

  useEffect(() => {
    const title = titles.find(([path]) => matchPath({ path, end: true }, pathname))?.[1] ?? 'Page not found';
    document.title = `${title} · Yuumé`;
    if (previous.current === pathname) return;
    previous.current = pathname;
    // Bootstrap redirects replace the initial entry. A later replacement keeps the focus policy of its visit.
    if (!navigated.current && navigation === 'REPLACE') return;
    navigated.current = true;
    const region = main.current;
    if (!region || (region !== document.activeElement && region.contains(document.activeElement))) return;
    const target = region.querySelector<HTMLElement>('[data-route-focus]') ?? region.querySelector('h1') ?? region;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus();
  }, [main, navigation, pathname]);
}
