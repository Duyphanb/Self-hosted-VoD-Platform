import { createContext, useContext, useLayoutEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, LinkButton } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { ApiRequestError } from '../../lib/api/client';
import { isCanonicalUuid } from '../../lib/uuid';
import { vietnameseStrings as strings } from '../../strings/vi';
import { Pagination } from '../../components/Pagination';
import { useAuth } from '../auth/AuthContext';
import { CardVisit } from '../movies/components/CardVisit';
import { HomeCard } from '../movies/components/HomeCard';
import { MovieGridSkeleton } from '../movies/components/MovieGrid';
import { HomeVisibility } from '../movies/homeVisibility';
import { LibraryLoading } from './LibraryLoading';
import { LibraryFeedback } from './libraryApi';
import { More } from './More';
import { listError, listPage, listPath, overview, useItems, useListEdit, useLists, type PersonalList } from './listApi';

const t = strings.lists;
const l = strings.library;

const Refresh = createContext<ReactNode>(null);

function readFailure(query: { error: Error | null; refetch: () => Promise<unknown> }) {
  if (!query.error) return null;
  const gone = listError(query.error) === t.gone;
  return <ErrorState title={gone ? t.gone : l.failed} error={query.error} onRetry={() => void query.refetch()} />;
}

function unavailable(query: { error: Error | null }) {
  return query.error instanceof ApiRequestError && [401, 403, 404].includes(query.error.status);
}

// A successful removal unmounts the mutation observer before its per-call callback can run.
function useRemovalFocus() {
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (focused.current && !focused.current.isConnected) {
      focused.current = null;
      if (document.activeElement === document.body) {
        document.querySelector<HTMLElement>('main h1')?.focus();
      }
    }
  });
  return (event: React.FocusEvent) => {
    focused.current = event.target.closest('li');
  };
}

export function ListReturn({ context }: { context?: URLSearchParams }) {
  const [params] = useSearchParams();
  const id = (context ?? params).get('list');
  const page = listPage((context ?? params).get('listPage'));
  return isCanonicalUuid(id) ? <Link className="underline"
    to={listPath(id) + (page ? '&page=' + page : '')}>← {t.back}</Link> : null;
}

