import { vietnameseStrings as strings } from '../../strings/vi';
import { useQueryClient } from '@tanstack/react-query';
import Hls from 'hls.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AuthenticationSupersededError, type AuthenticationSnapshot } from '../../lib/api/client';
import { useApiClient, useAuth } from '../auth/AuthContext';
import { refreshContinueWatching } from '../progress/continueWatchingQueries';
import { registerClosingPlayerSaves } from './closingPlayerSaves';
import { saveProgress, saveProgressOnUnload, type PlaybackInfo, type ProgressSave } from './playbackApi';
import { startPlaybackRun, type PlayerMemory, type PlayerSource, type PlayerStatus } from './playbackRun';
import { ProgressSaver } from './progressSaver';

export interface HlsPlayerProps {
  episodeId: string;
  /** The movie title; it labels the video element for assistive technology. */
  title: string;
  /** Read once at mount; mount a new player (for example with `key`) for another movie. */
  playbackInfo: PlaybackInfo;
  /**
   * Fetches the playback info again after an HLS 404 or a progress 409 VIDEO_ASSET_NOT_CURRENT
   * (ADR-011 D7, D13). It rejects with the API error, such as 404 EPISODE_NOT_FOUND or 409 VIDEO_NOT_READY.
   */
  reloadPlaybackInfo(): Promise<PlaybackInfo>;
}

interface FatalMessage {
  text: string;
  canRetry: boolean;
}

const FATAL_MESSAGES: Partial<Record<PlayerStatus | 'signedOut', FatalMessage>> = {
  unsupported: {
    text: strings.player.unsupportedBrowser,
    canRetry: false
  },
  networkError: {
    text: strings.player.fetchError,
    canRetry: true
  },
  playbackError: { text: strings.player.playbackError, canRetry: false },
  unavailable: { text: strings.player.unavailable, canRetry: false },
  sessionEnded: { text: strings.player.signInAgain, canRetry: false },
  signedOut: { text: strings.player.signInAgain, canRetry: false },
  accountChanged: { text: strings.player.accountChanged, canRetry: false }
};

/**
 * The authenticated hls.js player (ADR-011 D1-D8, D13): a native `<video controls playsinline>` that
 * loads paused at the resume position, never starts playback on its own, sends the bearer token on every
 * HLS request, and saves progress. It stops for good when the signed-in identity changes.
 */
