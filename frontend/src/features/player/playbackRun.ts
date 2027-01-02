import Hls, {
  type ErrorData,
  type FragmentLoaderConstructor,
  type HlsConfig,
  type PlaylistLoaderConstructor
} from 'hls.js';
import {
  ApiRequestError,
  AuthenticationSupersededError,
  type ApiClient,
  type AuthenticationSnapshot
} from '../../lib/api/client';
import {
  authenticatedLoaderClass,
  failedRequest,
  HlsAuthentication,
  type FailedRequest,
  type HlsAuthenticationFailure
} from './hlsAuthentication';
import type { PlaybackInfo, ProgressSave } from './playbackApi';
import type { ProgressSaver } from './progressSaver';

/** ADR-011 D13: within the 5-10 second target of NFR progress durability. */
export const PROGRESS_SAVE_INTERVAL_MS = 10_000;

/** hls.js 1.7.4 `ErrorActionFlags.ResetMediaSource`: the library asked for `recoverMediaError()`. */
const RESET_MEDIA_SOURCE_FLAG = 16;

export type PlayerStatus =
  | 'loading'
  | 'ready'
  | 'unsupported'
  | 'networkError'
  | 'playbackError'
  | 'unavailable'
  | 'sessionEnded'
  | 'accountChanged';

/** What one hls.js instance plays. A new value starts a new run. */
export interface PlayerSource {
  videoAssetId: string;
  manifestUrl: string;
  timelineId: string;
  /** Where loading starts, in seconds; 0 starts from the beginning. */
  startSeconds: number;
  progressGeneration: number;
  activationGeneration: string;
  /** Counts reloads, so the same asset can be loaded again. */
  attempt: number;
}

/** State that outlives one run: the same player keeps it across reloads and asset changes. */
export interface PlayerMemory {
  /** No save happens before playback first started. */
  hasPlayed: boolean;
  progressGeneration: number;
  activationGeneration: string;
  /** The last known position, kept when hls.js detaches the video. */
  lastPosition: number;
  /** The position where playback reached the end; saves report `finished` until the viewer leaves it. */
  endedAt: number | null;
}

export interface PlaybackRunOptions {
  video: HTMLVideoElement;
  client: ApiClient;
  /** The identity that was signed in when the player mounted. */
  identity: AuthenticationSnapshot;
  source: PlayerSource;
  memory: PlayerMemory;
  /** The player's one progress saver, shared by all runs so that saves stay in order. */
  saver: ProgressSaver;
  /** Set by the run: what to do when a save of `videoAssetId` answers 409 VIDEO_ASSET_NOT_CURRENT. */
  assetNotCurrentHandler: { current: (snapshot: ProgressSave) => void };
  progressSupersededHandler: { current: (snapshot: ProgressSave) => void };
  setStatus(status: PlayerStatus): void;
  setBuffering(buffering: boolean): void;
  /** Start a new run at `startSeconds`, with the asset of `playbackInfo` when given. */
  reload(startSeconds: number, playbackInfo?: PlaybackInfo): void;
  reloadPlaybackInfo(): Promise<PlaybackInfo>;
  beginVietsubCheck(): (info: PlaybackInfo) => void;
}

/**
 * One hls.js instance for one source: authentication (ADR-011 D2), error states (D7), start position
 * (D8) and progress save triggers (D13). Returns the cleanup, which saves progress and destroys hls.js.
 */
