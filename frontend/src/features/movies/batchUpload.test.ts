import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiRequestError, UploadTransportError } from '../../lib/api/client';
import { batchText as t } from '../../strings/batch';
import { studio } from '../../strings/encodingStudio';
import { initialBasis, evaluate, plan, sameTarget, suggest } from './batchPlan';
import { pendingReplacements, sendBatch, type Transfer } from './batchUpload';
import type { AdminEpisode } from './catalogAdminApi';
import { applyControl, type QueueItem } from './encodingQueue';
import { checkVideoFile } from './videoUpload';

const id = (n: number) => '70000000-0000-4000-b000-' + String(n).padStart(12, '0');
const title = { id: id(100), title: 'Mùa ba', slug: 'mua-ba', partLabel: 'Phần 2' };
const episode = (n: number): AdminEpisode => ({ version: '1', id: id(n), titleId: title.id, ordinal: n, displayLabel: String(n),
  uploadTargetRevision: String(n).padStart(64, '0'),
  name: null, synopsis: null, status: 'DRAFT', currentReadyAssetId: null, videoStatus: null });
const episodes = Array.from({ length: 35 }, (_, i) => episode(i + 1));
const files = (...names: string[]) => names.map(name => new File(['fixture'], name + '.mp4'));
const targets = episodes.map(row => ({ file: files('E' + row.ordinal)[0], episode: row }));
const identity = { userId: id(200), generation: 1, accessToken: 'synthetic' };
const fixture = () => {
  const request = vi.fn();
  const upload = vi.fn();
  const client = { request, upload, getAuthenticationSnapshot: () => identity } as unknown as ApiClient;
  request.mockImplementation(async (path: string) => {
    if (path.startsWith('/admin/titles/')) return { ...title, version: '1', contentType: 'TV_SEASON',
      status: 'DRAFT',
      releaseYear: 2026, genres: [], description: 'Phim thử', people: [], posterUrl: null, maturityRating: null,
      episode: null, expectedEpisodeCount: null, episodeCount: 35, playableEpisodeCount: 0, availability: 'UNAVAILABLE',
      completedPlayableEpisodeCount: 0, franchiseRole: null, libraryStatus: null, playbackProgress: null,
      userRating: null, videoStatus: null };
    if (path.startsWith('/admin/episodes/')) return episodes.find(item => path.endsWith(item.id));
    return { revision: 0, counts: {}, items: [], page: { page: 0, totalElements: 0, totalPages: 0, size: 1 } };
  });
  return { client, request, upload };
};
const receipt = { status: 202, payload: { videoAssetId: id(999), status: 'QUEUED' } };
const run = (client: ApiClient, stopped = () => false) => {
  const rows: Transfer[] = targets.map(row => ({ ...row, phase: 'queued' }));
  return sendBatch(client, title, targets, new AbortController().signal, stopped,
    (index, update) => Object.assign(rows[index], update)).then(done => ({ rows, done }));
};