function Popup({ label, hint, children, status }: {
  label: string; hint: string; children: (close: () => void) => ReactNode; status?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const refresh = useContext(Refresh);
  const dialog = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const close = () => setOpen(false);
  // Size the grid with the longest label, including its wrapped lines at 200% text.
  return <div className={label === t.pick ? 'min-w-0 max-w-full' : undefined}>
    <Button aria-haspopup="dialog" variant={label === t.create ? 'primary' : 'secondary'}
      size={label === t.pick ? 'compact' : 'default'}
      className={label === t.pick ? 'min-h-10 max-w-full' : ''}
      aria-label={status ? label + ' · ' + status : label} onClick={() => setOpen(true)}>
      {label === t.pick ? <span data-reserve={t.unverified}
        className="grid min-w-0 grid-cols-1 items-center text-start before:invisible before:col-start-1 before:row-start-1
          before:content-[attr(data-reserve)]">
        <span className="col-start-1 row-start-1">
          {status ?? <><span aria-hidden="true" className="mr-1">＋</span>{strings.series.lists}</>}
        </span>
      </span> : label}
    </Button>
    {open && <Dialog portal labelledBy={id} describedBy={id + '-hint'} dialogRef={dialog}
      initialFocusRef={heading} onEscape={close}>
      <div className="grid min-w-0 grid-cols-1 gap-3 [overflow-wrap:anywhere]">
        <h2 ref={heading} tabIndex={-1} id={id} className="text-xl font-bold">{label}</h2>
        <p id={id + '-hint'}>{hint}</p>
        {refresh}
        {children(close)}
      </div>
    </Dialog>}
  </div>;
}

type CreateSource = Pick<ReturnType<typeof useLists>, 'data' | 'isError' | 'isFetching'>;

function NameForm({ list, close, source }: { list?: PersonalList; close?: () => void; source?: CreateSource }) {
  const hint = useId();
  const [name, setName] = useState(list?.name ?? '');
  const [invalid, setInvalid] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const edit = useListEdit();
  const feedback = useContext(LibraryFeedback);
  const normalized = name.normalize('NFC');
  // Java preserves format characters such as U+FEFF. JS trim would remove them.
  const stored = normalized.replace(/\p{Z}+/gu, ' ').replace(/^ | $/g, '');
  const message = edit.error && listError(edit.error);
  const match = !list && uncertain && source?.data?.find(row =>
    row.name === stored);
  const blocked = !!match || !!source?.isError || !!source?.isFetching;
  return <form className="grid grid-cols-1 gap-3" onSubmit={event => {
    event.preventDefault();
    if (edit.isPending || blocked) return;
    if (!stored || [...normalized].length > 100 || /[\p{Cc}\p{Cs}]/u.test(normalized)) {
      setInvalid(true);
      return;
    }
    edit.mutate({ method: list ? 'PUT' : 'POST', id: list?.id, name: normalized }, {
      onError: error => {
        if (listError(error) === t.unknown) setUncertain(true);
      },
      onSuccess: () => {
        setUncertain(false);
        feedback?.(t.updated);
        setName('');
        close?.();
      }
    });
  }}>
    <label>{t.name}
      <input aria-describedby={hint} className="mt-1 w-full rounded-control border border-control-boundary bg-bg p-2"
        value={name} readOnly={edit.isPending} aria-invalid={invalid || (!!message && !match)}
        onChange={event => {
          setName(event.target.value);
          setInvalid(false);
          setUncertain(false);
          edit.reset();
        }} />
    </label>
    <p id={hint} className="text-sm text-text-muted">{t.nameHint}</p>
    {invalid || message ? <p role="alert">{invalid ? t.invalid : match ? t.found : message}
      {match && <> <Link className="underline" to={listPath(match.id)}>{match.name}</Link></>}
    </p> : edit.isSuccess && <p role="status">{t.updated}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" className={close ? '' : 'w-full'} loading={edit.isPending} disabled={blocked}>
        {list ? t.rename : t.create}
      </Button>
      {close && <Button variant="secondary" onClick={close}>{strings.common.cancel}</Button>}
    </div>
  </form>;
}

function Actions({ list, detail }: { list: PersonalList; detail?: boolean }) {
  const edit = useListEdit();
  const navigate = useNavigate();
  return <More label={list.name} card={detail ? undefined : 'list'}>
    <Popup label={t.rename} hint={t.private}>{close => <NameForm list={list} close={close} />}</Popup>
    <Popup label={t.delete} hint={t.confirm}>{close => <>
      <strong>{list.name}</strong>
      {edit.error && <p role="alert">{listError(edit.error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={close}>{strings.common.cancel}</Button>
        <Button variant="danger" loading={edit.isPending}
          onClick={() => edit.mutate({ method: 'DELETE', id: list.id }, {
            onSuccess: () => {
              if (detail) void navigate(overview, { replace: true });
              else close();
            }
          })}>{t.delete}</Button>
      </div>
    </>}</Popup>
  </More>;
}

export function CustomLists() {
  const [params] = useSearchParams();
  const id = params.get('list');
  const page = listPage(params.get('page'));
  const { user, generation } = useAuth();
  if (!id) return <Overview />;
  return <>
    <Link className="justify-self-start underline" to={overview}>← {l.tabs.lists}</Link>
    <CardVisit list key={[user?.id, generation, id, page].join(':')}>
      <Detail id={id} page={page} />
    </CardVisit>
  </>;
}

function Overview() {
  const onFocus = useRemovalFocus();
  const query = useLists();
  const failure = readFailure(query);
  if (!query.data || unavailable(query)) return failure ?? <LibraryLoading layout="lists" />;
  return <Refresh.Provider value={failure}>
    {failure}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p>{t.quota(query.data.length)} · {t.private}</p>
      <Popup label={t.create} hint={t.private}>{close => <NameForm source={query} close={close} />}</Popup>
    </div>
    {!query.data.length && <EmptyState title={t.empty} />}
    <ul onFocusCapture={onFocus} className="library-lists">
      {query.data.map(list => <li key={list.id}
        className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-panel border border-line bg-surface p-4">
        <Link className="viewer-card grid min-w-0 flex-1 gap-2" to={listPath(list.id)}>
          <span aria-hidden="true" className="text-2xl text-accent">▤</span>
          <h3 className="text-lg font-semibold">{list.name}</h3>
          <span className="text-sm text-text-muted">{l.countFilms(list.itemCount)}
            {list.updatedAt && <> · {t.changed} {strings.common.formatDateTime(list.updatedAt)}</>}
          </span>
        </Link>
        <Actions list={list} />
      </li>)}
    </ul>
    {!!query.data.length && <p>{t.many}</p>}
  </Refresh.Provider>;
}

function Detail({ id, page }: { id: string; page: number }) {
  const onFocus = useRemovalFocus();
  const navigate = useNavigate();
  const { withdrawn } = useContext(HomeVisibility);
  const query = useItems(id, page);
  const failure = readFailure(query);
  if (!query.data || unavailable(query)) return failure ??
    <LoadingState label={l.loading}><MovieGridSkeleton /></LoadingState>;
  const { pages, list } = query.data;
  const movies = query.data.movies.filter(movie => !withdrawn.has(movie.id));
  const at = (n: number) => listPath(id) + '&page=' + n;
  if (page && page >= pages) return <Navigate replace to={at(Math.max(0, pages - 1))} />;
  return <Refresh.Provider value={failure}>
    {failure}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-2xl font-semibold">{list.name}</h3>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <LinkButton to={'/titles?list=' + id + (page ? '&listPage=' + page : '')}>+ {t.add}</LinkButton>
        <Actions list={list} detail />
      </div>
    </div>
    <div className="flex flex-wrap justify-between gap-2">
      <p>{l.countFilms(list.itemCount)} · {t.private}</p>
      {!!movies.length && <p>{t.range(page * 24 + 1, page * 24 + movies.length, list.itemCount)}</p>}
    </div>
    {!movies.length && <EmptyState title={t.noFilms} />}
    <ul onFocusCapture={onFocus}
      className="grid grid-cols-2 items-start gap-4 sm:grid-cols-4 min-[951px]:grid-cols-6">
      {movies.map(movie => <HomeCard catalog key={movie.id} movie={movie}
        actions={<Membership list={list} titleId={movie.id} remove />} />)}
    </ul>
    <Pagination numberedOnMobile page={page + 1} totalPages={pages}
      onPageChange={value => void navigate(at(value - 1))} />
  </Refresh.Provider>;
}

function Membership({ list, titleId, remove }: { list: PersonalList; titleId: string; remove?: boolean }) {
  const edit = useListEdit();
  const change = () => {
    if (edit.isPending) return;
    edit.mutate({ method: remove || list.checked ? 'DELETE' : 'PUT', id: list.id, titleId });
  };
  return <div>
    {remove ? <Button variant="ghost" onClick={change} loading={edit.isPending}>{t.remove}</Button>
      : <label
        className="my-1 flex cursor-pointer items-center gap-3 rounded-control border border-control-boundary p-2">
        <input type="checkbox" className="size-6 shrink-0 accent-accent" checked={list.checked}
          aria-disabled={edit.isPending} onChange={change} />
        <span>{list.name} · {l.countFilms(list.itemCount)}</span>
      </label>}
    {edit.isPending && <p role="status">{t.saving}</p>}
    {edit.error && <div role="alert">
      {listError(edit.error, true)}
      {listError(edit.error, true) === t.unknown && edit.variables
        && (remove || list.checked !== (edit.variables.method === 'PUT'))
        && <Button variant="secondary" onClick={change}>{strings.common.retry}</Button>}
    </div>}
  </div>;
}

export function ListPicker({ titleId, title }: { titleId: string; title: string }) {
  const query = useLists(titleId);
  const saved = query.data?.filter(list => list.checked).length;
  const status = query.isFetching || query.isPending ? t.checking
    : query.isError ? t.unverified : saved ? t.saved(saved) : undefined;
  return <>
    <ListReturn />
    <Popup label={t.pick} hint={t.hint} status={status}>{close => <>
      <strong>{title}</strong>
      <Choices titleId={titleId} query={query} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link className="text-accent-hover underline" to={overview}>{l.tabs.lists} →</Link>
        <Button variant="secondary" onClick={close}>{t.done}</Button>
      </div>
    </>}</Popup>
  </>;
}

function Choices({ titleId, query }: { titleId: string; query: ReturnType<typeof useLists> }) {
  const failure = readFailure(query);
  if (failure) return failure;
  if (!query.data) return <LoadingState label={l.loading} />;
  return <>
    <p>{t.quota(query.data.length)} · {t.private}</p>
    {!query.data.length && <p>{t.empty}</p>}
    <div className="max-h-[35vh] overflow-y-auto px-1">
      {query.data.map(list => <Membership key={list.id} list={list} titleId={titleId} />)}
    </div>
    <QuickCreate source={query} />
  </>;
}

function QuickCreate({ source }: { source: CreateSource }) {
  const [open, setOpen] = useState(false);
  return <div className="grid grid-cols-1 gap-2">
    <Button className="justify-self-start" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span aria-hidden="true" className="mr-2">{open ? '▾' : '▸'}</span>{t.quick}
    </Button>
    {open && <NameForm source={source} />}
  </div>;
}