export function startPlaybackRun(options: PlaybackRunOptions): () => void {
  const { video, source, memory, saver } = options;
  // The previous run's cleanup may have recorded its own position; this run starts at its start position.
  memory.lastPosition = source.startSeconds;
  memory.progressGeneration = source.progressGeneration;
  memory.activationGeneration = source.activationGeneration;
  const authentication = new HlsAuthentication(options.client, options.identity, {
    asset: options.source.videoAssetId, preview: false
  });
  const hls = new Hls(createHlsConfig(authentication, source.startSeconds));
  let disposed = false;
  let hlsDestroyed = false;
  let mediaRecoveryUsed = false;
  let mediaRecoveryRefused = false;
  let positionBeforeRecovery: number | null = null;
  let assetCheck: Promise<void> | null = null;
  let reloadRequested = false;
  let networkFailureActive = false;
  let saveTimer: ReturnType<typeof setInterval> | null = null;
  let awaitingGeneration = saver.isSuperseded(source.videoAssetId, source.progressGeneration);
  let playedSinceConflict = false;
  let awaitingActivation = false;
  // Until hls.js has moved the video to its start position, `video.currentTime` is still 0, so the last
  // known position (the resume position at first) stays authoritative for a reload.
  let mediaPositionKnown = false;
  // Only actual advancement during playback can clear a seek in this run. Infinity covers
  // the interval before seeked, including a browser that emits ended first.
  let afterSeek: number | null = null;
  let playedHere = false;
  const showEnd = (natural: boolean) => video.dispatchEvent(new CustomEvent('vod-ended', { detail: { natural } }));

  const currentPosition = (): number => {
    if (!hlsDestroyed && mediaPositionKnown) {
      memory.lastPosition = video.currentTime;
    }
    return memory.lastPosition;
  };

  const snapshot = (): ProgressSave => ({
    videoAssetId: source.videoAssetId,
    progressGeneration: memory.progressGeneration,
    activationGeneration: memory.activationGeneration,
    currentSeconds: Math.floor(currentPosition()),
    finished: memory.endedAt !== null
  });

  const save = () => {
    if (disposed || reloadRequested) return;
    if (awaitingGeneration || awaitingActivation) {
      if (!hlsDestroyed) void checkCurrentAsset();
      return;
    }
    if (memory.hasPlayed) {
      saver.request(snapshot());
    }
  };

  const stopSaveTimer = () => {
    if (saveTimer !== null) {
      clearInterval(saveTimer);
      saveTimer = null;
    }
  };

  const startSaveTimer = () => {
    if (saveTimer !== null) {
      return;
    }
    saveTimer = setInterval(() => {
      if (!video.paused && !video.ended) {
        save();
      }
    }, PROGRESS_SAVE_INTERVAL_MS);
  };

  const videoListeners: Record<string, () => void> = {
    canplay: () => {
      options.setBuffering(false);
      options.setStatus('ready');
    },
    waiting: () => options.setBuffering(true),
    playing: () => {
      mediaPositionKnown = true;
      playedHere = true;
      memory.hasPlayed = true;
      if (assetCheck || awaitingGeneration || awaitingActivation) playedSinceConflict = true;
      if (awaitingGeneration || awaitingActivation) {
        void checkCurrentAsset();
      }
      memory.endedAt = null;
      options.setBuffering(false);
      startSaveTimer();
    },
    pause: () => {
      stopSaveTimer();
      options.setBuffering(false);
      save();
    },
    seeking: () => {
      afterSeek = Infinity;
    },
    seeked: () => {
      afterSeek = video.currentTime;
      mediaPositionKnown = true;
      currentPosition();
      // Any seek away from the end leaves it, even within the same whole second.
      if (memory.endedAt !== null && !video.ended) {
        memory.endedAt = null;
      }
      save();
      // A paused seek can reach the last frame without a browser ended event.
      if (!video.seeking && Number.isFinite(video.duration) && video.duration > 0
        && video.currentTime >= video.duration) showEnd(false);
    },
    ended: () => {
      stopSaveTimer();
      if (playedHere && memory.endedAt === null) {
        memory.endedAt = currentPosition();
        save();
      }
      showEnd(playedHere && afterSeek === null && !video.seeking && !reloadRequested
        && !awaitingGeneration && !awaitingActivation);
    },
    timeupdate: () => {
      currentPosition();
      if (afterSeek !== null && playedHere && !video.paused && !video.seeking && !video.ended
        && video.currentTime > afterSeek) afterSeek = null;
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save();
    }
  };

  const onPageHide = () => {
    if (memory.hasPlayed && !awaitingGeneration && !awaitingActivation && !reloadRequested) {
      saver.requestOnUnload(snapshot());
    }
  };

  /** A fatal state destroys the hls.js instance (ADR-011 D7); the last position survives the detach. */
  const destroyHls = () => {
    if (hlsDestroyed) {
      return;
    }
    currentPosition();
    hlsDestroyed = true;
    stopSaveTimer();
    for (const [type, listener] of Object.entries(videoListeners)) {
      video.removeEventListener(type, listener);
    }
    authentication.dispose();
    hls.destroy();
  };

  const fail = (status: PlayerStatus) => {
    destroyHls();
    options.setBuffering(false);
    options.setStatus(status);
  };

  /**
   * ADR-011 D7 (HLS 404) and D13 (progress 409 VIDEO_ASSET_NOT_CURRENT) share a refetch while it runs; a
   * later trigger fetches again, so it never acts on an answer that the server has since changed.
   */
  const checkCurrentAsset = (): Promise<void> => {
    if (assetCheck) return assetCheck;
    video.dispatchEvent(new Event('vod-source-check'));
    const updateVietsub = options.beginVietsubCheck();
    playedSinceConflict = !video.paused && !video.ended;
    assetCheck = fetchCurrentAsset(options.reloadPlaybackInfo, source.videoAssetId).then(result => {
      assetCheck = null;
      if (disposed || reloadRequested || result.kind === 'superseded') return;
      if (result.kind === 'unavailable') {
        saver.stop();
        fail('unavailable');
        return;
      }
      if (result.kind === 'failed') {
        if (hlsDestroyed) fail('networkError');
        return;
      }
      const fresh = result.playbackInfo;
      const switched = result.kind === 'newAsset' || fresh.activationGeneration !== memory.activationGeneration;
      const reset = fresh.progressGeneration > memory.progressGeneration;
      const sameCut = source.timelineId === fresh.timelineId;
      if (fresh.progressGeneration < memory.progressGeneration
        || BigInt(fresh.activationGeneration) < BigInt(memory.activationGeneration)) {
        if (hlsDestroyed) fail('networkError');
        return;
      }
      if (result.kind === 'newAsset' || !sameCut || (switched && hlsDestroyed)) {
        reloadRequested = true;
        saver.detach();
        const start = sameCut ? startOnReplacement(currentPosition(), fresh) : fresh.resumeSeconds;
        memory.lastPosition = start;
        memory.endedAt = null;
        memory.hasPlayed = sameCut && !reset && memory.hasPlayed;
        options.reload(start, fresh);
        return;
      }
      updateVietsub(fresh);
      if (hlsDestroyed) {
        fail('networkError');
        return;
      }
      if (!switched && !reset) return;
      saver.detach();
      memory.activationGeneration = fresh.activationGeneration;
      memory.progressGeneration = fresh.progressGeneration;
      awaitingActivation = false;
      awaitingGeneration = saver.isSuperseded(source.videoAssetId, fresh.progressGeneration);
      if (reset) memory.hasPlayed = playedSinceConflict;
      if (!awaitingGeneration && memory.hasPlayed) save();
    });
    return assetCheck;
  };

  /**
   * One path for a fatal network error and for a load error that must stop at once (ADR-011 D2, D7 and the
   * 2026-11-22 addendum). Loading is already stopped. The authenticated loader has already decided every
   * 401: a failure it recorded ends the run, any other 401 or status shows Retry, and a 404 refetches.
   */
  const handleNetworkFailure = async (request: FailedRequest, networkDetails: unknown) => {
    const failure = authentication.failureFor(networkDetails);
    if (failure) {
      fail(statusForAuthenticationFailure(failure));
      return;
    }
    if (request.status === 404) {
      destroyHls();
      await checkCurrentAsset();
      return;
    }
    fail('networkError');
  };

  /**
   * hls.js 1.7.4 retries a fragment of a single-level stream after a 4xx or a failed load, so a 404 and a
   * load that authentication ended stop loading here, before hls.js sends them again.
   */
  const stopsLoadingNow = (data: ErrorData): boolean => {
    if (data.type !== Hls.ErrorTypes.NETWORK_ERROR) {
      return false;
    }
    if (data.fatal) {
      return true;
    }
    if (!LOAD_ERRORS.has(data.details)) {
      return false;
    }
    const authenticationEnded = authentication.failureFor(data.networkDetails) !== null;
    return failedRequest(data).status === 404 || authenticationEnded;
  };

  /**
   * ADR-011 D7: one `recoverMediaError()` per hls.js instance, whoever calls it. hls.js 1.7.4 calls it itself
   * for an error whose action resets the media source, before any listener sees the error, so the limit is
   * enforced on the instance's method: a second call is refused and the player shows the playback error.
   */
  const recoverMediaErrorOnce = hls.recoverMediaError.bind(hls);
  hls.recoverMediaError = () => {
    if (mediaRecoveryUsed) {
      mediaRecoveryRefused = true;
      return;
    }
    mediaRecoveryUsed = true;
    // The detach resets the video to 0, so keep the position from before it.
    positionBeforeRecovery = currentPosition();
    mediaPositionKnown = false;
    recoverMediaErrorOnce();
  };

  /** A fatal media error: recover once, then restart loading where playback was. */
  const recoverFromMediaError = (data: ErrorData) => {
    const recoveredByLibrary = ((data.errorAction?.flags ?? 0) & RESET_MEDIA_SOURCE_FLAG) !== 0;
    if (!recoveredByLibrary) {
      if (mediaRecoveryUsed) {
        fail('playbackError');
        return;
      }
      hls.recoverMediaError();
    }
    // A fatal error stopped loading, and hls.js restarts a stopped load only on request.
    hls.startLoad(positionBeforeRecovery ?? memory.lastPosition);
  };

  const onHlsError = (_event: string, data: ErrorData) => {
    if (disposed || hlsDestroyed || networkFailureActive) {
      return;
    }
    if (mediaRecoveryRefused) {
      fail('playbackError');
      return;
    }
    if (stopsLoadingNow(data)) {
      networkFailureActive = true;
      // Synchronously, so that the retry hls.js has just scheduled is cancelled before it is sent.
      hls.stopLoad();
      void handleNetworkFailure(failedRequest(data), data.networkDetails);
      return;
    }
    // Other non-fatal errors are routine; hls.js handles them and the state does not change.
    if (!data.fatal) {
      return;
    }
    if (isIncompatibleMedia(data)) {
      fail('unsupported');
      return;
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      recoverFromMediaError(data);
      return;
    }
    fail('playbackError');
  };

  for (const [type, listener] of Object.entries(videoListeners)) {
    video.addEventListener(type, listener);
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
  const currentBinding = (rejected: ProgressSave) => !disposed && !reloadRequested
    && rejected.videoAssetId === source.videoAssetId
    && rejected.activationGeneration === memory.activationGeneration
    && rejected.progressGeneration === memory.progressGeneration;
  options.assetNotCurrentHandler.current = rejected => {
    if (!currentBinding(rejected)) return;
    awaitingActivation = true;
    void checkCurrentAsset();
  };
  options.progressSupersededHandler.current = rejected => {
    if (!currentBinding(rejected)) return;
    awaitingGeneration = true;
    void checkCurrentAsset();
  };
  hls.on(Hls.Events.ERROR, onHlsError);
  hls.attachMedia(video);
  hls.loadSource(source.manifestUrl);

  return () => {
    if (!awaitingActivation && !awaitingGeneration) save();
    disposed = true;
    options.assetNotCurrentHandler.current = () => undefined;
    options.progressSupersededHandler.current = () => undefined;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
    destroyHls();
  };
}

type AssetCheckResult =
  | { kind: 'newAsset'; playbackInfo: PlaybackInfo }
  | { kind: 'sameAsset'; playbackInfo: PlaybackInfo }
  | { kind: 'unavailable' }
  | { kind: 'failed' }
  | { kind: 'superseded' };

async function fetchCurrentAsset(
  reloadPlaybackInfo: () => Promise<PlaybackInfo>,
  playingAssetId: string
): Promise<AssetCheckResult> {
  try {
    const playbackInfo = await reloadPlaybackInfo();
    if (playbackInfo.videoAssetId === playingAssetId) {
      return { kind: 'sameAsset', playbackInfo };
    }
    return { kind: 'newAsset', playbackInfo };
  } catch (failure) {
    if (failure instanceof AuthenticationSupersededError) {
      return { kind: 'superseded' };
    }
    if (failure instanceof ApiRequestError && (failure.status === 404 || failure.status === 409)) {
      return { kind: 'unavailable' };
    }
    return { kind: 'failed' };
  }
}

/**
 * Where a replacement asset starts: the current position while it lies inside the new duration, otherwise
 * the server's resume position, which ADR-011 D11 normalizes for a shorter replacement.
 */
function startOnReplacement(position: number, playbackInfo: PlaybackInfo): number {
  const duration = playbackInfo.durationSeconds;
  if (!Number.isFinite(position) || position < 0 || (duration !== null && position >= duration)) {
    return playbackInfo.resumeSeconds;
  }
  return position;
}

/** hls.js load errors that carry the HTTP status of a playlist or fragment request. */
const LOAD_ERRORS = new Set<string>([
  Hls.ErrorDetails.MANIFEST_LOAD_ERROR,
  Hls.ErrorDetails.LEVEL_LOAD_ERROR,
  Hls.ErrorDetails.AUDIO_TRACK_LOAD_ERROR,
  Hls.ErrorDetails.SUBTITLE_LOAD_ERROR,
  Hls.ErrorDetails.FRAG_LOAD_ERROR
]);

export function createHlsConfig(authentication: HlsAuthentication, startSeconds: number): Partial<HlsConfig> {
  // One loader per playlist or fragment load carries that load's D2 budget (ADR-011 2026-11-22 addendum).
  const AuthenticatedLoader = authenticatedLoaderClass(authentication);
  return {
    // -1 is the hls.js default: a VOD playlist starts at its beginning.
    startPosition: startSeconds > 0 ? startSeconds : -1,
    // Like the hls.js default XHR loader, it serves every loader context; its typings name one per option.
    pLoader: AuthenticatedLoader as unknown as PlaylistLoaderConstructor,
    fLoader: AuthenticatedLoader as unknown as FragmentLoaderConstructor
  };
}

function isIncompatibleMedia(data: ErrorData): boolean {
  return data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR
    || data.details === Hls.ErrorDetails.BUFFER_INCOMPATIBLE_CODECS_ERROR
    || data.details === Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR;
}

function statusForAuthenticationFailure(failure: HlsAuthenticationFailure): PlayerStatus {
  if (failure === 'sessionEnded') {
    return 'sessionEnded';
  }
  if (failure === 'superseded') {
    return 'accountChanged';
  }
  return 'networkError';
}
