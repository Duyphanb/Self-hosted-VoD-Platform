import { useId, useLayoutEffect, useRef } from 'react';
import { order as t } from '../strings/order';
import { vietnameseStrings as strings } from '../strings/vi';
import { Button } from './Button';

type Direction = -1 | 1;

interface OrderControlsProps {
  index: number;
  count: number;
  label: string;
  disabled?: boolean;
  save: 'immediate' | 'manual';
  onMove: (direction: Direction) => void;
  retainDirection?: boolean;
}

/** Key the parent row by identity so focus travels with it, including after a server round trip. */
export function OrderControls({
  index, count, label, disabled = false, save, onMove, retainDirection = false
}: OrderControlsProps) {
  const id = useId();
  const up = useRef<HTMLButtonElement>(null);
  const down = useRef<HTMLButtonElement>(null);
  const requested = useRef<Direction | null>(null);

  useLayoutEffect(() => {
    const direction = requested.current;
    if (!direction || disabled) return;
    requested.current = null;
    const trigger = direction === -1 ? up.current : down.current;
    // An async write may finish after the user has tabbed to another control.
    if (document.activeElement !== document.body && document.activeElement !== trigger) return;
    const opposite = direction === -1 ? down.current : up.current;
    const target = trigger?.disabled ? opposite : trigger;
    target?.focus();
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [index, disabled]);

  const button = (direction: Direction) => {
    const verb = direction === -1 ? strings.admin.up : strings.admin.down;
    const destination = index + direction + 1;
    const blocked = destination < 1 || destination > count;
    const hint = blocked ? direction === -1 ? t.first : t.last : t.target(destination, count);
    const description = `${id}-hint-${direction}`;
    return <Button ref={direction === -1 ? up : down} size="compact" variant="secondary"
      disabled={disabled || (blocked && !retainDirection)} aria-disabled={blocked || disabled}
      className="min-h-9 gap-1 aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:bg-raised aria-disabled:text-disabled-text"
      aria-label={t.action(verb, label, index + 1)} aria-describedby={description}
      onClick={() => {
        if (blocked || disabled) return;
        requested.current = direction;
        onMove(direction);
      }}>
      <span aria-hidden="true">{direction === -1 ? '↑' : '↓'}</span>
      {verb}
      {!blocked && <span className="font-normal tabular-nums" aria-hidden="true">#{destination}</span>}
      <span id={description} className="sr-only">{hint} {t[save]}</span>
    </Button>;
  };

  return <div className="grid min-w-0 max-w-full gap-1">
    <div className="flex flex-wrap items-center justify-between gap-x-2 text-metadata text-text-muted">
      <span className="font-semibold tabular-nums text-text">{t.position(index + 1, count)}</span>
      <span>{t[save]}</span>
    </div>
    <div className="flex flex-wrap gap-1.5 [&>button]:grow">
      {button(-1)}
      {button(1)}
    </div>
  </div>;
}
