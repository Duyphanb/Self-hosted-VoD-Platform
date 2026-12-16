import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { controls as c } from '../../strings/playerControls';
import { formatPlaybackPosition as clock } from '../progress/playbackTime';

function words(time: number) {
  const h = Math.floor(time / 3600);
  const m = Math.floor(time / 60) % 60;
  const s = Math.floor(time % 60);
  return [h && `${h} ${c.hours}`, m && `${m} ${c.minutes}`, (s || !m && !h) && `${s} ${c.seconds}`]
    .filter(Boolean).join(' ');
}

function buffered(video: HTMLVideoElement) {
  const ranges = video.buffered;
  return Array.from({ length: ranges.length }, (_, i) => ({
    left: ranges.start(i) / video.duration * 100 + '%',
    width: (ranges.end(i) - ranges.start(i)) / video.duration * 100 + '%'
  }));
}

export function Timeline({ media, duration, seek }: {
  media: RefObject<HTMLVideoElement>;
  duration: number;
  seek: (seconds: number) => void;
}) {
  const [position, setPosition] = useState(0);
  const [spoken, setSpoken] = useState(0);
  const [ranges, setRanges] = useState<ReturnType<typeof buffered>>([]);
  const [preview, previewAt] = useState<number>();
  const [focused, focus] = useState(false);
  const drag = useRef<number>();
  const disabled = !duration;

  useEffect(() => {
    const video = media.current!;
    let last = -Infinity;
    const update = (event?: Event) => {
      const time = duration ? Math.min(video.currentTime, duration) : 0;
      setPosition(time);
      if (event?.type !== 'timeupdate' || video.paused || performance.now() - last >= 5000) {
        setSpoken(time);
        last = performance.now();
      }
    };
    const progress = () => setRanges(duration ? buffered(video) : []);
    update();
    progress();
    const events = ['timeupdate', 'seeking', 'pause', 'ended'];
    events.forEach(name => video.addEventListener(name, update));
    video.addEventListener('progress', progress);
    return () => {
      events.forEach(name => video.removeEventListener(name, update));
      video.removeEventListener('progress', progress);
    };
  }, [media, duration]);

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * duration;
  };
  const tip = preview ?? position;
  return (
    <>
      <div className="vod-seek" role="slider" tabIndex={0} aria-label={c.seek}
        aria-disabled={disabled} aria-valuemin={0} aria-valuemax={duration}
        aria-valuenow={spoken} aria-valuetext={`${words(spoken)} ${c.of} ${words(duration)}`}
        onFocus={() => focus(true)} onBlur={() => focus(false)}
        onPointerDown={event => {
          if (disabled || event.button !== 0) return;
          drag.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          previewAt(point(event));
        }}
        onPointerMove={event => !disabled && previewAt(point(event))}
        onPointerLeave={() => drag.current === undefined && previewAt(undefined)}
        onPointerCancel={() => {
          drag.current = undefined;
          previewAt(undefined);
        }}
        onPointerUp={event => {
          if (drag.current !== event.pointerId) return;
          drag.current = undefined;
          previewAt(undefined);
          if (!disabled) seek(point(event));
        }}
        onKeyDown={event => {
          if (disabled || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey
            || event.nativeEvent.isComposing) return;
          const now = media.current!.currentTime;
          const values: Record<string, number> = {
            ArrowLeft: now - 10, ArrowRight: now + 10, PageDown: now - 60, PageUp: now + 60, Home: 0, End: duration
          };
          if (!Object.prototype.hasOwnProperty.call(values, event.key)) return;
          event.preventDefault();
          seek(values[event.key]);
          setSpoken(media.current!.currentTime);
        }}>
        <span className="vod-track">
          {ranges.map((style, index) => <i key={index} style={style} />)}
          <b style={{ width: (position / (duration || 1)) * 100 + '%' }} />
        </span>
        {!!duration && (focused || preview !== undefined) && (
          <span role="tooltip" style={{ left: `clamp(3rem, ${tip / duration * 100}%, 100% - 3rem)` }}>
            {clock(tip)}
          </span>
        )}
      </div>
      <span className="vod-clock">{clock(position)} / {duration ? clock(duration) : '--:--'}</span>
    </>
  );
}
