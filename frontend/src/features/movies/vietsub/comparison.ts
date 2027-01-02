import { createContext } from 'react';
import type { AuthenticationSnapshot } from '../../../lib/api/client';
import type { Snapshot } from './adminApi';

interface Position {
  scope: string;
  seconds: number;
}

type Pending = Position & { target: string };

// One private session per versions panel. A previous player can only unregister its own reader.
export function createComparison() {
  let capture: (() => Position | undefined) | undefined;
  let pending: Pending | undefined;
  return {
    attach(read: () => Position | undefined) {
      capture = read;
      return () => {
        if (capture === read) capture = undefined;
      };
    },
    switchTo(target: string) {
      const position = capture?.();
      pending = position && { ...position, target };
    },
    peek: () => pending,
    clear() {
      pending = undefined;
    }
  };
}

export const PreviewComparison = createContext<ReturnType<typeof createComparison> | null>(null);

export function comparisonScope({ userId, generation }: Pick<AuthenticationSnapshot, 'userId' | 'generation'>,
  { titleId, episodeId, activationGeneration }: Pick<Snapshot, 'titleId' | 'episodeId' | 'activationGeneration'>) {
  return JSON.stringify([userId, generation, titleId, episodeId, activationGeneration]);
}

// Leave a small playable tail when the destination is shorter. Never seek to the ended state.
export function comparisonStart(pending: Pending | undefined, target: string, scope: string, duration: number) {
  if (!pending || pending.target !== target || pending.scope !== scope
    || !Number.isFinite(duration) || !Number.isFinite(pending.seconds) || pending.seconds <= 0) return 0;
  return Math.min(pending.seconds, Math.max(0, duration - 0.25));
}
