import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { controls as c } from '../../strings/playerControls';
import { fullscreenElement } from './autoNext';
import type { CaptionState } from './frameContext';

interface DocumentPip {
  requestWindow(options: { width: number; height: number }): Promise<Window>;
}

// The standard API reports availability, not whether the browser paints text tracks.
// D7 allows only a tested desktop path for SIDECAR. This check never grants access to media.
function nativeCaptions() {
  return /Gecko\/\d+ Firefox\/\d+/.test(navigator.userAgent);
}

function styleWindow(child: Window) {
  const doc = child.document;
  doc.documentElement.lang = 'vi';
  doc.title = c.pip;
  doc.body.className = 'vod-pip';
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet.disabled || (sheet.href && new URL(sheet.href).origin !== location.origin)) continue;
    const style = doc.createElement('style');
    style.media = sheet.media?.mediaText ?? '';
    style.textContent = Array.from(sheet.cssRules, rule => rule.cssText).join('\n');
    doc.head.append(style);
  }
  // A blocked sheet must not leave unstyled captions in an otherwise working window.
  if (!child.getComputedStyle(doc.body).getPropertyValue('--vod-pip-ready')) throw new Error();
}

export function usePictureInPicture(media: RefObject<HTMLVideoElement>, ready: boolean, lost: boolean) {
  const [captions, setCaptions] = useState<CaptionState>('HARD');
  const [host] = useState(() => {
    const node = document.createElement('div');
    node.className = 'contents';
    return node;
  });
  const home = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [child, setChild] = useState<Window>();
  const [notice, notify] = useState('');
  const [previous, remember] = useState(captions);
  if (previous !== captions || (notice && !ready)) {
    remember(captions);
    notify('');
  }
  const [standard, setStandard] = useState(false);
  const [supported, setSupported] = useState(false);
  const pending = useRef<symbol>();
  const returnFocus = useRef(false);
  const restore = useRef<(focus: boolean) => void>();
  const needsText = captions !== 'HARD';
  const allowStandard = !needsText || (nativeCaptions()
    && (captions === 'SIDECAR' || (standard && captions === 'pending')));

  const close = useCallback((focus = true) => {
    pending.current = undefined;
    restore.current?.(focus);
  }, []);

  useLayoutEffect(() => {
    const video = media.current!;
    home.current!.append(host);
    const sync = () => {
      setStandard(document.pictureInPictureElement === video);
      setSupported(!!document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function'
        && typeof document.exitPictureInPicture === 'function');
    };
    const leave = () => close(false);
    const fullscreenChanged = () => {
      if (!fullscreenElement()) notify(message => message === c.pipFull ? '' : message);
    };
    document.addEventListener('fullscreenchange', fullscreenChanged);
    document.addEventListener('webkitfullscreenchange', fullscreenChanged);
    const events = ['canplay', 'loadedmetadata', 'enterpictureinpicture', 'leavepictureinpicture'];
    events.forEach(name => video.addEventListener(name, sync));
    window.addEventListener('pagehide', leave);
    sync();
    return () => {
      document.removeEventListener('fullscreenchange', fullscreenChanged);
      document.removeEventListener('webkitfullscreenchange', fullscreenChanged);
      window.removeEventListener('pagehide', leave);
      events.forEach(name => video.removeEventListener(name, sync));
      leave();
      host.remove();
    };
  }, [host, media, close]);

  useLayoutEffect(() => {
    const video = media.current!;
    // A standard HARD window may still be open as a new episode acquires SIDECAR.
    if (!allowStandard && document.pictureInPictureElement === video) {
      void document.exitPictureInPicture().catch(() => notify(c.pipUnavailable));
    }
  }, [allowStandard, media]);

  useLayoutEffect(() => {
    pending.current = undefined;
    if (lost || captions === 'failed') close(false);
  }, [ready, lost, captions, close]);

  useLayoutEffect(() => {
    if (child || !returnFocus.current) return;
    returnFocus.current = false;
    // On a SIDECAR → HARD episode switch the native build drops the separate PiP button.
    const video = media.current;
    const target = button.current ?? (video?.controls ? video : video?.parentElement);
    target?.focus({ preventScroll: true });
  }, [child, media]);

  async function toggle() {
    if (child) {
      close();
      return;
    }
    const video = media.current;
    if (!ready || !video || pending.current) return;
    const token = Symbol();
    pending.current = token;
    notify('');
    const api = (window as Window & { documentPictureInPicture?: DocumentPip }).documentPictureInPicture;
    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture();
      } else if (captions === 'SIDECAR' && fullscreenElement() && (api?.requestWindow || (allowStandard && supported))) {
        notify(c.pipFull);
      } else if (captions === 'SIDECAR' && api?.requestWindow) {
        const pip = await api.requestWindow({ width: 720, height: 490 });
        if (pending.current !== token || !home.current || pip.closed || fullscreenElement()) {
          pip.close();
          if (pending.current === token) notify(fullscreenElement() ? c.pipFull : c.pipFailed);
          return;
        }
        const leave = () => finish(true);
        const finish = (focus: boolean) => {
          if (restore.current !== finish) return;
          restore.current = undefined;
          pip.removeEventListener('pagehide', leave);
          home.current?.append(host);
          returnFocus.current = focus;
          setChild(undefined);
          video.dispatchEvent(new Event('vod-pip-change'));
          if (!pip.closed) pip.close();
        };
        restore.current = finish;
        pip.addEventListener('pagehide', leave);
        try {
          styleWindow(pip);
          pip.document.body.append(host);
          setChild(pip);
          video.dispatchEvent(new Event('vod-pip-change'));
          button.current?.focus({ preventScroll: true });
        } catch (error) {
          finish(false);
          button.current?.focus({ preventScroll: true });
          throw error;
        }
      } else if (allowStandard && supported) {
        await video.requestPictureInPicture();
        if (pending.current !== token && document.pictureInPictureElement === video) {
          await document.exitPictureInPicture();
        }
      } else {
        notify(captions === 'pending' ? c.pipPending : captions === 'failed' ? c.pipTextError : c.pipUnavailable);
      }
    } catch (error) {
      if (pending.current !== token) return;
      const denied = error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name);
      notify(denied ? c.pipBlocked : needsText ? c.pipFailed : c.pipDenied);
    } finally {
      if (pending.current === token) pending.current = undefined;
    }
  }

  return {
    home, host, button, child, notice, toggle, setCaptions, needsText,
    disableStandard: !!child || !allowStandard,
    offer: needsText || supported || !!child,
    label: child || standard ? c.exitPip : c.pip
  };
}
