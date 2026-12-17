import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/Button';
import { vietnameseStrings as strings } from '../../strings/vi';

export function More({ children, label, card }: {
  children: ReactNode; label: string; card?: 'list' | 'movie' | 'detail'
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      const root = container.current;
      if (root && event.target instanceof Node && !root.contains(event.target)
        && !root.querySelector('[role=dialog]')) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);
  const placement = card === 'detail' ? 'detail-more'
    : card === 'movie' ? 'w-full' : card === 'list' ? 'w-full sm:w-auto' : 'justify-self-end';
  const menu = card === 'detail' ? 'detail-actions'
    : card === 'movie' ? '!left-0 !max-w-full max-sm:!static' : card ? 'max-sm:!static max-sm:!w-full' : '';
  return <div ref={container} className={'library-more relative min-w-0 ' + placement} onKeyDown={event => {
    if (event.key === 'Escape' && !container.current?.querySelector('[role=dialog]')) {
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <Button ref={trigger} variant={card ? 'secondary' : 'ghost'} size="compact"
      className={card === 'detail' ? 'min-h-10 min-w-10' : card ? 'min-h-9' : ''}
      aria-label={strings.library.more + ' · ' + label} aria-expanded={open}
      onClick={() => setOpen(!open)}>•••</Button>
    {open && <div className={'library-actions ' + menu}>
      {children}
    </div>}
  </div>;
}
