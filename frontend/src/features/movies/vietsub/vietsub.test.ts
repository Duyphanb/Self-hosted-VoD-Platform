import { describe, expect, it } from 'vitest';
import { ApiRequestError, AuthenticationSupersededError, type ApiClient,
  type AuthenticationSnapshot } from '../../../lib/api/client';
import { fitsReviewBody, previewStop, readSnapshot, readTimeline, type Snapshot } from './adminApi';
import type { AdminEpisode } from '../catalogAdminApi';
import { duplicate, matchFile, missingDialogue } from './matching';
import { cueWarnings, reviewEvidence, samplePositions, sameTimeline, shift, withinBounds } from './timing';

const episodes = [3, 4, 5].map(ordinal => ({ id: 'episode-' + ordinal, ordinal })) as AdminEpisode[];

it.each([
  [0, 'unavailable', false, 'media'],
  [401, 'unavailable', true, 'media'],
  [0, 'sessionEnded', true, 401],
  [0, 'superseded', false, 401],
  [401, null, true, 401],
  [403, null, false, 403],
  [404, null, false, 'media'],
  [503, null, false, undefined],
  [503, null, true, 'media']
] as const)('classifies preview status %s, recovery %s and fatal %s', (status, failure, fatal, stop) => {
  expect(previewStop(status, failure, fatal)).toBe(stop);
});

describe('season matching', () => {
  const match = (name: string, season = 2) => matchFile(new File([], name), season, episodes);
  it('holds both releases and a special and leaves a missing E04 in place', () => {
    const rows = ['S02E03.srt', 'cut.S02E03.vtt', 'SP03.srt', '05.vtt'].map(name => match(name));
    expect(rows.map(row => row.episodeId)).toEqual(['episode-3', 'episode-3', '', 'episode-5']);
    expect(rows.map(row => duplicate(row, rows))).toEqual([true, true, false, false]);
    expect(missingDialogue(rows, episodes)).toEqual([4]);
    rows[1].forced = true;
    expect(duplicate(rows[0], rows)).toBe(false);
  });

  it.each(['S03E03', 'S02E03-E04', 'S02E04 S02E03', 'special.S02E03', 'S02E100', 'OVA03',
    'Title_OVA01_S02E03', 'Title_E01-E02_S02E03', 'Title_SP_S02E03', 'Title_01-03_S02E03', 'Title_S01_S02E03'])(
    'requires a human match for %s', name => expect(match(name + '.vtt').episodeId).toBe('')
  );
  it('requires the season first', () => expect(match('03.srt', 0).episodeId).toBe(''));
});

it('counts UTF-8 and JSON escaping against the entire bound review before submitting', () => {
  const binding = { titleId: 't', episodeId: 'e', ordinal: 1, attempt: '1', setRevision: '2', reviewRevision: '3', activationGeneration: '0' };
  const value = { decision: 'REVOKE' as const, scope: 'ASSET' as const, reason: 'Đã kiểm tra "mốc"' };
  const remaining = 1_048_576 - new TextEncoder().encode(JSON.stringify({ ...binding, activationGeneration: undefined, expectedActivationGeneration: '0', ...value })).length;
  const reason = value.reason + 'a'.repeat(remaining);
  expect(fitsReviewBody(binding, { ...value, reason })).toBe(true);
  expect(fitsReviewBody(binding, { ...value, reason: reason + 'a' })).toBe(false);
});

it('keeps both ranges and cue identities when many flags have the same finding', () => {
  const warnings = Array.from({ length: 9998 }, (_, index) => ({
    cue: (index < 4999 ? 'Thoại ' : 'Chữ ') + (2 + index % 4999),
    label: (index < 4999 ? 'Thoại ' : 'Chữ ') + (2 + index % 4999) + ' · lặp câu'
  }));
  const checks = Object.fromEntries(warnings.map(({ label }, i) => [label, {
    startMs: i * 2000, endMs: i * 2000 + 1000, disposition: label + ' · 0 ms · Đã kiểm tra'
  }]));
  const evidence = reviewEvidence(checks, warnings);
  expect(evidence.flagDispositions).toEqual(['#1 · lặp câu · 0 ms · Đã kiểm tra']);
  expect(evidence.samples).toHaveLength(9998);
  expect(evidence.samples[0]).toEqual({ startMs: 0, endMs: 1000, disposition: 'Thoại 2 · #1' });
  expect(evidence.samples[9997].disposition).toBe('Chữ 5000 · #1');
  expect(new TextEncoder().encode(JSON.stringify(evidence)).length).toBeLessThan(1_000_000);
});