export function HlsPlayer({ episodeId, title, playbackInfo, reloadPlaybackInfo }: HlsPlayerProps) {
  // Subscribing to the session re-renders the player when the signed-in identity changes.
  useAuth();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const currentIdentity = client.getAuthenticationSnapshot();
  const [playerIdentity] = useState<AuthenticationSnapshot | null>(currentIdentity);
  const [supported] = useState(() => Hls.isSupported());
  const [status, setStatus] = useState<PlayerStatus>('loading');
  const [buffering, setBuffering] = useState(false);
  const [source, setSource] = useState<PlayerSource>(() => ({
    videoAssetId: playbackInfo.videoAssetId,
    manifestUrl: playbackInfo.hlsManifestUrl,
    startSeconds: playbackInfo.resumeSeconds,
    progressGeneration: playbackInfo.progressGeneration,
    attempt: 0
  }));
  const videoRef = useRef<HTMLVideoElement>(null);
  const memory = useRef<PlayerMemory>({
    hasPlayed: false,
    lastPosition: playbackInfo.resumeSeconds,
    progressGeneration: playbackInfo.progressGeneration,
    endedAt: null
  });
  const reloadPlaybackInfoRef = useRef(reloadPlaybackInfo);
  // One saver for the player's whole life keeps every save in order across reloads and asset changes.
  // The running load sets what a 409 VIDEO_ASSET_NOT_CURRENT does.
  const [{ saver, assetNotCurrentHandler, progressSupersededHandler }] = useState(() => {
    const handler: { current: (videoAssetId: string) => void } = { current: () => undefined };
    const superseded: { current: (snapshot: ProgressSave) => void } = { current: () => undefined };
    const progressSaver = new ProgressSaver({
      save: (snapshot) => {
        if (!playerIdentity) {
          return Promise.reject(new AuthenticationSupersededError());
        }
        return saveProgress(client, episodeId, snapshot, playerIdentity).then(() => {
          // The saved position changes the continue-watching list; an open list fetches it again.
          void refreshContinueWatching(queryClient);
        });
      },
      saveOnUnload: (snapshot) => {
        if (playerIdentity) {
          saveProgressOnUnload(client, episodeId, snapshot, playerIdentity);
        }
      },
      onAssetNotCurrent: (videoAssetId) => handler.current(videoAssetId),
      onProgressSuperseded: (snapshot) => superseded.current(snapshot)
    });
    return { saver: progressSaver, assetNotCurrentHandler: handler, progressSupersededHandler: superseded };
  });

  useEffect(() => {
    reloadPlaybackInfoRef.current = reloadPlaybackInfo;
  }, [reloadPlaybackInfo]);

  const identityLost = !playerIdentity || !currentIdentity || !sameIdentity(playerIdentity, currentIdentity);
  const signedOut = !currentIdentity;

  useEffect(() => {
    if (identityLost) {
      // A save of this viewer must never be sent with another account's token.
      saver.stop();
    }
  }, [identityLost, saver]);

  const reload = useCallback((startSeconds: number, nextPlaybackInfo?: PlaybackInfo) => {
    setStatus('loading');
    setBuffering(false);
    setSource((previous) => ({
      videoAssetId: nextPlaybackInfo?.videoAssetId ?? previous.videoAssetId,
      manifestUrl: nextPlaybackInfo?.hlsManifestUrl ?? previous.manifestUrl,
      startSeconds,
      progressGeneration: nextPlaybackInfo?.progressGeneration ?? memory.current.progressGeneration,
      attempt: previous.attempt + 1
    }));
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !supported || !playerIdentity || identityLost) {
      return;
    }
    return startPlaybackRun({
      video,
      client,
      identity: playerIdentity,
      source,
      memory: memory.current,
      saver,
      assetNotCurrentHandler,
      progressSupersededHandler,
      setStatus,
      setBuffering,
      reload,
      reloadPlaybackInfo: () => reloadPlaybackInfoRef.current()
    });
  }, [assetNotCurrentHandler, client, identityLost, playerIdentity, progressSupersededHandler,
    reload, saver, source, supported]);

  // Declared after the playback run, so on unmount it runs after the run queued its last save. A new visit
  // of this movie waits for these saves before it reads the resume position.
  useEffect(() => () => {
    if (playerIdentity) {
      registerClosingPlayerSaves(episodeId, playerIdentity.userId, saver.whenIdle());
    }
  }, [episodeId, playerIdentity, saver]);

  const shownStatus = displayedStatus(supported, identityLost, signedOut, status);
  const fatalMessage = FATAL_MESSAGES[shownStatus];
  const retry = () => reload(memory.current.lastPosition);

  return (
    <div className="relative overflow-hidden rounded-lg bg-black">
      <video
        ref={videoRef}
        className="aspect-video w-full bg-black"
        controls
        playsInline
        preload="auto"
        aria-label={title}
        hidden={!supported}
      />
      {buffering && shownStatus === 'ready' && (
        <span
          aria-hidden="true"
          data-testid="player-buffering"
          className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-10 -translate-x-1/2 -translate-y-1/2
            animate-spin rounded-full border-4 border-white/30 border-t-white"
        />
      )}
      <p role="status" className="sr-only">
        {shownStatus === 'loading' ? strings.player.loadingVideo : ''}
      </p>
      {fatalMessage && (
        <div role="alert" className="space-y-3 bg-slate-900 p-4 text-sm text-white">
          <p>{fatalMessage.text}</p>
          {fatalMessage.canRetry && (
            <button
              type="button"
              className="rounded-md bg-white px-3 py-1.5 font-medium text-slate-900 hover:bg-slate-200
                focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              onClick={retry}
            >
              {strings.common.retry}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function displayedStatus(
  supported: boolean,
  identityLost: boolean,
  signedOut: boolean,
  status: PlayerStatus
): PlayerStatus | 'signedOut' {
  if (!supported) {
    return 'unsupported';
  }
  if (signedOut) {
    return 'signedOut';
  }
  if (identityLost) {
    return 'accountChanged';
  }
  return status;
}

function sameIdentity(left: AuthenticationSnapshot, right: AuthenticationSnapshot): boolean {
  return left.userId === right.userId && left.generation === right.generation;
}
