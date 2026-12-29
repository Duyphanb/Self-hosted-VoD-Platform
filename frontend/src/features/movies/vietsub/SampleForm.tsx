import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '../../../components/Button';
import { vietnameseStrings } from '../../../strings/vi';
import { vietsubReview as copy } from '../../../strings/vietsubReview';
import { mediaTimeMs } from '../../player/compositeCues';
import { clock } from './timing';

const t = vietnameseStrings.vietsubAdmin;

interface Props {
  media: RefObject<HTMLVideoElement>;
  label: string;
  startMs: number;
  endMs: number;
  suggestedMs: number;
  onSeek: (ms: number) => void;
  onCancel: () => void;
  onMark: (startMs: number, delay: number, finding: string) => void;
}

export function SampleForm({ media, label, startMs, endMs, suggestedMs, onCancel, onMark, onSeek }: Props) {
  const [delay, measure] = useState('');
  const [finding, describe] = useState('');
  const [audio, setAudio] = useState<number>();
  const [text, setText] = useState<number>();
  const [problem, warn] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  const captureFrame = (record: (time: number) => void, inRange: boolean) => {
    const video = media.current!;
    video.pause();
    const ms = mediaTimeMs(video.currentTime);
    if (video.seeking || video.readyState < 2 || !Number.isFinite(ms) || ms < 0 || video.ended
      || (inRange && (ms < startMs || ms >= endMs))) {
      warn(t.needFrame);
      return;
    }
    warn('');
    record(ms);
  };
  const valid = /^[+-]?\d+$/.test(delay) && Number.isSafeInteger(Number(delay)) && !!finding.trim();

  return <div className="sample-form">
    <h4 tabIndex={-1} ref={heading} className="font-semibold">{t.checking(label)}</h4>
    <p>{copy.selection(clock(startMs), clock(endMs))}</p>
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" onClick={() => {
        const video = media.current!;
        video.pause();
        onSeek(suggestedMs);
        warn('');
      }}>{copy.pauseAt} · {clock(suggestedMs)}</Button>
      <Button variant="secondary" onClick={() => media.current?.pause()}>{copy.pause}</Button>
    </div>
    <p>{copy.markHint}</p>
    <div className="review-grid">
      <label>{t.delay}
        <input type="number" step="1" value={delay} onChange={event => measure(event.target.value)} />
      </label>
      <Button variant="secondary" className="self-end" onClick={() => measure('0')}>{copy.measured}</Button>
    </div>
    <p className="text-sm text-text-muted">{copy.delayHint}</p>
    <details>
      <summary>{copy.measure}</summary>
      <p>{copy.measureHint}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => captureFrame(setAudio, false)}>
          {copy.audio}{audio !== undefined && ' · ' + clock(audio)}
        </Button>
        <Button variant="secondary" onClick={() => captureFrame(setText, false)}>
          {copy.text}{text !== undefined && ' · ' + clock(text)}
        </Button>
        {audio !== undefined && text !== undefined &&
          <Button variant="secondary" onClick={() => measure(String(text - audio))}>
            {copy.useDelay(text - audio)}
          </Button>}
      </div>
    </details>
    <label>{t.result}
      <input value={finding} onChange={event => describe(event.target.value)} />
    </label>
    <p className="text-sm text-text-muted">{copy.observation}</p>
    {problem && <p role="alert">{problem}</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={!valid} onClick={() => {
        if (valid) captureFrame(ms => onMark(ms, Number(delay), finding.trim()), true);
      }}>{t.mark}</Button>
      <Button variant="secondary" onClick={onCancel}>{t.cancel}</Button>
    </div>
  </div>;
}
