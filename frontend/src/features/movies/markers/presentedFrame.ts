/** The media clock can advance before a seek is displayed. Only accept compositor timestamps. */
export function observePresentedFrame(video: HTMLVideoElement, change: (ms: number | null) => void) {
  if (typeof video.requestVideoFrameCallback !== 'function') return () => {};
  let epoch = 0;
  let handle: number | undefined;
  let stopped = false;

  const watch = () => {
    if (stopped || video.seeking || handle !== undefined) return;
    const requested = epoch;
    handle = video.requestVideoFrameCallback((_, frame) => {
      if (stopped || requested !== epoch) return;
      handle = undefined;
      const ms = Math.round(frame.mediaTime * 1000);
      const available = !video.seeking && !video.error && video.readyState >= 2;
      change(available && Number.isSafeInteger(ms) && ms >= 0 ? ms : null);
      watch();
    });
  };

  const cancel = () => {
    epoch++;
    if (handle !== undefined) video.cancelVideoFrameCallback(handle);
    handle = undefined;
  };
  const clear = () => {
    cancel();
    change(null);
  };
  const resets = ['seeking', 'emptied', 'error', 'abort'];
  const starts = ['loadeddata', 'seeked', 'playing'];
  for (const event of resets) video.addEventListener(event, clear);
  for (const event of starts) video.addEventListener(event, watch);
  watch();
  return () => {
    stopped = true;
    cancel();
    for (const event of resets) video.removeEventListener(event, clear);
    for (const event of starts) video.removeEventListener(event, watch);
  };
}
