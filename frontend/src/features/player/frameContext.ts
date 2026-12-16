import { createContext, type RefObject, type MutableRefObject } from 'react';
import type { Preferences } from './preferences';
import type { PlayerStatus } from './playbackRun';

export type Phase = PlayerStatus | 'signedOut' | null;
export const FrameContext = createContext<{
  videoRef: RefObject<HTMLVideoElement>;
  prefs: MutableRefObject<Preferences>;
  prepareMedia: (video: HTMLVideoElement) => void;
  setPhase: (phase: Phase) => void;
} | null>(null);
