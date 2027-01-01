import { OrderDiff, OrderList } from './OrderDiff';
import { useDraftSync } from './DraftSync';
import { useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { OrderControls } from '../../components/OrderControls';
import { ErrorState } from '../../components/StateViews';
import { revisionText as t } from '../../strings/revision';
import { vietnameseStrings as strings } from '../../strings/vi';
import { workspace } from '../../strings/adminWorkspace';
import { movedOrder } from '../movies/catalogAdminApi';
import { useSessionDraft } from './drafts';
import { DraftGuard } from './DraftGuard';
import { conflict, uncertain } from './revisions';
import { Discard, RevisionReview, type Review } from './RevisionReview';

type Row = { id: string; label: string };
export type Order = { items: Row[]; orderVersion: string };
type Intent = { base: Order; ids: string[]; review?: Review; old?: string[] };

// Budget the complete UTF-8 request, including the widest possible draft version and the
// pre-write review marker. Display names are optional context. Never shorten either sequence of IDs.
function draftForStorage(intent: Intent): Intent {
  const body = JSON.stringify({ expectedVersion: '9223372036854775807', payload: { ...intent, review: 'conflict' } });
  if (new TextEncoder().encode(body).length <= 1024 * 1024) return intent;
  const items = intent.base.items.map(({ id, label }) => ({ id, label: t.shortPosition(label) }));
  return { ...intent, base: { ...intent.base, items } };
}

function matchesSnapshot({ base, ids }: Intent, current: Order) {
  const intended = new Set(ids);
  return base.orderVersion === current.orderVersion && base.items.length === current.items.length
    && ids.length === current.items.length && intended.size === ids.length
    && current.items.every(({ id }, index) => id === base.items[index].id && intended.has(id));
}

export function useOrder(key: string, read: (signal?: AbortSignal) => Promise<Order>,
  write: (ids: string[], expectedVersion: string) => Promise<unknown>) {
  const slot = key.endsWith('/episodes') ? 'order/episodes/' + key.split('/')[3]
    : 'order/titles/' + key.split('/')[3];
  const { draft, setDraft, keep, discard } = useSessionDraft<Intent | null>(slot, () => null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const sending = useRef(false);
  const clear = () => {
    discard();
    setDraft(null);
    setFailure(undefined);
  };
  const stored = useMemo(() => draft && draftForStorage(draft), [draft]);
  const sync = useDraftSync({
    slot, value: stored, dirty: !!draft, reset: clear,
    checkRestore: async (intent, signal) => {
      if (!intent || intent.review) return intent;
      const current = await read(signal);
      return matchesSnapshot(intent, current)
        ? { ...intent, base: current } : { ...intent, review: 'conflict' as const };
    },
    restore: intent => setDraft(intent)
  });
  async function abandon() {
    if (await sync.remove()) clear();
  }
  async function submit(intent: Intent) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailure(undefined);
    let sent = false;
    try {
      const latest = await read();
      if (!matchesSnapshot(intent, latest)) {
        setDraft({ ...intent, review: 'conflict' });
        return;
      }
      if (!await sync.prepare(draftForStorage(intent))) {
        setDraft(intent);
        return;
      }
      sent = true;
      await write(intent.ids, intent.base.orderVersion);
      if (await sync.remove(true)) clear();
    } catch (error) {
      if (conflict(error) || !sent || uncertain(error)) {
        setDraft({ ...intent, review: sent && uncertain(error) ? 'unknown' : 'conflict' });
      } else {
        setDraft(intent);
        setFailure(error);
      }
    } finally {
      sync.resume();
      setBusy(false);
      sending.current = false;
    }
  }
  function move(base: Order, id: string, offset: number) {
    const ids = movedOrder(base.items.map(row => row.id), id, offset);
    if (ids && !draft) void submit({ base, ids });
  }
  const rows = new Map(draft?.base.items.map(row => [row.id, row.label]));
  const panel = sync.hidden ? sync.panel : busy || draft ? <div className="grid min-w-0 grid-cols-1 gap-3 [overflow-wrap:anywhere]">
    {sync.panel}
    <DraftGuard dirty={!!draft} pending={busy} keep={keep} discard={() => sync.remove()} />
    {draft?.review && <RevisionReview mode={draft.review} read={read}>
      {(latest, confirmed) => <>
        {draft.review === 'conflict' && <p>{workspace.positionChanged}</p>}
        <OrderDiff base={draft.base} mine={draft.ids} latest={latest} />
        <p>{t.manualOrder}</p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!confirmed} onClick={() => setDraft({
            base: latest, ids: latest.items.map(row => row.id), old: draft.ids
          })}>{t.resetOrder}</Button>
          <Discard onDiscard={abandon} />
        </div>
      </>}
    </RevisionReview>}
    {draft && !draft.review && <>
      {draft.old && <div>{t.oldOrder}<OrderList ids={draft.old} items={draft.base.items} /></div>}
      <ol>{draft.ids.map((id, index) => <li key={id} className="flex flex-wrap items-center gap-3 py-2">
        <span>{rows.get(id)} · {id}</span>
        <OrderControls save="manual" label={rows.get(id) ?? id} disabled={busy} count={draft.ids.length}
          index={index} onMove={offset => setDraft({
            ...draft, ids: movedOrder(draft.ids, id, offset) ?? draft.ids
          })} />
      </li>)}</ol>
      {failure != null && <ErrorState title={strings.admin.saveError} error={failure} />}
      <div className="flex flex-wrap gap-2">
        <Button loading={busy}
          disabled={busy || draft.ids.every((id, i) => draft.base.items[i]?.id === id)}
          onClick={() => void submit(draft)}>{strings.admin.save}</Button>
        {!busy && <Discard onDiscard={abandon} />}
      </div>
    </>}
  </div> : null;
  return { move, panel, locked: sync.locked || !!draft || busy };
}
