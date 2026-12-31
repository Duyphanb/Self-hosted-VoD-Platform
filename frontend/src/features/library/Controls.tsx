import { useContext, useEffect, useId, useRef, useState } from 'react';
import { useMenuPosition } from './useMenuPosition';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { vietnameseStrings as strings } from '../../strings/vi';
import { LIBRARY_STATUSES, type EpisodeSummary, type MovieDetail } from '../movies/moviesApi';
import { LibraryFeedback, parseScore, useChange, type Change, type Status } from './libraryApi';

const t = strings.library;

function useDialogReturn() {
  const trigger = useRef<HTMLButtonElement>(null);
  const origin = useRef<{ main: HTMLElement; following: HTMLAnchorElement[] }>();
  function remember() {
    const main = trigger.current?.closest('main');
    if (!main) return;
    const rows = [...main.querySelectorAll('article')];
    const index = rows.findIndex(row => row.contains(trigger.current));
    const following = rows.slice(index + 1).flatMap(row => [...row.querySelectorAll('a')]);
    origin.current = { main, following };
  }
  function returnFocus() {
    // React can detach the trigger ref before the dialog cleanup runs.
    const source = origin.current;
    // Restore the opener before the shell sees a detached focus target and
    // moves focus outside the disclosure. A removed row needs a later fallback.
    trigger.current?.focus();
    requestAnimationFrame(() => {
      if (trigger.current?.isConnected) return;
      if (!source?.main.isConnected) return;
      const { main, following } = source;
      // A second Escape can close More and focus its trigger before this frame.
      // Only replace lost focus or the shell's fallback after a row disappears.
      const active = document.activeElement;
      const heading = main.querySelector<HTMLElement>('h1');
      if (active && active !== document.body && active !== main && active !== heading) return;
      const ratings = main.querySelector<HTMLElement>('[data-library-tab="ratings"][aria-current]');
      const next = following.find(link => link.isConnected);
      (ratings ?? next ?? heading ?? main).focus();
    });
  }
  return { trigger, remember, returnFocus };
}

function Feedback({ action }: { action: ReturnType<typeof useChange> }) {
  const announce = useContext(LibraryFeedback);
  if (action.isError) return <p role="alert" className="text-danger">{t.writeFailed}</p>;
  if (action.isPending) return <span role="status">{t.saving}</span>;
  return !announce && action.isSuccess ? <span role="status">{t.saved}</span> : null;
}

