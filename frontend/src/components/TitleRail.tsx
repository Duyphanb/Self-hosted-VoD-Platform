import { type ReactNode, type PropsWithChildren, useEffect, useId, useRef, useState } from 'react';
import { vietnameseStrings as strings } from '../strings/vi';
import { Button } from './Button';

export function TitleRail({ children, label, action }: PropsWithChildren<{ label: string; action?: ReactNode }>) {
  const heading = useId();
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);

  function measure() {
    const strip = list.current;
    if (!strip) return;
    setLeft(strip.scrollLeft >= 2);
    setRight(strip.scrollWidth - strip.clientWidth - strip.scrollLeft >= 2);
  }

  useEffect(() => {
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list.current!);
    if (list.current?.firstElementChild) observer.observe(list.current.firstElementChild);
    return () => observer.disconnect();
  }, [children]);

  function scroll(direction: number) {
    const strip = list.current!;
    strip.scrollBy({ left: direction * strip.clientWidth * 0.8 });
  }

  const control = 'aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:text-disabled-text';
  return <section aria-labelledby={heading} className="title-rail grid min-w-0 grid-cols-1 gap-3">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h2 id={heading} className="mr-auto min-w-0 grow basis-40 text-2xl font-semibold [overflow-wrap:anywhere]">
        {label}
      </h2>
      {action}
      {(left || right) && <div className="flex gap-1">
        <Button variant="ghost" className={control} aria-controls={id}
          aria-label={strings.discovery.left(label)}
          aria-disabled={!left} onClick={() => left && scroll(-1)}>←</Button>
        <Button variant="ghost" className={control} aria-controls={id}
          aria-label={strings.discovery.right(label)}
          aria-disabled={!right} onClick={() => right && scroll(1)}>→</Button>
      </div>}
    </div>
    <ul id={id} ref={list} onScroll={measure}
      className="grid grid-cols-2 gap-4 p-1 min-[321px]:grid-flow-col min-[321px]:grid-cols-none min-[321px]:snap-x
        min-[321px]:scroll-p-1 min-[321px]:overflow-x-auto"
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        // Only move between primary links. Nested menus handle their own keyboard events.
        const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>(':scope > li > a'));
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
