import { useEffect, useState, type RefObject } from 'react';

type SafariDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element;
  webkitExitFullscreen?: () => void;
};
type SafariRoot = HTMLDivElement & { webkitRequestFullscreen?: () => void };

export function useDisplay(root: RefObject<HTMLDivElement>) {
  const doc = document as SafariDocument;
  const [full, setFull] = useState(false);
  useEffect(() => {
    const frame = root.current!;
    const sync = () => {
      setFull((doc.fullscreenElement ?? doc.webkitFullscreenElement) === root.current);
    };
    doc.addEventListener('fullscreenchange', sync);
    doc.addEventListener('webkitfullscreenchange', sync);
    return () => {
      if ((doc.fullscreenElement ?? doc.webkitFullscreenElement) === frame) {
        const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
        void Promise.resolve(exit?.call(doc)).catch(() => {});
      }
      doc.removeEventListener('fullscreenchange', sync);
      doc.removeEventListener('webkitfullscreenchange', sync);
    };
  }, [root, doc]);

  async function fullscreen() {
    const frame = root.current as SafariRoot;
    try {
      // A second F can arrive after the DOM changes but before fullscreenchange renders.
      if ((doc.fullscreenElement ?? doc.webkitFullscreenElement) === frame) {
        await (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc);
        return 'exited';
      }
      await (frame.requestFullscreen ?? frame.webkitRequestFullscreen)?.call(frame);
      return 'entered';
    } catch {
      return false;
    }
  }
  return { full, fullscreen, enabled: doc.fullscreenEnabled || doc.webkitFullscreenEnabled };
}
