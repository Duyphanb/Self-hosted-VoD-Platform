import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

// Keep the panel next to its trigger in Tab order, outside the scrolling rail's layout.
export function useMenuPosition(upperAnchor?: RefObject<HTMLElement>) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const button = trigger.current;
    const menu = panel.current;
    if (!open || !button || !menu) return;

    const rail = button.closest('.title-rail > ul');
    const place = () => {
      const rect = button.getBoundingClientRect();
      const root = document.documentElement;
      const gap = 6;
      const top = (parseFloat(getComputedStyle(root).getPropertyValue('--shell-header-height')) || 0) + gap;
      const bottom = root.clientHeight - gap;
      const strip = rail?.getBoundingClientRect();
      const clipped = rect.bottom <= top - gap || rect.top >= root.clientHeight
        || rect.right <= (strip?.left ?? 0) || rect.left >= (strip?.right ?? root.clientWidth);
      // Leave a nested modal mounted until it returns focus to this menu.
      if (rect.height && clipped && !button.closest('[inert]')) {
        if (menu.contains(document.activeElement)) button.focus({ preventScroll: true });
        setOpen(false);
        return;
      }
      // Home has a second control above its trigger. Keep both clear and leave no hover gap.
      const edge = upperAnchor?.current?.getBoundingClientRect().top ?? rect.top - gap;
      const above = edge - top;
      const below = bottom - rect.bottom - gap;
      const height = menu.scrollHeight + 2;
      const flip = below < height && above > below;
      const room = Math.max(0, Math.min(bottom - top, flip ? above : below));
      const y = flip ? edge - Math.min(room, height) : rect.bottom + gap;
      menu.style.maxHeight = room + 'px';
      menu.style.top = Math.max(top, Math.min(y, bottom - Math.min(room, height))) + 'px';
      menu.style.left = Math.max(gap, Math.min(rect.left, root.clientWidth - menu.offsetWidth - gap)) + 'px';
    };

    place();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : undefined;
    observer?.observe(button);
    observer?.observe(menu);
    menu.addEventListener('focusin', place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer?.disconnect();
      menu.removeEventListener('focusin', place);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, upperAnchor]);
  return { trigger, menu: panel, open, setOpen };
}