describe('one explicit title and numbering basis', () => {
  it('maps verified season offsets only and refuses special, resolution, range and date guesses', () => {
    const input = files('S3E13', 'S03E25', 'S2E13', '1080p', 'SP1', '2026-03-01', '1-2', '13');
    const result = suggest(input, [...episodes, { ...episode(40), displayLabel: 'SP1' }],
      { mode: 'whole', season: '3', first: '13' });
    expect(result.map(row => row.episodeId)).toEqual([id(1), id(13), '', '', '', '', '', '']);
    expect(suggest(input, episodes, initialBasis).map(row => row.episodeId)).toEqual([
      '', '', '', '', '', '', '', id(13)
    ]);
  });
  it('keeps both duplicates unresolved and sends only the confirmed subset in episode order', () => {
    const input = files('2', 'E2', '3', '01', '4', '5', '6', '7', '8', '9');
    const matches = suggest(input, episodes, initialBasis).map(row => ({ ...row, selected: true }));
    const rows = evaluate(matches, title, episodes);
    expect(rows.slice(0, 2).map(row => row.issue)).toEqual([t.duplicate, t.duplicate]);
    expect(plan(rows).map(row => row.episode.ordinal)).toEqual([1, 3, 4, 5, 6, 7, 8, 9]);
    matches[1].excluded = true;
    matches[2].selected = false;
    expect(plan(evaluate(matches, title, episodes)).map(row => row.episode.ordinal)).toEqual([1, 2, 4, 5, 6, 7, 8, 9]);
  });
  it('pins independent parts of 13, 10, 12 and never infers labels from ordinal', () => {
    for (const [i, count] of [13, 10, 12].entries()) {
      const part = { ...title, id: id(101 + i) };
      const list = episodes.slice(0, count).map(e => ({ ...e, titleId: part.id }));
      const matches = suggest(targets.slice(0, count).map(r => r.file), list, initialBasis);
      expect(plan(evaluate(matches, part, list))).toHaveLength(0);
      const selected = matches.map(row => ({ ...row, selected: true }));
      expect(plan(evaluate(selected, part, list))).toHaveLength(count);
      expect(plan(evaluate(selected, title, list))).toHaveLength(0);
    }
    expect(suggest(files('01'), [{ ...episode(1), displayLabel: null }], initialBasis)[0].episodeId).toBe('');
  });
  it('preserves the file bound separately from the whole multipart envelope', () => {
    for (const size of [2_000_000_000, 2 ** 31 - 1, 2 ** 31, 2 ** 31 + 1]) {
      const file = files('01')[0];
      Object.defineProperty(file, 'size', { value: size });
      expect(checkVideoFile(file).valid).toBe(size <= 2 ** 31);
    }
  });
  it('refuses changed identity, order, release or replacement', () => {
    for (const patch of [{ uploadTargetRevision: 'f'.repeat(64) }, { uploadTargetRevision: 'invalid' },
      { id: id(2) }, { titleId: id(101) }, { displayLabel: '2' }, { ordinal: 2 },
      { status: 'PUBLISHED' as const }, { currentReadyAssetId: id(2) }, { videoStatus: 'PROCESSING' }]) {
      expect(sameTarget(episode(1), { ...episode(1), ...patch })).toBe(false);
    }
  });
});

