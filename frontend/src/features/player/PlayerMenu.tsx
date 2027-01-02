import { useLayoutEffect, useId, useRef, useState } from 'react';

interface Props {
  label: string;
  text: string;
  disabled?: boolean;
  options: string[];
  select?: (index: number) => void;
  hint?: string;
}

export function PlayerMenu({ label, text, disabled, options, select, hint }: Props) {
  const [open, show] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const last = useRef(false);
  const close = () => {
    show(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!open) return;

    const element = panel.current!;
    if (disabled) {
      // Moving focus fires the panel's blur handler before its items disappear.
      trigger.current?.focus({ preventScroll: true });
      return;
    }
    const selected = element.querySelector<HTMLButtonElement>(last.current ? 'button:last-of-type' : '[aria-checked=true]');
    (selected ?? element.querySelector('button') ?? element).focus();
    const document = element.ownerDocument;
    const outside = (event: PointerEvent) => {
      if (event.target && !element.contains(event.target as Node)
        && !trigger.current?.contains(event.target as Node)) show(false);
    };
    // Firefox can consume Escape to leave fullscreen without dispatching a keydown to the menu.
    const doc = document as Document & { webkitFullscreenElement?: Element };
    const fullscreen = () => doc.fullscreenElement ?? doc.webkitFullscreenElement;
    const frame = fullscreen();
    const exit = () => {
      if (frame?.contains(element) && fullscreen() !== frame) {
        show(false);
        if (element.contains(document.activeElement) || document.activeElement === document.body) {
          trigger.current?.focus({ preventScroll: true });
        }
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('fullscreenchange', exit);
    document.addEventListener('webkitfullscreenchange', exit);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('fullscreenchange', exit);
      document.removeEventListener('webkitfullscreenchange', exit);
    };
  }, [open, disabled]);

  return (
    <>
      <button type="button" ref={trigger} title={label} aria-label={label} aria-disabled={!!disabled}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => {
          last.current = false;
          if (!disabled) show(!open);
        }}
        onKeyDown={event => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.shiftKey
            || event.altKey || event.ctrlKey || event.metaKey) return;
          if (disabled || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          event.preventDefault();
          last.current = event.key === 'ArrowUp';
          show(true);
        }}>{text}</button>
      {open && (
        <div className="vod-panel" ref={panel} id={id} role="menu"
          aria-label={label} tabIndex={-1}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) show(false);
          }}
          onKeyDown={event => {
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey
              || event.metaKey || (event.shiftKey && event.key !== 'Tab')) return;
            if (event.key === 'Escape' || event.key === 'Tab') {
              if (event.key === 'Escape') event.preventDefault();
              close();
              return;
            }
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
            const i = buttons.indexOf(event.target as HTMLButtonElement);
            const n = buttons.length;
            const next: Record<string, number> = {
              ArrowUp: (i + n - 1) % n, ArrowDown: (i + 1) % n, Home: 0, End: n - 1
            };
            if (!Object.prototype.hasOwnProperty.call(next, event.key)) return;
            event.preventDefault();
            buttons[next[event.key]].focus();
          }}>
          {options.map((option, i) => (
            <button type="button" role="menuitemradio" aria-checked={option === text} key={option}
              tabIndex={-1} onClick={() => {
                if (!disabled) select?.(i);
                close();
              }}>{option}</button>
          ))}
          {hint && <p role="none">{hint}</p>}
        </div>
      )}
    </>
  );
}
