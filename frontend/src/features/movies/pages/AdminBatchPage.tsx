import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { Button, LinkButton } from '../../../components/Button';
import { Select, TextInput } from '../../../components/Primitives';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { useApiClient } from '../../auth/AuthContext';
import { isCanonicalUuid } from '../../../lib/uuid';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { batchText as t } from '../../../strings/batch';
import { queue } from '../../../strings/encoding';
import { studio } from '../../../strings/encodingStudio';
import { getAdminMovie, type AdminTitleDetail } from '../adminMoviesApi';
import { adminTitleNavigation } from '../adminMovieNavigation';
import { evaluate, initialBasis, plan, suggest, type Basis, type Match } from '../batchPlan';
import { batchPath, pendingReplacements, useCoordinator, type Batch, type Coordinator } from '../batchUpload';
import { type AdminEpisode, episodesPath, loadAll } from '../catalogAdminApi';
import { AdminTitleHeader } from '../components/AdminTitleHeader';
import { queueLink } from '../encodingQueue';
import { VIDEO_FILE_ACCEPT } from '../videoUpload';
import './encoding.css';

function label(episode: AdminEpisode) {
  return t.episode(episode.ordinal, episode.displayLabel, episode.name);
}

function Receipt({ batch, control, review }: {
  batch: Batch; control: Coordinator; review: (files: File[]) => void;
}) {
  const { rows, state, title } = batch;
  const [checked, setChecked] = useState(false);
  const unknown = rows.some(row => row.phase === 'unknown');
  const remaining = rows.filter(row => !row.reselect && ['queued', 'blocked', 'failed'].includes(row.phase));
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return <section className="encoding grid grid-cols-1 gap-4">
    <h1 className="text-page font-bold" tabIndex={-1} ref={heading}>{t.results}</h1>
    <p>{[title.title, title.partLabel, title.slug, title.id].filter(Boolean).join(' · ')}</p>
    <p role="status">{t.tally(rows.filter(row => row.phase === 'accepted').length, rows.length)}
      {state !== 'running' && ` · ${t[state]}`}</p>
    <p className="text-sm text-text-muted">{t.help} {t.transient}</p>
    {unknown && <p role="alert" className="text-amber-200">{studio.unknown}</p>}
    <div className="flex flex-wrap gap-2">
      {state === 'running' && <Button onClick={control.stop}>{t.stop}</Button>}
      <LinkButton variant="secondary" state={batch.origin} to={queueLink(title.id)}>{queue.heading}</LinkButton>
      <LinkButton variant="ghost" state={batch.origin} to={episodesPath(title.id)}>{queue.back}</LinkButton>
    </div>
    <ol className="encoding-panel divide-y divide-line">
      {rows.map(row => <li className="encoding-row" key={row.episode.id}>
        <div>{studio.match(row.file.name, label(row.episode))}
          <p className="text-sm text-text-muted">{row.episode.id}</p>
        </div>
        <div>
          <strong>{t.phase[row.phase]} {row.phase === 'sending' && row.percent != null && `${row.percent}%`}</strong>
          <p>{row.detail} {row.requestId}</p>
          {row.assetId && <p className="text-sm text-text-muted">{t.receipt} · {row.assetId}</p>}
        </div>
        <div><LinkButton variant="secondary" state={batch.origin}
          to={queueLink(title.id, row.episode.id)}>{queue.reconcile}</LinkButton></div>
      </li>)}
    </ol>
    {(state === 'paused' || state === 'finished') && <>
      <p>{studio.receipt}</p>
      {unknown && <label><input type="checkbox" checked={checked}
        onChange={e => setChecked(e.target.checked)} /> {t.checked}</label>}
      <div className="flex flex-wrap gap-2">
        {!!remaining.length && <Button disabled={unknown && !checked}
          onClick={() => review(remaining.map(row => row.file))}>{t.retry}</Button>}
        <Button disabled={unknown && !checked} variant="secondary" onClick={control.clear}>{t.finish}</Button>
      </div>
    </>}
  </section>;
}