export function Rating({ id, score, title, compact, hero }: {
  hero?: boolean; compact?: boolean; id: string; score: number | null; title: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const { trigger, remember, returnFocus } = useDialogReturn();
  const input = useRef<HTMLInputElement>(null);
  const label = useId();
  const action = useChange();
  const value = parseScore(draft ?? '');
  const invalid = !!draft?.trim() && value === null;
  const failedDelete = action.isError && action.variables?.method === 'DELETE';
  useEffect(() => {
    if (action.isError) (failedDelete ? removeButton : saveButton).current?.focus();
  }, [action.isError, failedDelete]);
  const close = () => {
    if (!action.isPending) setDraft(null);
  };
  function change(text: string) {
    setDraft(text);
    if (action.isError) action.reset();
  }
  function save(remove: boolean) {
    if (action.isPending) return;
    if (!remove && value === null) {
      input.current?.focus();
      return;
    }
    const path = `/titles/${id}/rating`;
    action.mutate(remove || value === null ? { path, method: 'DELETE', feedback: t.removed }
      : { path, method: 'PUT', json: { rating: value }, feedback: t.scoreSaved(value) },
    { onSuccess: () => setDraft(null) });
  }
  return <div data-rated={compact ? score !== null : undefined}>
    <Button ref={trigger} variant={compact ? 'ghost' : 'secondary'} className={hero ? 'min-h-10' : ''}
      size={compact || hero ? 'compact' : 'default'} onClick={() => {
      remember();
      action.reset();
      change(score === null ? '' : t.format(score));
    }}>
      <span aria-hidden="true" className="mr-2 text-lg text-accent-hover">{score === null ? '☆' : '★'}</span>
      <span className={compact || hero ? 'sr-only' : 'mr-1'}>{t.score} · </span>
      {score === null ? hero ? strings.series.rate : t.unrated
        : compact ? t.format(score) : strings.catalog.rating(score)}
      <span className="sr-only"> · {title}</span>
    </Button>
    {draft === null ? (action.isSuccess && <Feedback action={action} />) : (
      <Dialog portal wide labelledBy={label} describedBy={label + '-privacy'} dialogRef={dialog}
        initialFocusRef={input} onEscape={close} returnFocus={returnFocus}>
        <form className="grid min-w-0 grid-cols-1 gap-5 [overflow-wrap:anywhere]" onSubmit={event => {
          event.preventDefault();
          save(false);
        }}>
          <div>
            <h2 className="flex justify-between text-xl font-bold" id={label}>
              {t.score}<span className="sr-only"> · {title}</span>
              <span aria-hidden="true" className="text-accent-hover">♡</span>
            </h2>
            <p className="mt-1 text-sm text-text-muted" id={label + '-privacy'}>{t.private}</p>
          </div>
          <div className="grid grid-cols-1 justify-items-center gap-2 text-center text-sm text-text-muted">
            <p className="font-bold text-accent-hover">{t.comment(value)}</p>
            <label>
              <span className="sr-only">{t.edit}</span>
              <input className="w-44 max-w-[75%] rounded-full border border-control-boundary bg-bg py-3 text-center text-3xl font-bold text-text"
                placeholder="—" ref={input} onFocus={e => e.target.select()} inputMode="decimal" autoComplete="off" value={draft} readOnly={action.isPending}
                aria-invalid={invalid} aria-describedby={label + (invalid ? '-invalid' : '-hint')}
                onChange={e => change(e.target.value)} />
              <span aria-hidden="true"> / 10</span>
            </label>
            <p id={label + '-hint'}>{t.hint}</p>
            {invalid && <p id={label + '-invalid'} className="text-danger" role="alert">{t.invalid}</p>}
          </div>
          <fieldset className="min-w-0">
            <legend className="mb-2 font-semibold"><span aria-hidden="true">⚡ </span>{t.quick}</legend>
            <div className="grid grid-cols-5 gap-1 sm:gap-2">
              {Array.from({ length: 10 }, (_, i) => i + 1).map(n => (
                <Button key={n} variant={n === value ? 'primary' : 'secondary'} size="compact" className="!min-h-11 !px-0"
                  disabled={action.isPending} aria-pressed={n === value} onClick={() => change(t.format(n))}>
                  {n}
                </Button>
              ))}
            </div>
          </fieldset>
          {action.isError ? <p role="alert" className="text-danger">{t.scoreFailed(score)}</p>
            : <Feedback action={action} />}
          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
            {score !== null && <Button ref={removeButton} variant="ghost" className="mr-auto" disabled={action.isPending}
              onClick={() => save(true)}>{failedDelete ? strings.common.retry : t.remove}</Button>}
            <Button variant="secondary" disabled={action.isPending} onClick={close}>{strings.common.cancel}</Button>
            <Button ref={saveButton} type="submit" disabled={value === null} loading={action.isPending}>
              <span aria-hidden="true" className="mr-2">♡</span>
              {action.isError && !failedDelete ? strings.common.retry : t.save}
            </Button>
          </div>
        </form>
      </Dialog>
    )}
  </div>;
}

const markers = {
  PLANNING: ['◷', 'text-text-muted'], WATCHING: ['▶', 'text-accent-hover'],
  COMPLETED: ['✓', 'text-success'], PAUSED: ['Ⅱ', 'text-warning'],
  DROPPED: ['⊗', 'text-danger'], REWATCHING: ['↻', 'text-accent-hover']
};

export function StatusLabel({ status }: { status: Status }) {
  const [icon, color] = markers[status];
  return <><span aria-hidden="true" className={'mr-1 font-bold ' + color}>{icon}</span>{t.statuses[status]}</>;
}

export function Tracking({ id, status, pagePath }: {
  id: string; status: MovieDetail['libraryStatus']; pagePath?: string
}) {
  const action = useChange();
  const { trigger, menu, open, setOpen } = useMenuPosition();
  const options = [null, ...LIBRARY_STATUSES];
  useEffect(() => {
    if (open) (menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')
      ?? menu.current?.querySelector('button'))?.focus();
  }, [menu, open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function choose(next: Status | null) {
    close();
    if (action.isPending || next === status) return;
    const path = `/me/library/${id}`;
    const inline = pagePath ? { pagePath, titleId: id, status: next } : undefined;
    action.mutate(next ? { path, inline, method: 'PUT', json: { status: next } }
      : { path, inline, method: 'DELETE' });
  }

  return <div className="library-tracking relative min-w-0 max-w-full" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <Button ref={trigger} variant="secondary" size="compact" className="min-h-9" data-tracking={status}
      aria-haspopup="menu" aria-expanded={open} aria-disabled={action.isPending}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!action.isPending) setOpen(true);
        }
      }} onClick={() => !action.isPending && setOpen(!open)}>
      <span className="sr-only">{t.status} · </span>
      {status === 'UNKNOWN' ? strings.common.unknown : status ? <StatusLabel status={status} /> : t.unset}
      <span aria-hidden="true" className="ml-2">⌄</span>
    </Button>
    {open && <div ref={menu} role="menu" aria-label={t.status}
      className="fixed z-30 grid w-52 max-w-[90vw] overflow-auto overscroll-contain rounded-control border border-line bg-raised p-1 shadow-xl">
      {options.map((item, index) => <button key={item ?? 'none'} type="button" tabIndex={-1}
        role="menuitemradio" aria-checked={item === status} onClick={() => choose(item)}
        className="rounded-control p-2 text-left text-sm hover:bg-surface aria-checked:bg-selected-bg"
        onKeyDown={event => {
          const count = options.length;
          const next = { ArrowDown: (index + 1) % count, ArrowUp: (index + count - 1) % count,
            Home: 0, End: count - 1 }[event.key];
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (next !== undefined) {
            event.preventDefault();
            menu.current?.querySelectorAll('button')[next].focus();
          }
        }}>{item ? <StatusLabel status={item} /> : t.unset}</button>)}
    </div>}
    <Feedback action={action} />
  </div>;
}

