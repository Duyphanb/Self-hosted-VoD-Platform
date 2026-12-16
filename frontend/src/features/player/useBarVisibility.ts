import { useEffect, type RefObject } from 'react';

export function useBarVisibility(root: RefObject<HTMLDivElement>, playing: boolean) {
  useEffect(() => {
    const frame = root.current!;
    const bar = frame.querySelector<HTMLElement>('.vod-bar')!;
    let timer: number;
    let over = bar.matches(':hover');
    const hide = () => {
      if (playing && !over && !bar.contains(document.activeElement) && !bar.querySelector('.vod-panel')) {
        frame.classList.add('vod-idle');
      }
    };
    const wake = () => {
      frame.classList.remove('vod-idle');
      clearTimeout(timer);
      if (playing) timer = window.setTimeout(hide, 3000);
    };
    const enter = () => {
      over = true;
      wake();
    };
    const leave = () => {
      over = false;
      wake();
    };
    const touch = () => frame.classList.contains('vod-idle') ? wake() : hide();
    const events = ['pointermove', 'focusin', 'focusout', 'vod-key'];
    events.forEach(name => frame.addEventListener(name, wake));
    frame.addEventListener('vod-touch', touch);
    bar.addEventListener('pointerenter', enter);
    bar.addEventListener('pointerleave', leave);
    wake();
    return () => {
      clearTimeout(timer);
      frame.classList.remove('vod-idle');
      events.forEach(name => frame.removeEventListener(name, wake));
      frame.removeEventListener('vod-touch', touch);
      bar.removeEventListener('pointerenter', enter);
      bar.removeEventListener('pointerleave', leave);
    };
  }, [root, playing]);
}
