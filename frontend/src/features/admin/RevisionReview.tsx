import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { revisionText as t } from '../../strings/revision';
import { vietnameseStrings as strings } from '../../strings/vi';
import { Button } from '../../components/Button';
import { ErrorState, LoadingState } from '../../components/StateViews';

export type Review = 'conflict' | 'unknown';

export function RevisionReview<T>({ mode, read, children }: {
  mode: Review;
  read: () => Promise<T>;
  children: (latest: T, confirmed: boolean) => ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState(() => read);
  const [result, setResult] = useState<{ latest: T } | { error: unknown }>();
  const [confirmed, setConfirmed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    heading.current?.focus();
    void load().then(latest => {
      if (active) setResult({ latest });
    }, error => {
      if (active) setResult({ error });
    });
    return () => {
      active = false;
    };
  }, [load, attempt]);
  return <section className="admin-block grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
    <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold">
      {mode === 'unknown' ? t.unknown : t.changed}
    </h2>
    {mode === 'unknown' && <p role="alert">{t.unknownHelp}</p>}
    {!result ? <LoadingState label={strings.admin.loading} /> :
      'error' in result ? <ErrorState error={result.error} title={t.loadFailed} /> : <>
        {mode === 'unknown' && <label className="flex items-center gap-2">
          <input type="checkbox" className="size-6 shrink-0" checked={confirmed}
            onChange={event => setConfirmed(event.target.checked)} />
          {t.confirm}
        </label>}
        {children(result.latest, mode !== 'unknown' || confirmed)}
      </>}
    <div><Button disabled={!result} variant="secondary" onClick={() => {
      setConfirmed(false);
      setResult(undefined);
      setLoad(() => read);
      setAttempt(value => value + 1);
    }}>{t.reload}</Button></div>
  </section>;
}

type Field<T> = {
  label: string;
  keys: (keyof T)[];
  render?: (value: T) => string;
  identity?: (value: T) => unknown;
  blocked?: boolean;
};

export function Compare<T extends object>({ base, mine, latest, fields, confirmed, apply, discard }: {
  base: T; mine: T; latest: T; fields: Field<T>[]; confirmed: boolean;
  apply: (draft: T) => void; discard: () => void;
}) {
  const id = useId();
  const [choices, setChoices] = useState<Record<string, string>>({});
  const value = (field: Field<T>, input: T) => field.render?.(input)
    ?? field.keys.map(key => input[key] ?? '').join(' · ');
  // Display text may hide intent (e.g. an explicit MAIN vs the same effective default).
  const identity = (field: Field<T>, input: T) =>
    JSON.stringify(field.identity ? field.identity(input) : field.keys.map(key => input[key]));
  const changes = fields.filter(field => identity(field, base) !== identity(field, latest)
    || identity(field, mine) !== identity(field, latest));
  const choose = changes.filter(field => identity(field, mine) !== identity(field, latest));
  const rebase = () => {
    const draft = { ...latest };
    for (const field of choose) {
      if (choices[field.label] === t.mine && !field.blocked) {
        for (const key of field.keys) draft[key] = mine[key];
      }
    }
    apply(draft);
  };
  return <>
    <h3 className="text-lg font-semibold">{t.compare}</h3>
    <p>{t.choices}</p>
    {changes.map(field => <fieldset className="min-w-0" key={field.label}>
      <legend className="mb-1 font-semibold">{field.label}</legend>
      <div className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-3">
        {([ [t.base, base], [t.mine, mine], [t.latest, latest] ] as const).map(([label, input]) =>
          <label key={label} className="grid min-w-0 content-start gap-2 rounded-control border border-line p-3">
            <span className="flex items-center gap-2 font-medium">
              {label !== t.base && choose.includes(field) && <input type="radio" className="size-6"
                disabled={label === t.mine && field.blocked} name={id + field.label}
                checked={choices[field.label] === label} aria-label={field.label + ' · ' + label}
                onChange={() => setChoices({ ...choices, [field.label]: label })} />}
              {label}
            </span>
            <span className="whitespace-pre-wrap">{value(field, input) || t.empty}</span>
          </label>)}
      </div>
    </fieldset>)}
    <div className="flex flex-wrap gap-3">
      <Button disabled={!confirmed || choose.some(field => !choices[field.label])} onClick={rebase}>{t.apply}</Button>
      <Discard onDiscard={discard} />
    </div>
  </>;
}

export function Discard({ onDiscard }: { onDiscard: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return confirm ? <div className="flex flex-wrap items-center gap-2">
    <p>{t.discardHelp}</p>
    <Button variant="secondary" onClick={() => setConfirm(false)}>{strings.catalog.keepEditing}</Button>
    <Button variant="danger" onClick={onDiscard}>{t.confirmDiscard}</Button>
  </div> : <Button variant="secondary" onClick={() => setConfirm(true)}>{t.discard}</Button>;
}
