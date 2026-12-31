import { type PropsWithChildren, type ReactNode, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { vietnameseStrings as strings } from '../strings/vi';
import { Button } from './Button';

interface RailProps {
  label: string;
  action?: ReactNode;
  /** Place scroll buttons beside external tabs instead of rendering a second header. */
  controlsHost?: HTMLElement | null;
}

export function TitleRail({ children, label, action, controlsHost }: PropsWithChildren<RailProps>) {
  const heading = useId();
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);

  const measure = useCallback(() => {
    const strip = list.current;
    if (!strip) return;
    const canGoLeft = strip.scrollLeft >= 2;
    const canGoRight = strip.scrollWidth - strip.clientWidth - strip.scrollLeft >= 2;
    if (!canGoLeft && !canGoRight && controlsHost?.contains(document.activeElement)) {
      strip.closest<HTMLElement>('[role="tabpanel"]')?.focus();
    }
    setLeft(canGoLeft);
    setRight(canGoRight);
  }, [controlsHost]);

  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list.current!);
    if (list.current?.firstElementChild) observer.observe(list.current.firstElementChild);
    return () => observer.disconnect();
  }, [children, measure]);

  function scroll(direction: number) {
    const strip = list.current!;
    strip.scrollBy({ left: direction * strip.clientWidth * 0.8 });
  }

  const control = 'aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:text-disabled-text';
  const buttons = (left || right) && <div className="flex gap-1">
    <Button variant="ghost" className={control} aria-controls={id}
      aria-label={strings.discovery.left(label)}
      aria-disabled={!left} onClick={() => left && scroll(-1)}>←</Button>
    <Button variant="ghost" className={control} aria-controls={id}
      aria-label={strings.discovery.right(label)}
      aria-disabled={!right} onClick={() => right && scroll(1)}>→</Button>
  </div>;

  return <section aria-labelledby={heading} className="title-rail grid min-w-0 grid-cols-1 gap-3">
    {controlsHost === undefined ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h2 id={heading} className="mr-auto min-w-0 grow basis-40 text-2xl font-semibold [overflow-wrap:anywhere]">
        {label}
      </h2>
      {action}
      {buttons}
    </div> : <>
      <h2 id={heading} className="sr-only">{label}</h2>
      {controlsHost && createPortal(buttons, controlsHost)}
    </>}
    <ul id={id} ref={list} onScroll={measure}
      className="grid grid-cols-2 gap-4 p-1 min-[321px]:grid-flow-col min-[321px]:grid-cols-none min-[321px]:snap-x
        min-[321px]:scroll-p-1 min-[321px]:overflow-x-auto"
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        // Only move between primary links. Nested menus handle their own keyboard events.
        const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>(':scope > li > a'))
          .filter(link => getComputedStyle(link.parentElement!).display !== 'none');
        const index = links.indexOf(event.target as HTMLAnchorElement);
        const steps: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1,
          Home: 0, End: links.length - 1 };
        if (index >= 0 && links[steps[event.key]]) {
          event.preventDefault();
          links[steps[event.key]].focus();
        }
      }}>
      {children}
    </ul>
  </section>;
}
