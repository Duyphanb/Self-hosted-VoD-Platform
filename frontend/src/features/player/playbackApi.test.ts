import { describe, expect, it } from 'vitest';
import { decodePlaybackInfo } from './playbackApi';

const MOVIE_ID = '0b9a7c55-6f0e-4b3a-9d1c-2e4f6a8b0c1d';
const ASSET_ID = '5f1e2d3c-4b5a-4968-8776-655443322110';
const OTHER_ASSET_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

describe('decodePlaybackInfo', () => {
  it('accepts the playback info of the API contract', () => {
    expect(decodePlaybackInfo(playback())).toEqual({
      vietsub: { mode: 'HARD', revision: '1', tracks: [] },
      episodeId: MOVIE_ID,
      titleId: MOVIE_ID,
      videoAssetId: ASSET_ID,
      attempt: '1', markerRevision: '0',
      hlsManifestUrl: `/hls/video-assets/${ASSET_ID}/master.m3u8`,
      resumeSeconds: 754,
      activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      progressGeneration: 0,
      nextEpisode: null, nextEpisodeUnavailable: false,
      durationSeconds: 3600
    });
  });

  it('reads a missing resume position as 0 and a missing duration as unknown', () => {
    const { resumeSeconds: _resume, durationSeconds: _duration, ...withoutOptionalFields } = playback();

    expect(decodePlaybackInfo(withoutOptionalFields)).toMatchObject({ resumeSeconds: 0, durationSeconds: null });
  });

  it.each([
    ['another origin', `https://media.example.net/hls/video-assets/${ASSET_ID}/master.m3u8`],
    ['a protocol-relative URL', `//media.example.net/hls/video-assets/${ASSET_ID}/master.m3u8`],
    ['another path', `/api/v1/titles/${MOVIE_ID}`],
    ['the playlist of another asset', `/hls/video-assets/${OTHER_ASSET_ID}/master.m3u8`]
  ])('rejects a manifest URL on %s, so the bearer token never leaves the HLS proxy', (_name, hlsManifestUrl) => {
    expect(decodePlaybackInfo({ ...playback(), hlsManifestUrl })).toBeNull();
  });

  it.each([
    ['missing attempt', { attempt: undefined }],
    ['missing marker revision', { markerRevision: undefined }],
    ['imprecise marker revision', { markerRevision: 1 }],
    ['divergent revision', { markerRevision: '2', markers: { revision: '1', chapters: [] } }],
    ['draft leakage', { markerRevision: '2', markers: { revision: '2', chapters: [], draft: {} } }],
    ['invalid range', { markerRevision: '2', markers: {
      revision: '2', chapters: [], ending: { startMs: 5, endMs: 5 }
    } }],
    ['missing successor flag', { nextEpisodeUnavailable: undefined }],
    ['missing successor', { nextEpisode: undefined }],
    ['an unavailable successor with an ID', { nextEpisodeUnavailable: true,
      nextEpisode: { episodeId: OTHER_ASSET_ID, displayLabel: '2' } }],
    ['a self reference', { nextEpisode: { episodeId: MOVIE_ID, displayLabel: '1' } }],
    ['a negative resume position', { resumeSeconds: -1 }],
    ['a fractional resume position', { resumeSeconds: 1.5 }],
    ['a missing activation generation', { activationGeneration: undefined }],
    ['a missing timeline', { timelineId: undefined }],
    ['a missing progress generation', { progressGeneration: undefined }],
    ['a negative progress generation', { progressGeneration: -1 }],
    ['a fractional progress generation', { progressGeneration: 0.5 }],
    ['a string progress generation', { progressGeneration: '0' }],
    ['a movie ID that is not a UUID', { episodeId: 'movie-1' }]
  ])('rejects %s', (_name, override) => {
    expect(decodePlaybackInfo({ ...playback(), ...override })).toBeNull();
  });
});

function playback() {
  return {
    episodeId: MOVIE_ID,
    titleId: MOVIE_ID,
    videoAssetId: ASSET_ID,
    status: 'READY',
    vietsubMode: 'HARD', vietsubRevision: '1', subtitles: [],
    attempt: '1', markerRevision: '0',
    hlsManifestUrl: `/hls/video-assets/${ASSET_ID}/master.m3u8`,
    resumeSeconds: 754,
    activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
    progressGeneration: 0,
    nextEpisode: null, nextEpisodeUnavailable: false,
    durationSeconds: 3600
  };
}
