import { useEffect, useId, useRef } from 'react';
import { Link } from 'react-router-dom';
import { workspace as t } from '../../../strings/adminWorkspace';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { useMenuPosition } from '../../library/useMenuPosition';
import type { MovieSummary } from '../moviesApi';

export interface MovieActionsProps {
  movie: MovieSummary;
  returnTo: string;
  onArchive(movie: MovieSummary, trigger: HTMLElement): void;
}

export function AdminMovieActions({ movie, returnTo, onArchive }: MovieActionsProps) {
  const { trigger, menu, open, setOpen } = useMenuPosition();
  const id = useId();
  const last = useRef(false);
  const base = '/admin/titles/' + movie.id;
  const series = movie.contentType !== 'MOVIE';
  const label = t.actions(movie.title, movie.slug);
  const show = (fromEnd: boolean) => {
    // Text zoom can move an already focused trigger offscreen without another focus event.
    trigger.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    last.current = fromEnd;
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    const items = menu.current?.querySelectorAll<HTMLElement>('[role=menuitem]');
    // Let the menu itself scroll to its final item on a short viewport or with enlarged text.
    if (items?.length) items[last.current ? items.length - 1 : 0].focus();
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)
        && !trigger.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [menu, open, setOpen, trigger]);

  return <div className="studio-actions">
    <Link state={{ returnTo }} to={base + '/edit'} aria-label={strings.catalog.editAction(movie.title)}
      aria-describedby={'studio-slug-' + movie.id}>
      {t.manage}
    </Link>
    {series && <Link className="studio-episodes" state={{ returnTo }} to={base + '/episodes'}
      aria-describedby={'studio-slug-' + movie.id}>{t.episodes}</Link>}
    <button type="button" ref={trigger} aria-label={label} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={() => {
        if (open) setOpen(false);
        else show(false);
      }} onKeyDown={event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        show(event.key === 'ArrowUp');
      }}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="currentColor">
        {[3, 9, 15].map(x => <circle key={x} cx={x} cy="9" r="1.6" />)}
      </svg>
    </button>
    {open && <div ref={menu} role="menu" id={id} aria-label={label} onKeyDown={event => {
      if (event.key === 'Tab' || event.key === 'Escape') {
        if (event.key === 'Escape') event.preventDefault();
        close();
        return;
      }
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]'));
      const index = items.findIndex(item => item === document.activeElement);
      const target = { Home: 0, End: items.length - 1, ArrowDown: (index + 1) % items.length,
        ArrowUp: (index + items.length - 1) % items.length };
      if (Object.prototype.hasOwnProperty.call(target, event.key)) {
        event.preventDefault();
        items[target[event.key as keyof typeof target]].focus();
      }
    }}>
      {/* Viewer access is published-only, independent of video availability (ADR-013 D3). */}
      {movie.status === 'PUBLISHED' && <Link role="menuitem" tabIndex={-1} to={'/titles/' + movie.id}
        aria-label={strings.catalog.viewAction(movie.title)} onClick={close}>{strings.catalog.view}</Link>}
      <Link role="menuitem" tabIndex={-1} state={{ returnTo }} to={base + '/edit'} onClick={close}>
        {t.edit}
      </Link>
      {(series || movie.videoStatus === 'READY') && <Link role="menuitem" tabIndex={-1}
        state={{ returnTo }} to={base + '/episodes'} onClick={close}>{series ? t.episodes : t.video}</Link>}
      {!series && <Link role="menuitem" tabIndex={-1} state={{ returnTo }} to={base + '/video'}
        aria-label={strings.upload.forTitle(movie.title)} onClick={close}>{strings.upload.heading}</Link>}
      {movie.status !== 'ARCHIVED' && <button type="button" role="menuitem" tabIndex={-1}
        aria-label={strings.catalog.archiveAction(movie.title)} onClick={() => {
          close();
          if (trigger.current) onArchive(movie, trigger.current);
        }}>{strings.catalog.archive}</button>}
    </div>}
  </div>;
}
