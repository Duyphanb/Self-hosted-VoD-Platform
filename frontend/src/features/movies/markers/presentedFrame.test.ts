import { describe, expect, it, vi } from 'vitest';
import { observePresentedFrame } from './presentedFrame';

function fixture() {
  const video = document.createElement('video');
  const callbacks: VideoFrameRequestCallback[] = [];
  video.requestVideoFrameCallback = callback => callbacks.push(callback);
  video.cancelVideoFrameCallback = vi.fn();
  Object.defineProperty(video, 'readyState', { value: 2 });
  const changes = vi.fn();
  const stop = observePresentedFrame(video, changes);
  const present = (index: number, mediaTime: number) => {
    callbacks[index](performance.now(), { mediaTime } as VideoFrameCallbackMetadata);
  };
  return { video, present, changes, callbacks, stop };
}

describe('presented frame capture', () => {
  it('requires a decoded frame and rejects the callback for the position before a seek', () => {
    const { video, present, changes, stop } = fixture();
    expect(changes).not.toHaveBeenCalledWith(expect.any(Number));
    present(0, 2.3456);
    expect(changes).toHaveBeenLastCalledWith(2346);
    video.dispatchEvent(new Event('seeking'));
    video.dispatchEvent(new Event('seeked'));
    present(1, 3);
    expect(changes).toHaveBeenLastCalledWith(null);
    present(2, 12.345);
    expect(changes).toHaveBeenLastCalledWith(12345);
    stop();
  });

  it('drops a late frame after leaving the selected version', () => {
    const { present, stop, changes, callbacks } = fixture();
    stop();
    present(0, 88);
    expect(changes).not.toHaveBeenCalledWith(expect.any(Number));
    expect(callbacks).toHaveLength(1);
  });

  it('offers only manual input when frame callbacks are unavailable', () => {
    const video = document.createElement('video');
    const changes = vi.fn();
    const stop = observePresentedFrame(video, changes);
    video.dispatchEvent(new Event('timeupdate'));
    expect(changes).not.toHaveBeenCalledWith(expect.any(Number));
    stop();
  });
});
