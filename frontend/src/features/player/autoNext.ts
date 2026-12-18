import { playerKey } from './playerKeys';

// ADR-018 D8: change this gate when the viewer can opt out before playback in Settings (#131).
export function countdownEnabled(custom: boolean) {
  return custom;
}

export function fullscreenElement() {
  const doc = document as Document & { webkitFullscreenElement?: Element };
  return doc.fullscreenElement ?? doc.webkitFullscreenElement;
}

interface Countdown {
  video: HTMLVideoElement & { webkitDisplayingFullscreen?: boolean };
  card: HTMLElement;
  announce(visible: boolean): void;
  tick(seconds: number): void;
  cancel(): void;
  expire(canSwitch: () => boolean): void;
  retire(): void;
}

// One lifetime per ended event. A hold retires the current attempt, never the entire countdown.
export function watchCountdown({ video, card, announce, tick, cancel, expire, retire }: Countdown) {
  const root = video.parentElement!;
  let timer: number | undefined;
  let running = false;
  let announced = false;

  function visible() {
    const full = fullscreenElement();
    return document.visibilityState === 'visible' && document.pictureInPictureElement !== video
      && !video.webkitDisplayingFullscreen && (!full || full.contains(card));
  }

  function hold() {
    running = false;
    window.clearInterval(timer);
    retire();
    tick(3);
  }

  function canSwitch(): boolean {
    if (!running) return false;
    if (!visible() || card.contains(document.activeElement)) {
      update();
      return false;
    }
    if (video.seeking || !video.paused) {
      cancel();
      return false;
    }
    return true;
  }

  function update() {
    if (!visible()) {
      hold();
      announced = false;
      announce(false);
      return;
    }
    if (card.contains(document.activeElement)) {
      hold();
      return;
    }
    if (running) return;
    running = true;
    if (!announced) announce(true);
    announced = true;
    let left = 3;
    timer = window.setInterval(() => {
      if (!canSwitch()) return;
      left -= 1;
      tick(left);
      if (left === 0) {
        window.clearInterval(timer);
        expire(canSwitch);
      }
    }, 1000);
  }

  function leave(event: FocusEvent) {
    if (!(event.relatedTarget instanceof Node && card.contains(event.relatedTarget))) update();
  }

  function escape(event: KeyboardEvent) {
    if (root.contains(document.activeElement) && playerKey(event) === 'escape') {
      event.preventDefault();
      cancel();
    }
  }

  const documentEvents = ['visibilitychange', 'fullscreenchange', 'webkitfullscreenchange'];
  const mediaEvents = ['enterpictureinpicture', 'leavepictureinpicture', 'webkitbeginfullscreen', 'webkitendfullscreen'];
  documentEvents.forEach(name => document.addEventListener(name, update));
  mediaEvents.forEach(name => video.addEventListener(name, update));
  card.addEventListener('focusin', hold);
  card.addEventListener('focusout', leave);
  root.addEventListener('keydown', escape);
  update();
  return () => {
    running = false;
    window.clearInterval(timer);
    retire();
    documentEvents.forEach(name => document.removeEventListener(name, update));
    mediaEvents.forEach(name => video.removeEventListener(name, update));
    card.removeEventListener('focusin', hold);
    card.removeEventListener('focusout', leave);
    root.removeEventListener('keydown', escape);
  };
}
