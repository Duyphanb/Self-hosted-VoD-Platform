import { useState } from 'react';
import { Button } from '../../../components/Button';
import { vietnameseStrings } from '../../../strings/vi';
import { vietsubReview as copy } from '../../../strings/vietsubReview';
import type { Approval, Change } from './adminApi';

const t = vietnameseStrings.vietsubAdmin;

export interface Attestations {
  sync: string;
  reason: string;
  ai: boolean;
  covered: boolean;
}

interface Props {
  hard: boolean;
  cut: string;
  delta: number;
  ready: boolean;
  excessive: boolean;
  needsReason: boolean;
  attestations: Attestations;
  update: (next: Attestations) => void;
  evidence: () => Pick<Approval, 'samples' | 'flagDispositions'>;
  save: (change: Change) => void;
}

export function ReviewDecision({
  hard, cut, delta, ready, needsReason, excessive, attestations, update, evidence, save
}: Props) {
  const [rights, setRights] = useState('');
  const [scope, setScope] = useState('');
  const [sources, setSources] = useState<string[]>([]);
  const { sync, reason, ai, covered } = attestations;
  const aiRequired = sources.includes('AI') || sources.includes('ASR');
  const correcting = delta !== 0;
  const remaining = [
    !ready && copy.needSamples,
    sync !== 'ok' && copy.needSync,
    needsReason && !reason.trim() && copy.needReason,
    correcting && excessive && t.excessive,
    ...(!correcting ? [
      !rights.trim() && copy.needRights,
      !scope.trim() && copy.needScope,
      !sources.length && copy.needSource,
      aiRequired && !ai && copy.needAi,
      !covered && copy.needCoverage
    ] : [])
  ].filter(Boolean);
  const submit = () => {
    if (remaining.length) return;
    if (correcting) {
      save({ kind: 'offset', delta });
      return;
    }
    const { samples, flagDispositions } = evidence();
    save({ kind: 'decision', value: {
      decision: 'APPROVE', mode: hard ? 'HARD' : 'SIDECAR', rightsReference: rights.trim(),
      cutIdentity: cut.trim(), qaScope: scope.trim().replace(/[\r\n\t]+/g, ' '),
      sourceMethods: sources, aiAttested: aiRequired && ai, hardsubConfirmed: hard && covered, samples,
      flagDispositions: [...flagDispositions, ...(needsReason ? [t.exception(reason.trim())] : [])]
    } });
  };

  return <div className="grid min-w-0 grid-cols-1 gap-3">
    <h4 className="font-semibold">{correcting ? copy.offset : hard ? t.hard : copy.sidecar}</h4>
    <p>{t.cut(cut)}</p>
    <label>{t.sync}
      <select value={sync} onChange={event => update({ ...attestations, sync: event.target.value })}>
        <option value="">{copy.assessment}</option>
        <option value="ok">{copy.ok}</option>
        <option value="drift">{t.drift}</option>
        <option value="cut">{t.mismatch}</option>
      </select>
    </label>
    {sync && sync !== 'ok' && <p role="alert">{t.recheck}</p>}
    {needsReason && <label>{copy.reason}
      <input value={reason} onChange={event => update({ ...attestations, reason: event.target.value })} />
    </label>}
    {correcting ? <p>{copy.applyHint}</p> : <>
      <label>{copy.rights}
        <input value={rights} onChange={event => setRights(event.target.value)} />
      </label>
      <p className="text-sm text-text-muted">{copy.rightsHint}</p>
      <label>{copy.scope}
        <textarea value={scope} onChange={event => setScope(event.target.value)} />
      </label>
      <p className="text-sm text-text-muted">{copy.scopeHint}</p>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
        <legend className="mb-1 font-semibold">{t.source}</legend>
        {Object.entries(t.methods).map(([key, name]) => <label key={key}>
          <input type="checkbox" checked={sources.includes(key)} onChange={event => {
            setSources(event.target.checked ? [...sources, key] : sources.filter(source => source !== key));
            update({ ...attestations, ai: false, covered: false });
          }} />{name}
        </label>)}
      </fieldset>
      <p className="text-sm text-text-muted">{copy.sourceHint}</p>
      {aiRequired && <>
        <p>{copy.aiHint}</p>
        <label><input type="checkbox" checked={ai}
          onChange={event => update({ ...attestations, ai: event.target.checked })} />{copy.aiChecked}</label>
      </>}
      <label><input type="checkbox" checked={covered}
        onChange={event => update({ ...attestations, covered: event.target.checked })} />
        {hard ? t.hardChecked : t.sidecarChecked}
      </label>
      <p>{copy.reviewOnly}</p>
    </>}
    <div className="review-remaining" aria-live="polite">
      {remaining.length ? <>
        <p className="font-semibold">{copy.missing}</p>
        <ul className="list-disc pl-5">{remaining.map(item => <li key={String(item)}>{item}</li>)}</ul>
      </> : copy.ready}
    </div>
    <Button disabled={!!remaining.length} onClick={submit}>{correcting ? copy.apply(delta) : t.approve}</Button>
  </div>;
}
