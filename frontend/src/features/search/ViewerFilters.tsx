import { useState } from 'react';
import { Button } from '../../components/Button';
import { slugify } from '../../lib/slug';
import { vietnameseStrings as strings } from '../../strings/vi';
import { CONTENT_TYPES, LIBRARY_STATUSES } from '../movies/moviesApi';
import { orders, presetTypes, removeValue, type Genre } from './viewer';

const t = strings.viewer;
const progress = { NOT_STARTED: t.notStarted, IN_PROGRESS: t.inProgress,
  COMPLETED_AVAILABLE: t.completed };
const statuses = { ...strings.library.statuses, NONE: t.none };
const labels: Record<string, string> = { ...progress, ...statuses, ...strings.contentTypes, true: t.unrated };
const prefixes: Record<string, string> = t.prefixes;

interface Props {
  params: URLSearchParams;
  search: boolean;
  genres: Genre[];
  onGenres: () => void;
  apply: (params: URLSearchParams) => void;
}

export function ViewerFilters({ params, search, genres, onGenres, apply }: Props) {
  const [draft, setDraft] = useState(() => new URLSearchParams(params));
  const [term, setTerm] = useState('');
  const [error, setError] = useState('');
  const [range, setRange] = useState(draft.has('yearFrom') || draft.has('yearTo'));
  const legacy = draft.get('genre');
  const resolved = legacy && genres.find(g => g.slug === slugify(legacy));
  const sort = draft.get('sort')!;
  const values = (key: string) => draft.getAll(key);
  function change(key: string, value: string, clear: string[] = []) {
    const next = new URLSearchParams(draft);
    clear.forEach(k => next.delete(k));
    if (value) next.set(key, value);
    else next.delete(key);
    setDraft(next);
    setError('');
  }
  function check(key: string, value: string, name: string) {
    const selected = values(key).includes(value) || (key === 'genreId' && !!resolved && resolved.id === value)
      || (key === 'types' && draft.get('type') === value);
    return <label key={value} className="flex min-h-9 items-center gap-2">
      <input type="checkbox" checked={selected} onChange={() => {
        const next = new URLSearchParams(draft);
        if (key === 'genreId' && legacy) {
          if (!resolved) return setError(t.legacyMissing);
          next.delete('genre');
          next.append(key, resolved.id);
        }
        if (key === 'types' && next.has('type')) {
          next.append(key, next.get('type')!);
          next.delete('type');
        }
        if (key === 'libraryStatus') {
          if (value === 'NONE') next.delete(key);
          else next.delete(key, 'NONE');
        }
        if (selected) removeValue(next, key, value);
        else next.append(key, value);
        setDraft(next);
        setError('');
      }} />{name}
    </label>;
  }
  function bound(key: string, label: string) {
    const year = key.startsWith('year');
    return <label>{label}<input type="number" min={year ? 1888 : 1} max={year ? 2100 : 10}
      disabled={!year && draft.get('unrated') === 'true'} step={year ? 1 : 0.1}
      value={draft.get(key) ?? ''} onChange={e => change(key, e.target.value, year ? [] : ['unrated'])} /></label>;
  }
  const reset = new URLSearchParams(params);
  const preset = presetTypes(params);
  const types = params.getAll('type');
  const fixed = preset.length === types.length && preset.every(type => types.includes(type));
  const chips = [...params].filter(([key]) => !(fixed && key === 'type') &&
    !['q','sort','size','page','list','listPage','anime','section','requiredGenreId'].includes(key));
  chips.forEach(([key]) => reset.delete(key));
  reset.delete('type');
  preset.forEach(type => reset.append('type', type));
  const choices = search ? { relevance: t.relevance, ...orders } : orders;
  return <>
    <form className="viewer-filters" aria-label={strings.catalog.filters} onSubmit={event => {
      event.preventDefault();
      for (const [lower, upper] of [['yearFrom','yearTo'],['ratingMin','ratingMax']]) {
        if (draft.has(upper) && Number(draft.get(lower)) > Number(draft.get(upper))) {
          return setError(t.inverted);
        }
      }
      if (values('genreId').length > 20) return setError(t.maxGenres);
      apply(draft);
    }}>
      <div className="catalog-basic">
        <details><summary>{t.type}</summary>
          {CONTENT_TYPES.map(type => check(search ? 'types' : 'type', type, strings.contentTypes[type]))}
        </details>
        <details onToggle={e => e.currentTarget.open && onGenres()}><summary>{t.genre}</summary>
          <label>{t.findGenre}<input type="search" value={term} onChange={e => setTerm(e.target.value)} /></label>
          <label>{t.mode}<select value={draft.get('genreMode') ?? 'AND'}
            disabled={!draft.has('genreId')} onChange={e => change('genreMode', e.target.value)}>
            <option value="AND">{t.allGenres}</option><option value="OR">{t.anyGenre}</option>
          </select></label>
          <div className="max-h-52 overflow-auto">
            {genres.filter(g => g.name.toLowerCase().includes(term.toLowerCase()))
              .map(g => check('genreId', g.id, g.name))}
          </div>
        </details>
        <details><summary>{t.year}</summary>
          <label>{t.chooseYear}<select value={range ? 'range' : 'single'} onChange={e => {
            setRange(e.target.value === 'range');
            change('year','',['yearFrom','yearTo']);
          }}><option value="single">{t.single}</option>
            <option value="range">{t.range}</option></select></label>
          {range ? <>{bound('yearFrom',t.yearFrom)}{bound('yearTo',t.yearTo)}</>
            : bound('year',t.single)}
        </details>
        <label><span className="sr-only">{t.sort}</span>
          <select value={sort} onChange={e => change('sort', e.target.value)}>
          {!Object.prototype.hasOwnProperty.call(choices, sort) &&
            <option disabled value={sort}>{t.legacy(sort)}</option>}
          {Object.entries(choices).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
      </div>
      <details className="catalog-advanced"><summary>{t.advanced}</summary>
        <div className="grid gap-4 md:grid-cols-3">
          <label>{t.progress}<select
            value={draft.get('progress') ?? ''} onChange={e => change('progress',e.target.value)}>
            <option value="">{t.all}</option>
            {Object.entries(progress).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <fieldset><legend>{t.status}</legend>
            {[...LIBRARY_STATUSES,'NONE'].map(id => check('libraryStatus', id, labels[id]))}
          </fieldset>
          <fieldset><legend>{t.rating}</legend>
            {bound('ratingMin',t.min)}{bound('ratingMax',t.max)}
            <label><input type="checkbox" checked={draft.get('unrated') === 'true'}
              onChange={e => change('unrated', e.target.checked ? 'true' : '', ['ratingMin','ratingMax'])} />
              {t.unrated}</label>
          </fieldset>
        </div>
      </details>
      {error && <p role="alert">{error}</p>}
      <div className="catalog-actions"><Button type="submit">{t.apply}</Button>
        <Button type="button" variant="secondary" onClick={() => apply(reset)}>{t.reset}</Button>
      </div>
    </form>
    <div className="flex flex-wrap gap-2 text-sm empty:hidden">
      {params.has('anime') && <strong>{t.requiredAnime}</strong>}
      {params.has('requiredGenreId') && !(params.has('anime') &&
        genres.some(g => g.id === params.get('requiredGenreId') && g.slug === 'anime')) &&
        <strong>{genres.find(g => g.id === params.get('requiredGenreId'))?.name ?? t.requiredGenre}</strong>}
      {chips.map(([key,value],i) => {
        const displayed = key.startsWith('rating') ? value.replace('.', ',') : value;
        const label = (prefixes[key] ?? '') + (genres.find(g => g.id === value)?.name
          ?? (Object.prototype.hasOwnProperty.call(labels,value) ? labels[value] : displayed));
        return <button className="rounded-full bg-selected-bg px-3 py-2" key={i}
          aria-label={t.remove(label)} onClick={() => {
            const next = new URLSearchParams(params);
            removeValue(next,key,value);
            apply(next);
          }}>{label} ×</button>;
      })}
    </div>
  </>;
}
