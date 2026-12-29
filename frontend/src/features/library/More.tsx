import { useEffect, useRef, type ReactNode } from 'react';
import { useMenuPosition } from './useMenuPosition';
import { Button } from '../../components/Button';
import { vietnameseStrings as strings } from '../../strings/vi';

export function More({ children, label, card }: {
  children: ReactNode; label: string; card?: 'list' | 'movie' | 'detail'
}) {
  const container = useRef<HTMLDivElement>(null);
  const { trigger, menu, open, setOpen } = useMenuPosition();
  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      const root = container.current;
      if (root && event.target instanceof Node && !root.contains(event.target)
        && !root.closest('[inert]')) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open, setOpen]);
  const placement = card === 'detail' ? '' : card === 'movie' ? 'w-full'
    : card === 'list' ? 'w-full sm:w-auto' : 'justify-self-end';
  return <div ref={container} className={'library-more relative min-w-0 ' + placement} onKeyDown={event => {
    if (event.key === 'Escape' && open) {
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <Button ref={trigger} variant={card ? 'secondary' : 'ghost'} size="compact"
      className={card === 'detail' ? 'min-h-10 min-w-10' : card ? 'min-h-9' : ''}
      aria-label={strings.library.more + ' · ' + label} aria-expanded={open}
      onClick={() => setOpen(!open)}>•••</Button>
    {open && <div ref={menu} className="library-actions">
      {children}
    </div>}
  </div>;
}