export function Action({ change, label, description, destructive, compact, onError }: {
  change: Change; label: string; description?: string; destructive?: boolean; compact?: boolean;
  onError?: (error: unknown) => void;
}) {
  // A menu can close before the server answers. Keep error handling on the mutation itself.
  const action = useChange(onError);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const { trigger, remember, returnFocus } = useDialogReturn();
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = () => {
    if (!action.isPending) setOpen(false);
  };
  const submit = () => action.mutate(change, { onSuccess: () => setOpen(false) });
  return <div>
    <Button ref={trigger} variant="secondary" className={compact
      ? '!min-h-9 !border-transparent !bg-transparent !px-1 !py-1 text-sm hover:underline'
      : destructive ? '!text-danger' : ''}
      aria-disabled={action.isPending} onClick={() => {
      // Keep focus while hiding a card so the shell can recover it when the card disappears.
      if (action.isPending) return;
      remember();
      action.reset();
      if (description) setOpen(true);
      else submit();
    }}>{label}</Button>
    {open ? <Dialog portal labelledBy={id} describedBy={id + '-info'} dialogRef={dialog}
      initialFocusRef={cancel} onEscape={close} returnFocus={returnFocus}>
      <h2 className="text-xl font-semibold" id={id}>{label}</h2>
      <p className="my-4 [overflow-wrap:anywhere]" id={id + '-info'}>{description}</p>
      <Feedback action={action} />
      <div className="flex flex-wrap gap-2">
        <Button ref={cancel} variant="secondary" disabled={action.isPending} onClick={close}>
          {strings.common.cancel}
        </Button>
        <Button variant="danger" loading={action.isPending} onClick={submit}>{t.confirm}</Button>
      </div>
    </Dialog> : !description || action.isSuccess ? <Feedback action={action} /> : null}
  </div>;
}

export function ResetProgress({ id, title }: { id: string; title: string }) {
  return <Action label={t.reset} description={title + ' · ' + t.resetInfo}
    change={{ path: `/titles/${id}/progress`, method: 'DELETE' }} />;
}

export function Mark({ episode, completed, compact }: {
  episode: EpisodeSummary; completed: boolean; compact?: boolean;
}) {
  if (!completed && episode.videoStatus !== 'READY') return null;
  return <Action compact={compact} label={completed ? t.unwatched : t.watched}
    change={{ path: `/episodes/${episode.id}/watched`, method: completed ? 'DELETE' : 'PUT' }} />;
}
