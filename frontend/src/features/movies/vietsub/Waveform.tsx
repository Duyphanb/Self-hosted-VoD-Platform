import { useEffect, useRef, useState, type RefObject } from 'react';
import type { SubtitleCue } from '../../player/subtitleCues';

interface Peak {
  time: number;
  min: number;
  max: number;
}

export function Waveform({ media, cues }: { media: RefObject<HTMLVideoElement>; cues: SubtitleCue[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const peaks = useRef<Peak[]>([]);
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const video = media.current!;
    let context: AudioContext | undefined;
    let analyser: AnalyserNode | undefined;
    let frame = 0;
    let generation = 0;
    const samples = new Float32Array(1024);
    const capture = () => {
      if (!analyser || !context || video.paused || video.ended || video.seeking) return;
      if (context.state === 'running' && video.readyState >= 2) {
        analyser.getFloatTimeDomainData(samples);
        const min = Math.min(...samples);
        const max = Math.max(...samples);
        const time = video.currentTime;
        const buffer = peaks.current;
        const previous = buffer[buffer.length - 1];
        if (previous && (time < previous.time || time - previous.time > 0.5)) buffer.length = 0;
        if (max !== min && (!previous || time - previous.time >= 0.015)) {
          buffer.push({ time, min, max });
          if (buffer.length > 320) buffer.shift();
        }
        setAvailable(!!buffer.length && time - buffer[buffer.length - 1].time < 0.2);
      }
      frame = requestAnimationFrame(capture);
    };
    const start = async () => {
      const run = ++generation;
      cancelAnimationFrame(frame);
      try {
        context ??= new AudioContext();
        if (context.state !== 'running') await context.resume();
        // Attaching the media element redirects its sound. Leave it alone if Web Audio is blocked.
        if (run !== generation || context.state !== 'running' || video.seeking || video.paused || video.ended) return;
        if (!analyser) {
          const node = context.createAnalyser();
          node.fftSize = samples.length;
          const source = context.createMediaElementSource(video);
          source.connect(context.destination);
          source.connect(node);
          analyser = node;
        }
        capture();
      } catch {
        if (run === generation) setAvailable(false);
      }
    };
    const reset = () => {
      generation++;
      cancelAnimationFrame(frame);
      peaks.current = [];
      setAvailable(false);
    };
    const resume = () => {
      if (!video.paused && !video.ended) start();
    };
    video.addEventListener('playing', start);
    video.addEventListener('seeked', resume);
    video.addEventListener('seeking', reset);
    video.addEventListener('emptied', reset);
    return () => {
      generation++;
      video.removeEventListener('playing', start);
      video.removeEventListener('seeked', resume);
      video.removeEventListener('seeking', reset);
      video.removeEventListener('emptied', reset);
      cancelAnimationFrame(frame);
      peaks.current = [];
      void context?.close();
    };
  }, [media]);

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    const video = media.current!;
    if (!ctx) return;
    const draw = () => {
      const x = (t: number) => 600 + (t - video.currentTime) * 100;
      ctx.clearRect(0, 0, 800, 120);
      ctx.fillStyle = '#5eead4';
      for (const peak of peaks.current) {
        ctx.fillRect(x(peak.time), 50 - 48 * peak.max, 2, Math.max(1, (peak.max - peak.min) * 48));
      }
      ctx.fillStyle = '#f9a8d4';
      for (const cue of cues) {
        if (cue.endMs < video.currentTime * 1000 - 6000) continue;
        if (cue.startMs > video.currentTime * 1000 + 2000) break;
        ctx.fillRect(x(cue.startMs / 1000), 103, (cue.endMs - cue.startMs) / 10 - 1, 10);
      }
      ctx.fillStyle = 'white';
      ctx.fillRect(600, 0, 2, 120);
    };
    draw();
    video.addEventListener('timeupdate', draw);
    video.addEventListener('seeked', draw);
    return () => {
      video.removeEventListener('timeupdate', draw);
      video.removeEventListener('seeked', draw);
    };
  }, [media, cues]);
  return <figure>
    <canvas aria-hidden="true" width={800} height={120} ref={canvas} className="w-full rounded-lg bg-black" />
    <figcaption>{available ? 'Âm thanh và thời lượng câu · khoảng trống chưa có mẫu âm thanh'
      : 'Chưa có mẫu âm thanh. Có thể dùng mốc thời gian và phím tua.'}</figcaption>
  </figure>;
}