it('fits both full layers with a gap and a text finding per cue, even when checked backwards', () => {
  const cues = Array.from({ length: 5000 }, (_, i) => ({
    startMs: i * 3101, endMs: i * 3101 + 100, lines: [['OK']]
  }));
  const warnings = ['Thoại', 'Chữ'].flatMap(layer => cueWarnings(cues).map(({ index, flags, startMs, endMs }) => {
    const cue = layer + ' ' + (index + 1);
    return { cue, label: cue + ' · ' + flags, startMs, endMs };
  }));
  expect(warnings).toHaveLength(19998);
  const checks = Object.fromEntries([...warnings].reverse().map(({ label, startMs, endMs }) => [label, {
    startMs, endMs, disposition: label + ' · 0 ms · OK'
  }]));
  const anchor = { startMs: 100, endMs: 1100, disposition: 'Đầu · 0 ms · OK' };
  const evidence = reviewEvidence({ ...checks, Đầu: anchor }, warnings);
  expect(evidence.flagDispositions).toEqual([
    '#1 · đọc nhanh · 0 ms · OK', '#2 · khoảng trống · 0 ms · OK', '#3 · đọc nhanh, lặp câu · 0 ms · OK'
  ]);
  expect(evidence.samples).toHaveLength(10001);
  expect(evidence.samples[0]).toEqual(anchor);
  expect(evidence.samples[2]).toEqual({ startMs: 100, endMs: 3201, disposition: 'Thoại 2 · #2 | 3101 ms | #3' });
  expect(evidence.samples[5002]).toEqual({ startMs: 100, endMs: 3201, disposition: 'Chữ 2 · #2 | 3101 ms | #3' });
  const binding = { titleId: 't', episodeId: 'e', ordinal: 1, attempt: '1', setRevision: '2', reviewRevision: '3', activationGeneration: '0' };
  expect(fitsReviewBody(binding, {
    ...evidence, checks: [], decision: 'APPROVE', mode: 'SIDECAR', rightsReference: 'Fixture', cutIdentity: 'A',
    qaScope: 'Đã kiểm tra', sourceMethods: ['EXISTING'], aiAttested: false, hardsubConfirmed: false
  })).toBe(true);
});

describe('revision-relative correction', () => {
  const timeline = {
    signs: [{ startMs: 0, endMs: 1000, lines: [['Lối ra']] }],
    dialogue: [{ startMs: 12100, endMs: 13200, lines: [['Xin chào']] }]
  };
  it('checks both ends and compares each layer after the saved inverse', () => {
    const saved = shift(timeline, 500);
    const adjusted = shift(saved, 200);
    expect(adjusted.dialogue[0].startMs).toBe(12800);
    expect(adjusted.signs[0].startMs).toBe(700);
    expect(sameTimeline(shift(adjusted, -200), { signs: saved.signs, dialogue: saved.dialogue })).toBe(true);
    expect(sameTimeline(saved, timeline)).toBe(false);
    expect(withinBounds(shift(timeline, -1), 14000)).toBe(false);
    expect(withinBounds(adjusted, 13899)).toBe(false);
    expect(withinBounds(adjusted, 13900)).toBe(true);
    expect(timeline.dialogue[0].startMs).toBe(12100);
  });
  it('flags repeated text, long gaps and high reading speed', () => {
    expect(cueWarnings([timeline.signs[0], { ...timeline.signs[0], startMs: 9000, endMs: 9010 }]))
      .toEqual([
        { index: 1, flags: 'khoảng trống', startMs: 1000, endMs: 9000 },
        { index: 1, flags: 'đọc nhanh, lặp câu', startMs: 9000, endMs: 9010 }
      ]);
  });
  it('keeps shortcuts inside separate thirds even for one cue or no dialogue', () => {
    expect(samplePositions(timeline.signs, 24000)).toEqual([0, 12000, 21600]);
    expect(samplePositions([], 24000)).toEqual([1200, 12000, 21600]);
    expect(samplePositions([{ ...timeline.signs[0], endMs: 24000 }], 24000)).toEqual([0, 8000, 16000]);
  });
});

describe('parallel Admin reads cannot hide lost access', () => {
  const identity = {} as AuthenticationSnapshot;
  const episode = { currentReadyAssetId: '5f1e2d3c-4b5a-4968-8776-655443322110' } as AdminEpisode;
  const signal = new AbortController().signal;

  it.each([
    ['unavailable first', 503, 403, 403],
    ['denied first', 403, 503, 403],
    ['expired session', 404, 401, 401],
    ['stale asset', 503, 404, 404],
    ['temporary outage only', 503, 503, 503]
  ] as const)('prioritizes the right metadata failure for %s', async (_, early, late, expected) => {
    let rejectLater!: (error: unknown) => void;
    const pending = new Promise<never>((_, reject) => {
      rejectLater = reject;
    });
    const client = { request: (path: string) => {
      if (path.endsWith('/preview')) return Promise.reject(new ApiRequestError(early, null));
      return path.endsWith('/subtitles') ? pending : Promise.resolve({});
    } } as unknown as ApiClient;
    const check = expect(readSnapshot(client, identity, episode, signal)).rejects.toMatchObject({ status: expected });
    await Promise.resolve();
    rejectLater(new ApiRequestError(late, null));
    await check;
  });

  it.each([new ApiRequestError(403, null), new AuthenticationSupersededError()])(
    'propagates %s from the second layer even after invalid dialogue', async denied => {
      const pending = new Promise<never>((_, reject) => setTimeout(() => reject(denied), 0));
      const client = { readBounded: (path: string) =>
        path === 'signs' ? pending : Promise.resolve(new TextEncoder().encode('invalid')) } as unknown as ApiClient;
      const snapshot = { durationSeconds: 30, tracks: [
        { path: 'dialogue', forced: false }, { path: 'signs', forced: true }
      ] } as Snapshot;
      await expect(readTimeline(client, identity, snapshot, signal)).rejects.toBe(denied);
    }
  );
});