describe('SPA batch coordinator', () => {
  it('isolates busy replacements hidden behind a READY projection before review', async () => {
    const { client, request } = fixture();
    const list = [{ ...episode(1), currentReadyAssetId: id(90) }, episode(2)];
    request.mockImplementation(async (path: string) => ({
      revision: 0, counts: {}, page: { totalPages: 1 }, items: path.includes('status=QUEUED')
        ? [{ id: id(91), titleId: title.id, episodeId: id(1), status: 'QUEUED', reasons: [] }] : []
    }));
    const busy = await pendingReplacements(client, title.id, list, new AbortController().signal);
    const matches = suggest(files('1', '2'), list, initialBasis).map(row => ({ ...row, selected: true }));
    const reviewed = evaluate(matches, title, list, busy);
    expect(reviewed[0].issue).toBe(t.busy);
    expect(plan(reviewed).map(row => row.episode.id)).toEqual([id(2)]);
  });

  it('sends 35 serial bodies only after the preceding receipt and never waits for encoding', async () => {
    const { client, upload } = fixture();
    let active = 0;
    upload.mockImplementation(async () => {
      expect(++active).toBe(1);
      await Promise.resolve();
      active--;
      return receipt;
    });
    const result = await run(client);
    expect(result.rows[0].detail).toBeUndefined();
    expect(result.done).toBe(true);
    expect(upload.mock.calls.map(([path]) => path)).toEqual(episodes.map(row => '/admin/episodes/' + row.id + '/video'));
    expect(upload.mock.calls.map(([, , options]) => options.videoTargetRevision))
      .toEqual(episodes.map(row => row.uploadTargetRevision));
    expect(result.rows.every(row => row.phase === 'accepted')).toBe(true);
  });
  it('stopping allows the active file to settle and never sends the next', async () => {
    const { client, upload } = fixture();
    let stop = false;
    upload.mockImplementation(async () => {
      stop = true;
      return receipt;
    });
    const { rows, done } = await run(client, () => stop);
    expect(done).toBe(false);
    expect(rows[0].phase).toBe('accepted');
    expect(rows[1].phase).toBe('queued');
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it.each([
    [502, 'UPSTREAM_UNAVAILABLE', 'unknown'], [503, 'UPSTREAM_UNAVAILABLE', 'unknown'],
    [504, 'UPSTREAM_TIMEOUT', 'unknown'], [500, 'UPLOAD_OUTCOME_UNKNOWN', 'unknown'],
    [500, 'INTERNAL_ERROR', 'unknown'], [500, 'UPLOAD_DATABASE_ERROR', 'failed'],
    [503, 'UPLOAD_STORAGE_UNAVAILABLE', 'failed'], [503, 'AUTH_STATE_UNAVAILABLE', 'failed'],
    [403, 'FORBIDDEN', 'failed'], [401, 'UNAUTHORIZED', 'failed'], [404, 'EPISODE_NOT_FOUND', 'failed'],
    [409, 'VIDEO_TARGET_CHANGED', 'failed'],
    [409, 'VIDEO_DRAFT_REQUIRED', 'failed'], [413, 'PAYLOAD_TOO_LARGE', 'failed'], [0, '', 'unknown']
  ] as const)('stops on %i %s', async (status, code, expected) => {
    const { client, upload } = fixture();
    upload.mockRejectedValue(status ? new ApiRequestError(status, {
      code, status, message: 'fixture', requestId: 'request-1', timestamp: '2026-01-01T00:00:00Z'
    }) : new UploadTransportError('network', true));
    const { rows } = await run(client);
    expect(rows[0].phase).toBe(expected);
    if (status) expect(rows[0].requestId).toBe('request-1');
    if (code === 'VIDEO_TARGET_CHANGED') expect(rows[0].detail).toBe(studio.changed);
    if (status === 413) expect(rows[0].reselect).toBe(true);
    expect(rows[1].phase).toBe('queued');
    expect(upload).toHaveBeenCalledTimes(1);
  });
});

describe('independent manual retries', () => {
  const items = [1, 2, 3].map(n => ({ id: id(n), status: 'FAILED', newest: true, jobId: id(10 + n),
    retryEligible: true, draftRequired: false, superseded: false } as QueueItem));
  it('keeps the draft requirement visible and continues with the next confirmed asset', async () => {
    const { request, client } = fixture();
    request.mockRejectedValueOnce(new ApiRequestError(409, {
      code: 'VIDEO_DRAFT_REQUIRED', status: 409, message: 'fixture', requestId: 'request-2', timestamp: '2026-01-01T00:00:00Z'
    })).mockResolvedValueOnce({ videoAssetId: id(2), status: 'QUEUED' });
    const results = await applyControl(client, { kind: 'retry', items: items.slice(0, 2) }, new AbortController().signal);
    expect(results[0]).toMatchObject({ item: items[0], outcome: 'DRAFT_REQUIRED', requestId: 'request-2' });
    expect(results[1]).toMatchObject({ item: items[1], outcome: 'ACCEPTED' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    [409, 'CONFLICT'], [404, 'MISSING'], [401, 'AUTH'], [403, 'AUTH'], [503, 'UNKNOWN'], [0, 'UNKNOWN']
  ] as const)('keeps prior 202 and handles %i without replay', async (status, outcome) => {
    const { request, client } = fixture();
    request.mockResolvedValueOnce({ videoAssetId: id(1), status: 'QUEUED' })
      .mockRejectedValueOnce(status ? new ApiRequestError(status, null) : new TypeError())
      .mockResolvedValueOnce({ videoAssetId: id(3), status: 'QUEUED' });
    const results = await applyControl(client, { kind: 'retry', items: [
      items[0], { ...items[1], newest: false }, items[1], items[2]
    ] }, new AbortController().signal);
    expect(results.map(row => row.outcome)).toEqual([
      'ACCEPTED', 'UNSENT', outcome, [404, 409].includes(status) ? 'ACCEPTED' : 'UNSENT'
    ]);
    expect(request.mock.calls[0]).toEqual(['/admin/video-assets/' + id(1) + '/retry',
      expect.objectContaining({ method: 'POST', singleAttempt: true, expectedStatus: 202 })]);
    expect(request).toHaveBeenCalledTimes([404, 409].includes(status) ? 3 : 2);
  });
});
