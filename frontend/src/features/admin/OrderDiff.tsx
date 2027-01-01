import { revisionText as t } from '../../strings/revision';
import type { Order } from './OrderReview';

type Row = Order['items'][number];

export function OrderList({ ids, items }: { ids: string[]; items: Row[] }) {
  return list(ids, items);
}

function list(ids: string[], items: Row[]) {
  const labels = new Map(items.map(row => [row.id, row.label]));
  if (!ids.length) return <p className="text-text-muted">{t.empty}</p>;
  return <ol className="list-inside list-decimal">
    {ids.map(id => <li key={id}>{labels.get(id) && labels.get(id) + ' · '}{id}</li>)}
  </ol>;
}

export function OrderDiff({ base, mine, latest }: { base: Order; mine: string[]; latest: Order }) {
  const before = new Map(base.items.map(({ id }, index) => [id, index]));
  const after = new Map(latest.items.map(({ id }, index) => [id, index]));
  const labels = [...base.items, ...latest.items];
  const added = [...after.keys()].filter(id => !before.has(id));
  const removed = [...before.keys()].filter(id => !after.has(id));
  const moved = latest.items.some(({ id }, index) => before.has(id) && before.get(id) !== index);
  return <>
    <h3 className="font-semibold">{t.order}</h3>
    <div className="grid gap-3 md:grid-cols-3">
      <div>{t.base} · {base.orderVersion}{list([...before.keys()], base.items)}</div>
      <div>{t.mine}{list(mine, labels)}</div>
      <div>{t.latest} · {latest.orderVersion}{list([...after.keys()], latest.items)}</div>
    </div>
    {added.length > 0 && <div>{t.added}{list(added, labels)}</div>}
    {removed.length > 0 && <div>{t.removed}{list(removed, labels)}</div>}
    {moved && <div>{t.moved}
      <ul>{latest.items.map(({ id, label }, index) => {
        const old = before.get(id);
        if (old === undefined || old === index) return null;
        return <li key={id}>{label && label + ' · '}{id} · {old + 1} → {index + 1}</li>;
      })}</ul>
    </div>}
  </>;
}