function Matching({ movie: loadedTitle, episodes: loadedEpisodes, initial, control, busy }: {
  busy: Set<string>;
  movie: AdminTitleDetail; episodes: AdminEpisode[]; initial: File[]; control: Coordinator;
}) {
  // Freeze the identifiers, labels, ordinals and existing winner the administrator actually reviewed.
  // Each transfer compares this snapshot with fresh server data before constructing a body.
  const [{ movie, episodes }] = useState({ movie: loadedTitle, episodes: loadedEpisodes });
  const [basis, setBasis] = useState<Basis>(initialBasis);
  const [matches, setMatches] = useState(() => suggest(initial, episodes, initialBasis));
  const [review, setReview] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = evaluate(matches, movie, episodes, busy);
  const targets = plan(rows);
  const { origin } = adminTitleNavigation(useLocation().state, movie.franchise?.id);
  const used = new Set(targets.map(row => row.episode.id));
  const missing = episodes.filter(episode => !used.has(episode.id));
  const invalid = rows.filter(row => row.issue).length;
  useEffect(() => {
    if (!matches.length) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [matches.length]);
  const changeBasis = (next: Basis) => {
    setBasis(next);
    setMatches(suggest(matches.map(row => row.file), episodes, next));
  };
  const edit = (index: number, patch: Partial<Match>) => {
    const updated = matches.map((row, i) => i === index ? { ...row, ...patch } : row);
    const evaluated = evaluate(updated, movie, episodes, busy);
    setMatches(updated.map((row, i) => ({ ...row, selected: row.selected && evaluated[i].eligible })));
  };
  const stage = (value: boolean) => {
    setReview(value);
    heading.current?.focus();
  };
  return <section className="encoding grid min-w-0 grid-cols-1 gap-5">
    <AdminTitleHeader movie={movie} section="batch" />
    <h2 ref={heading} tabIndex={-1} className="text-xl font-bold">{review ? t.review : t.files}</h2>
    <p>{[movie.title, movie.partLabel, movie.slug, movie.id].filter(Boolean).join(' · ')}</p>
    <p className="text-sm text-text-muted">{t.guide} {studio.limits} {t.transient}</p>
    {!review && <>
      <fieldset className="encoding-panel encoding-fields">
        <label>{t.basis}<Select value={basis.mode} onChange={event =>
          changeBasis({ ...basis, mode: event.target.value as Basis['mode'] })}>
          <option value="part">{t.part}</option><option value="whole">{t.whole}</option>
          <option value="manual">{t.manual}</option>
        </Select></label>
        {basis.mode === 'whole' && <>
          <label>{t.season}<TextInput inputMode="numeric" value={basis.season}
            onChange={event => changeBasis({ ...basis, season: event.target.value })} /></label>
          <label>{t.first}<TextInput inputMode="numeric" value={basis.first}
            onChange={event => changeBasis({ ...basis, first: event.target.value })} /></label>
        </>}
        <label>{t.choose}<TextInput type="file" multiple accept={VIDEO_FILE_ACCEPT} onChange={event => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length) setMatches([...matches, ...suggest(files, episodes, basis)]);
        }} /></label>
      </fieldset>
      <p>{t.special}</p>
    </>}
    <p role="status">{t.count(targets.length, matches.length, invalid)}</p>
    {review ? <>
      <p>{t[basis.mode]} {basis.mode === 'whole' && `· ${t.season} ${basis.season} · ${t.first} = ${basis.first}`}</p>
      <ol className="encoding-panel divide-y divide-line">
        {targets.map(({ episode, file }) => <li className="py-3" key={episode.id}>
          <strong>{studio.match(file.name, label(episode))}</strong>
          <p className="text-sm text-text-muted">{episode.id}</p>
          {episode.currentReadyAssetId && <p className="text-amber-200">{studio.ready}</p>}
        </li>)}
      </ol>
      {rows.filter(row => !row.eligible || !row.selected).map((row, i) => <p key={i}>
        {row.file.name} · {row.issue || t.excluded}
      </p>)}
      {!!missing.length && <p>{t.missing(missing.map(label).join(', '))}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => stage(false)}>{t.back}</Button>
        <Button disabled={!targets.length} onClick={() => control.start(movie, targets, origin)}>
          {t.submit(targets.length)}
        </Button>
      </div>
    </> : !!matches.length && <>
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" disabled={!rows.some(row => row.eligible)}
          onClick={() => setMatches(matches.map((row, i) => ({ ...row, selected: rows[i].eligible })))}>
          {t.selectAll}
        </Button>
        <Button disabled={!targets.length} onClick={() => stage(true)}>{t.review}</Button>
      </div>
      <ol className="encoding-panel divide-y divide-line">
        {rows.map((row, index) => <li key={index} className="encoding-row">
          <div>
            <strong>{row.file.name}</strong>
            <p className={row.issue ? 'text-amber-200' : 'text-text-muted'}>
              {row.issue ?? (row.excluded ? t.excluded : row.manual ? t.manual : t.proposed)}
            </p>
          </div>
          <label className="grid min-w-0 content-start gap-1">{t.target}
            <Select disabled={row.excluded} value={row.episodeId} onChange={event =>
              edit(index, { episodeId: event.target.value, manual: true, selected: false })}>
              <option value="">{t.unmapped}</option>
              {episodes.map(item => <option value={item.id} key={item.id}>{label(item)}</option>)}
            </Select>
            {row.episode && <span className="text-sm text-text-muted">
              {label(row.episode)} · {row.episode.id}
            </span>}
          </label>
          <div className="grid content-start gap-2">
            <label><input type="checkbox" disabled={!row.eligible} checked={row.eligible && row.selected}
              onChange={e => edit(index, { selected: e.target.checked })} /> {t.selected}</label>
            <Button variant="secondary" onClick={() => edit(index, { excluded: !row.excluded, selected: false })}>
              {row.excluded ? t.include : t.exclude}
            </Button>
          </div>
        </li>)}
      </ol>
      <div><Button disabled={!targets.length} onClick={() => stage(true)}>{t.review}</Button></div>
    </>}
  </section>;
}

