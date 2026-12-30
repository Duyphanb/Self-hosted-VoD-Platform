import { FrameContext } from './frameContext';
import { useContext, useLayoutEffect, useRef, useState, type RefObject, type ReactNode } from 'react';
import { findActiveCue, mediaTimeMs, nativeCueText } from './compositeCues';
import type { CueToken, SubtitleCue } from './subtitleCues';
import './subtitles.css';

function styledText(tokens: CueToken[]): ReactNode {
  return tokens.map((token, index) => {
    if (typeof token === 'string') return token;
    const Tag = token.style;
    return <Tag key={index}>{styledText(token.children)}</Tag>;
  });
}

interface Props {
  media: RefObject<HTMLVideoElement>;
  cues: SubtitleCue[];
}

export function SubtitleDisplay({ media, cues }: Props) {
  const inPip = useContext(FrameContext)?.inDocumentPip;
  const [active, setActive] = useState<SubtitleCue>();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const video = media.current;
    if (!video || !cues.length) return;
    const element = document.createElement('track');
    element.kind = 'subtitles';
    element.srclang = 'vi';
    element.label = 'Tiếng Việt';
    video.append(element);
    const track = element.track;
    const sync = () => {
      const doc = video.ownerDocument;
      const native = doc.fullscreenElement === video || doc.pictureInPictureElement === video;
      if (track) track.mode = native && !video.ended ? 'showing' : 'hidden';
      setActive(native || video.ended ? undefined : findActiveCue(cues, mediaTimeMs(video.currentTime)));
    };
    // Chromium can clear programmatic cues when an empty track finishes its initial load.
    const install = () => {
      if (!track || typeof VTTCue === 'undefined' || track.cues?.length) return;
      for (const cue of cues) {
        const text = cue.lines.map(nativeCueText).join('\n');
        track.addCue(new VTTCue(cue.startMs / 1000, cue.endMs / 1000, text));
      }
      sync();
    };
    element.addEventListener('error', install);
    video.addEventListener('loadedmetadata', install);
    track?.addEventListener('cuechange', sync);
    if (track) track.mode = 'hidden';
    install();
    const events = ['seeking', 'seeked', 'play', 'playing', 'pause', 'ratechange', 'ended', 'timeupdate',
      'loadedmetadata', 'enterpictureinpicture', 'leavepictureinpicture'];
    events.forEach(event => video.addEventListener(event, sync));
    document.addEventListener('fullscreenchange', sync);
    video.addEventListener('vod-pip-change', sync);
    sync();
    return () => {
      events.forEach(event => video.removeEventListener(event, sync));
      document.removeEventListener('fullscreenchange', sync);
      video.removeEventListener('vod-pip-change', sync);
      element.removeEventListener('error', install);
      video.removeEventListener('loadedmetadata', install);
      track?.removeEventListener('cuechange', sync);
      if (track) track.mode = 'disabled';
      element.remove();
    };
  }, [media, cues]);

  useLayoutEffect(() => {
    const video = media.current;
    const overlay = box.current;
    const root = video?.parentElement;
    if (!video || !overlay || !root) return;
    const bar = root.querySelector<HTMLElement>('.vod-bar');
    const status = root.querySelector<HTMLElement>('[data-player-status]');
    const measure = () => {
      const panel = bar?.querySelector<HTMLElement>('.vod-panel');
      const picture = video.getBoundingClientRect();
      // Measure the potential overlay even while the caption band pushes controls below the picture.
      const floating = root.matches(':fullscreen') || root.clientWidth >= 600;
      const occupied = bar && floating ? bar.offsetHeight + (panel?.offsetHeight ?? 0) : 0;
      const gap = inPip && video.videoWidth
        ? Math.max(0, (picture.height - picture.width * video.videoHeight / video.videoWidth) / 2) : 0;
      const inset = Math.max(inPip ? gap : occupied, video.controls ? 72 : 0) + 12;
      const top = inPip && panel ? 12 : picture.height - inset - overlay.offsetHeight;
      // A cue can begin at zero before the manifest arrives. Keep it clear of the loading status.
      const reserved = status?.classList.contains('vod-loading') ? status.offsetHeight : 0;
      const below = top < reserved + 12
        || (inPip && panel && top + overlay.offsetHeight + panel.offsetHeight > picture.height);
      overlay.classList.toggle('vod-below', !!below);
      overlay.style.top = below ? '' : `${top}px`;
    };
    const view = video.ownerDocument.defaultView ?? window;
    const observer = new view.ResizeObserver(measure);
    observer.observe(video);
    observer.observe(overlay);
    if (bar) observer.observe(bar);
    if (status) observer.observe(status);
    const changes = new MutationObserver(measure);
    if (bar) changes.observe(bar, { childList: true, subtree: true });
    video.addEventListener('resize', measure);
    measure();
    return () => {
      video.removeEventListener('resize', measure);
      observer.disconnect();
      changes.disconnect();
    };
  }, [media, active, inPip]);

  if (!active || !cues.length) return null;
  return <div className="vod-subtitles" lang="vi" ref={box}>
    {active.lines.map((line, index) => <div key={index}>{styledText(line)}</div>)}
  </div>;
}
