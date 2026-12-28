import { createContext, type RefObject, type MutableRefObject } from 'react';
import type { Preferences } from './preferences';
import type { PlayerStatus } from './playbackRun';

export type CaptionState = 'HARD' | 'SIDECAR' | 'pending' | 'failed';
export type Phase = PlayerStatus | 'signedOut' | null;
export const FrameContext = createContext<{
  videoRef: RefObject<HTMLVideoElement>;
  custom: boolean;
  setCaptions(state: CaptionState): void;
  inDocumentPip: boolean;
  autoNext: boolean;
  toggleAutoNext(): void;
  advancesRef: MutableRefObject<number>;
  announce(message: string): void;
  prefs: MutableRefObject<Preferences>;
  prepareMedia: (video: HTMLVideoElement) => void;
  setPhase: (phase: Phase) => void;
} | null>(null);
