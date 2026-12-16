import { useEffect, useState, type RefObject } from 'react';

type SafariDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element;
  webkitExitFullscreen?: () => void;
};
type SafariRoot = HTMLDivElement & { webkitRequestFullscreen?: () => void };

export function useDisplay(root: RefObject<HTMLDivElement>, media: RefObject<HTMLVideoElement>) {
  const doc = document as SafariDocument;
  const [full, setFull] = useState(false);
  const [pip, setPip] = useState(false);
  useEffect(() => {
    const video = media.current!;
    const frame = root.current!;
    const sync = () => {
      setFull((doc.fullscreenElement ?? doc.webkitFullscreenElement) === root.current);
      setPip(doc.pictureInPictureElement === video);
    };
    doc.addEventListener('fullscreenchange', sync);
    doc.addEventListener('webkitfullscreenchange', sync);
    video.addEventListener('enterpictureinpicture', sync);
    video.addEventListener('leavepictureinpicture', sync);
    return () => {
      if ((doc.fullscreenElement ?? doc.webkitFullscreenElement) === frame) {
        const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
        void Promise.resolve(exit?.call(doc)).catch(() => {});
      }
      doc.removeEventListener('fullscreenchange', sync);
      doc.removeEventListener('webkitfullscreenchange', sync);
      video.removeEventListener('enterpictureinpicture', sync);
      video.removeEventListener('leavepictureinpicture', sync);
    };
  }, [root, media, doc]);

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
  async function picture() {
    try {
      if (pip) await doc.exitPictureInPicture();
      else await media.current?.requestPictureInPicture();
    } catch {
      // A browser can deny a gesture. Only the corresponding events change the displayed state.
    }
  }
  return { full, pip, fullscreen, picture, enabled: doc.fullscreenEnabled || doc.webkitFullscreenEnabled };
}
