import { ViewerSubtitles } from './ViewerSubtitles';
import { MarkerControls } from './MarkerControls';
import { EpisodeSwitch } from './EpisodeSwitch';
import type { MutableRefObject } from 'react';
import { PlayerFrame } from './PlayerFrame';
import { FrameContext } from './frameContext';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useQueryClient } from '@tanstack/react-query';
import Hls from 'hls.js';
import { useContext, useLayoutEffect, useCallback, useEffect, useRef, useState } from 'react';
import { AuthenticationSupersededError, type AuthenticationSnapshot } from '../../lib/api/client';
import { useApiClient, useAuth } from '../auth/AuthContext';
import { libraryKey } from '../library/libraryApi';
import { movieKeys } from '../movies/moviesApi';
import { refreshEpisodes } from '../movies/seriesApi';
import { refreshContinueWatching } from '../progress/continueWatchingQueries';
import { registerClosingPlayerSaves } from './closingPlayerSaves';
import { samePlayback, saveProgress, saveProgressOnUnload, type PlaybackInfo, type ProgressSave } from './playbackApi';
import { startPlaybackRun, type PlayerMemory, type PlayerSource, type PlayerStatus } from './playbackRun';
import { ProgressSaver } from './progressSaver';

export interface HlsPlayerProps {
  episodeId: string;
  nextSlot?: HTMLDivElement | null;
  pendingStartRef?: MutableRefObject<boolean>;
  /** The movie title labels the player frame or native video. */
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

export function HlsPlayer(props: HlsPlayerProps) {
  const frame = useContext(FrameContext);
  const client = useApiClient();
  if (!frame) {
    return (
      <PlayerFrame title={props.title} userId={client.getAuthenticationSnapshot()?.userId ?? ''}>
        <PlaybackSession {...props} />
      </PlayerFrame>
    );
  }
  return <PlaybackSession {...props} />;
}

function initialNavigation(info: PlaybackInfo) {
  return { info, lastRevision: info.vietsub?.revision, allowAutomatic: true };
}

function PlaybackSession({ episodeId, playbackInfo, reloadPlaybackInfo, pendingStartRef, nextSlot }: HlsPlayerProps) {
  const { videoRef, prepareMedia, setPhase } = useContext(FrameContext)!;
  // Subscribing to the session re-renders the player when the signed-in identity changes.
  useAuth();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const currentIdentity = client.getAuthenticationSnapshot();
  const [playerIdentity] = useState<AuthenticationSnapshot | null>(currentIdentity);
  const [supported] = useState(() => Hls.isSupported());
  const [status, setStatus] = useState<PlayerStatus>('loading');
  const [buffering, setBuffering] = useState(false);
  const [{ info: navigation, allowAutomatic }, setNavigation] = useState(() => initialNavigation(playbackInfo));
  const navigationRef = useRef(navigation);
  useLayoutEffect(() => {
    navigationRef.current = navigation;
  }, [navigation]);
  const [source, setSource] = useState<PlayerSource>(() => ({
    videoAssetId: playbackInfo.videoAssetId,
    manifestUrl: playbackInfo.hlsManifestUrl,
    timelineId: playbackInfo.timelineId,
    startSeconds: playbackInfo.resumeSeconds,
    progressGeneration: playbackInfo.progressGeneration,
    activationGeneration: playbackInfo.activationGeneration,
    attempt: 0
  }));
  const memory = useRef<PlayerMemory>({
    hasPlayed: false,
    lastPosition: playbackInfo.resumeSeconds,
    progressGeneration: playbackInfo.progressGeneration,
    activationGeneration: playbackInfo.activationGeneration,
    endedAt: null
  });
  const reloadPlaybackInfoRef = useRef(reloadPlaybackInfo);
  // One saver for the player's whole life keeps every save in order across reloads and asset changes.
  // The running load sets what a 409 VIDEO_ASSET_NOT_CURRENT does.
  const [{ saver, assetNotCurrentHandler, progressSupersededHandler }] = useState(() => {
    const handler: { current: (snapshot: ProgressSave) => void } = { current: () => undefined };
    const superseded: { current: (snapshot: ProgressSave) => void } = { current: () => undefined };
    const progressSaver = new ProgressSaver({
      save: (snapshot) => {
        if (!playerIdentity) {
          return Promise.reject(new AuthenticationSupersededError());
        }
        return saveProgress(client, episodeId, snapshot, playerIdentity).then(() => {
          // The saved position changes the continue-watching list; an open list fetches it again.
          void refreshContinueWatching(queryClient);
          // Navigation may start the first Library or Detail read before the closing save settles.
          for (const queryKey of [libraryKey, movieKeys.detail(playbackInfo.titleId)]) {
            void queryClient.cancelQueries({ queryKey }).then(() => queryClient.invalidateQueries({ queryKey }));
          }
          if (pendingStartRef) void refreshEpisodes(queryClient, playbackInfo.titleId);
        });
      },
      saveOnUnload: (snapshot) => {
        if (playerIdentity) {
          saveProgressOnUnload(client, episodeId, snapshot, playerIdentity);
        }
      },
      onAssetNotCurrent: (snapshot) => handler.current(snapshot),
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

  const updateVietsub = useCallback((fresh: PlaybackInfo, expected?: PlaybackInfo) => {
    setNavigation(current => {
      const { info, lastRevision } = current;
      if ((expected && expected !== info) || info.episodeId !== fresh.episodeId) return current;
      const next = info.videoAssetId === fresh.videoAssetId && info.titleId === fresh.titleId
        ? fresh.vietsub : null;
      // Keep the revision after withdrawal so a late recheck cannot revive the retired tracks.
      if (next === info.vietsub || (next && lastRevision && BigInt(next.revision) <= BigInt(lastRevision))) {
        return current;
      }
      return { ...current, info: { ...info, vietsub: next }, lastRevision: next?.revision ?? lastRevision };
    });
  }, []);

  const updateNavigation = useCallback((fresh: PlaybackInfo | null, expected: PlaybackInfo, recovered = false) => {
    if (navigationRef.current !== expected) return;
    const matches = fresh && samePlayback(fresh, expected);
    if (!matches || fresh.markerRevision !== expected.markerRevision) {
      videoRef.current?.dispatchEvent(new Event('vod-navigation-stale'));
    }
    if (fresh && (fresh.vietsub || expected.vietsub)) updateVietsub(fresh, expected);
    setNavigation(current => {
      const { info } = current;
      // Only the progress/HLS recovery path can adopt a changed generation.
      if (!fresh || (!matches && !recovered)) {
        if (!current.allowAutomatic && !info.markers) return current;
        return { ...current, allowAutomatic: false, info: { ...info, markers: undefined } };
      }
      if (fresh.videoAssetId !== info.videoAssetId || fresh.attempt !== info.attempt
        || fresh.timelineId !== info.timelineId || BigInt(fresh.markerRevision) < BigInt(info.markerRevision)) {
        return current;
      }
      if (matches && current.allowAutomatic && fresh.markerRevision === info.markerRevision
        && !!fresh.markers === !!info.markers) return current;
      return { ...current, allowAutomatic: true, info: {
        ...info, markers: fresh.markers, markerRevision: fresh.markerRevision,
        progressGeneration: fresh.progressGeneration, activationGeneration: fresh.activationGeneration } };
    });
  }, [updateVietsub, videoRef]);

  const reload = useCallback((startSeconds: number, nextPlaybackInfo?: PlaybackInfo) => {
    if (pendingStartRef) pendingStartRef.current = false;
    if (nextPlaybackInfo) setNavigation(initialNavigation(nextPlaybackInfo));
    setStatus('loading');
    setBuffering(false);
    setSource((previous) => ({
      videoAssetId: nextPlaybackInfo?.videoAssetId ?? previous.videoAssetId,
      manifestUrl: nextPlaybackInfo?.hlsManifestUrl ?? previous.manifestUrl,
      activationGeneration: nextPlaybackInfo?.activationGeneration ?? memory.current.activationGeneration,
      timelineId: nextPlaybackInfo?.timelineId ?? previous.timelineId,
      startSeconds,
      progressGeneration: nextPlaybackInfo?.progressGeneration ?? memory.current.progressGeneration,
      attempt: previous.attempt + 1
    }));
  }, [pendingStartRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !supported || !playerIdentity || identityLost) {
      return;
    }
    prepareMedia(video);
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
      beginVietsubCheck: () => {
        const expected = navigationRef.current;
        return fresh => updateNavigation(fresh, expected, true);
      },
      reloadPlaybackInfo: () => reloadPlaybackInfoRef.current()
    });
  }, [assetNotCurrentHandler, client, identityLost, playerIdentity, progressSupersededHandler,
    reload, saver, source, supported, videoRef, prepareMedia, updateNavigation]);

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
  const [lastInfo, rememberInfo] = useState(playbackInfo);
  if (lastInfo !== playbackInfo) {
    rememberInfo(playbackInfo);
    updateVietsub(playbackInfo);
  }

  useLayoutEffect(() => {
    if (fatalMessage && pendingStartRef) pendingStartRef.current = false;
    setPhase(shownStatus);
    return () => setPhase(null);
  }, [setPhase, shownStatus, pendingStartRef, fatalMessage]);

  return (
    <>
      {!fatalMessage && playerIdentity &&
        <ViewerSubtitles key={source.attempt} client={client} updateVietsub={updateVietsub}
          identity={playerIdentity} info={navigation} media={videoRef} />}
      {shownStatus === 'ready' && playerIdentity &&
        <MarkerControls key={'markers-' + source.attempt} info={navigation} identity={playerIdentity}
          update={updateNavigation} />}
      {!fatalMessage && navigation.vietsub === null &&
        <p role="alert" className="vod-caption-error">{strings.vietsub.invalid}</p>}
      {buffering && shownStatus === 'ready' && (
        <span
          aria-hidden="true"
          data-testid="player-buffering"
          className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-10 -translate-x-1/2 -translate-y-1/2
            animate-spin rounded-full border-4 border-white/30 border-t-white"
        />
      )}
      {!fatalMessage && playerIdentity && pendingStartRef &&
        <EpisodeSwitch key={'switch-' + source.attempt} info={navigation} identity={playerIdentity}
          allowAutomatic={allowAutomatic}
          updateNavigation={fresh => {
            if (!fresh) updateVietsub({ ...navigation, vietsub: null }, navigation);
            updateNavigation(fresh, navigation);
          }}
          pending={pendingStartRef} saver={saver} slot={nextSlot} />}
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
    </>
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