export default function AdminBatchPage() {
  const titleId = useParams().movieId?.toLowerCase() ?? '';
  return <BatchPage key={titleId} titleId={titleId} />;
}

function BatchPage({ titleId }: { titleId: string }) {
  const control = useCoordinator();
  const [initial, setInitial] = useState<File[]>([]);
  if (!isCanonicalUuid(titleId) || !control) return <NotFoundPage />;
  if (control.batch) return control.batch.title.id === titleId
    ? <Receipt batch={control.batch} control={{ ...control, clear: () => {
      setInitial([]);
      control.clear();
    } }} review={files => {
      setInitial(files);
      control.clear();
    }} />
    : <section><p>{t.different}</p><LinkButton state={control.batch.origin}
      to={batchPath(control.batch.title.id)}>{t.tray}</LinkButton></section>;
  return <Targets titleId={titleId} initial={initial} control={control} />;
}

function Targets({ titleId, initial, control }: {
  titleId: string; initial: File[]; control: Coordinator;
}) {
  const apiClient = useApiClient();
  const { data, error, isError, refetch } = useQuery({
    queryKey: ['upload-targets', titleId],
    queryFn: async ({ signal }) => {
      const movie = await getAdminMovie(apiClient, titleId, signal);
      const episodes = await loadAll<AdminEpisode>(apiClient, episodesPath(titleId), signal);
      if (movie.id !== titleId || episodes.items.some(item => item.titleId !== titleId)
        || episodes.page.totalElements !== episodes.items.length) throw new Error('Inconsistent episode list');
      const busy = await pendingReplacements(apiClient, titleId, episodes.items, signal);
      return { movie, episodes: episodes.items, busy };
    },
    gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false
  });
  if (isError) return <ErrorState title={t.bad} error={error} onRetry={() => void refetch()} />;
  if (!data) return <LoadingState label={t.loading} />;
  if (data.movie.contentType === 'MOVIE' || data.movie.contentType === 'UNKNOWN') return <NotFoundPage />;
  return <Matching movie={data.movie} episodes={data.episodes} initial={initial} control={control} busy={data.busy} />;
}
