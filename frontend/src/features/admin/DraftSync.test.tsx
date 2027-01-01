import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../lib/api/client';
import { revisionText as t } from '../../strings/revision';
import { DraftContext } from './drafts';
import { useDraftSync } from './DraftSync';
import { useOrder } from './OrderReview';

const api = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useApiClient: () => api }));

const url = '/admin/editor-drafts?slot=editorial%2Fnew';
const when = '2027-01-01T09:04:28.245Z';
const empty = { version: '0', savedAt: null, payload: null };
const row = (version: string, name: string) => ({ version, savedAt: when, payload: { name } });

function Form() {
  const [name, setName] = useState('');
  const sync = useDraftSync({
    slot: 'editorial/new', value: { name }, dirty: !!name, reset: () => setName(''),
    restore: draft => setName(draft.name)
  });
  return <>
    {sync.panel}
    {!sync.hidden && <>
      <input aria-label="Name" value={name} onChange={event => setName(event.target.value)} />
      <button onClick={async () => {
        if (await sync.prepare()) await sync.remove(true);
      }}>Commit</button>
    </>}
  </>;
}

function mount() {
  return render(<DraftContext.Provider value={new Map()}><Form /></DraftContext.Provider>);
}

async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function type(value: string) {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value } });
}

describe('Private Studio draft synchronization', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    api.request.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces typing and serializes a newer value behind the first acknowledgement', async () => {
    let acknowledge!: (value: ReturnType<typeof row>) => void;
    const first = new Promise<ReturnType<typeof row>>(resolve => {
      acknowledge = resolve;
    });
    api.request.mockResolvedValueOnce(empty).mockReturnValueOnce(first).mockResolvedValueOnce(row('2', 'B'));
    mount();
    await advance();
    type('A');
    await advance(799);
    expect(api.request).toHaveBeenCalledTimes(1);
    await advance(1);
    type('B');
    await advance(1000);
    expect(api.request).toHaveBeenCalledTimes(2);
    acknowledge(row('1', 'A'));
    await advance();
    expect(screen.getByText(t.unsynced)).toBeVisible();
    await advance(800);
    expect(api.request).toHaveBeenLastCalledWith(url, expect.objectContaining({
      method: 'PUT', singleAttempt: true, json: { expectedVersion: '1', payload: { name: 'B' } }
    }));
    expect(screen.getByText(t.saved(when))).toBeVisible();
  });

  it('asks before restoring across remounts and discards only the selected revision', async () => {
    api.request.mockResolvedValueOnce(row('4', 'A')).mockResolvedValueOnce(row('5', 'B'))
      .mockResolvedValueOnce({ ...empty, version: '6' });
    const page = mount();
    await advance();
    expect(screen.queryByLabelText('Name')).toBeNull();
    fireEvent.click(screen.getByText(t.resume));
    expect(screen.getByLabelText('Name')).toHaveValue('A');
    page.unmount();
    mount();
    await advance();
    fireEvent.click(screen.getByText(t.discard));
    fireEvent.click(screen.getByText(t.confirmDiscard));
    await advance();
    expect(api.request).toHaveBeenLastCalledWith(url + '&expectedVersion=5',
      expect.objectContaining({ method: 'DELETE', singleAttempt: true }));
    expect(screen.getByLabelText('Name')).toHaveValue('');
  });

  it('preserves the full order before an immediate move even when the labels exceed 1 MiB', async () => {
    const items = Array.from({ length: 3000 }, (_, index) => ({
      id: '00000000-0000-4000-a000-' + String(index).padStart(12, '0'),
      label: t.savedPosition(index * 2 + 1, '界'.repeat(120))
    }));
    const base = { items, orderVersion: '8' };
    const ids = items.map(row => row.id);
    const next = [ids[1], ids[0], ...ids.slice(2)];
    const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
    expect(size({ base, ids: next })).toBeGreaterThan(1024 * 1024);
    const write = vi.fn().mockResolvedValue(undefined);
    api.request.mockResolvedValueOnce(empty).mockImplementationOnce(async (_, options) => {
      if (size(options.json) > 1024 * 1024) throw new ApiRequestError(413, null);
      return { version: '1', savedAt: when, payload: options.json.payload };
    }).mockResolvedValueOnce({ ...empty, version: '2' });
    const { result } = renderHook(() => useOrder('/admin/titles/' + ids[0] + '/episodes',
      async () => base, write), {
      wrapper: ({ children }) => <DraftContext.Provider value={new Map()}>{children}</DraftContext.Provider>
    });
    await advance();
    act(() => result.current.move(base, ids[0], 1));
    await advance();
    const request = api.request.mock.calls[1][1].json;
    expect(size(request)).toBeLessThanOrEqual(1024 * 1024);
    expect(request).toMatchObject({ expectedVersion: '0', payload: { review: 'unknown', base: { orderVersion: '8' } } });
    expect(request.payload.base.items.map((item: { id: string }) => item.id)).toEqual(ids);
    expect(request.payload.base.items[1].label).toBe(t.savedPosition(3, '…'));
    expect(request.payload.ids).toEqual(next);
    expect(write).toHaveBeenCalledExactlyOnceWith(next, '8');
    expect(api.request.mock.calls[2][0]).toContain('expectedVersion=1');
    expect(api.request.mock.calls[2][1].method).toBe('DELETE');
  });

  it('resumes autosave only for edited input after 413, using the last acknowledged version', async () => {
    api.request.mockResolvedValueOnce(empty).mockResolvedValueOnce(row('1', 'First'))
      .mockRejectedValueOnce(new ApiRequestError(413, null)).mockResolvedValueOnce(row('2', 'Short'));
    mount();
    await advance();
    type('First');
    await advance(800);
    type('Too large');
    await advance(800);
    expect(screen.getByText(t.draftLimit)).toBeVisible();
    await advance(2000);
    expect(api.request).toHaveBeenCalledTimes(3);
    type('Short');
    await advance(799);
    expect(api.request).toHaveBeenCalledTimes(3);
    await advance(1);
    expect(api.request).toHaveBeenLastCalledWith(url, expect.objectContaining({
      method: 'PUT', json: { expectedVersion: '1', payload: { name: 'Short' } }
    }));
    expect(screen.getByText(t.saved(when))).toBeVisible();
  });

  it('keeps input typed while the rejected request was in flight', async () => {
    let reject!: (reason: Error) => void;
    const sent = new Promise<never>((_, fail) => {
      reject = fail;
    });
    api.request.mockResolvedValueOnce(empty).mockReturnValueOnce(sent).mockResolvedValueOnce(row('1', 'Short'));
    mount();
    await advance();
    type('Too large');
    await advance(800);
    type('Short');
    reject(new ApiRequestError(413, null));
    await advance();
    await advance(800);
    expect(api.request).toHaveBeenCalledTimes(3);
    expect(screen.getByText(t.saved(when))).toBeVisible();
  });

  it('keeps unsynced text through a network failure and requires reconciliation on reconnect', async () => {
    api.request.mockResolvedValueOnce(empty).mockRejectedValueOnce(new TypeError('offline'))
      .mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(empty);
    mount();
    await advance();
    type('offline draft');
    await advance(800);
    expect(screen.getByText(t.unsynced)).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveValue('offline draft');
    fireEvent(window, new Event('online'));
    await advance(1000);
    expect(screen.getByText(t.unknown)).toBeVisible();
    expect(api.request).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByText(t.chooseHere));
    expect(screen.getByLabelText('Name')).toHaveValue('offline draft');
  });

  it('does not overwrite another device on a 409 or clear its newer revision after commit', async () => {
    api.request.mockResolvedValueOnce(empty).mockRejectedValueOnce(new ApiRequestError(409, null))
      .mockResolvedValueOnce(row('1', 'Other')).mockResolvedValueOnce(row('2', 'Other'))
      .mockRejectedValueOnce(new ApiRequestError(409, null)).mockResolvedValueOnce(row('3', 'Newer'));
    mount();
    await advance();
    type('Mine');
    await advance(800);
    expect(screen.getByText(t.draftConflict)).toBeVisible();
    fireEvent.click(screen.getByText(t.chooseRemote));
    expect(screen.getByLabelText('Name')).toHaveValue('Other');
    fireEvent.click(screen.getByText('Commit'));
    await advance(2000);
    expect(screen.getByText(t.cleanup)).toBeVisible();
    expect(api.request.mock.calls[3][1]).toMatchObject({
      method: 'PUT', json: { expectedVersion: '1', payload: { name: 'Other', review: 'unknown' } }
    });
    expect(api.request.mock.calls[4][0]).toEqual(url + '&expectedVersion=2');
    expect(api.request).toHaveBeenCalledTimes(6);
    fireEvent.click(screen.getByText(t.chooseRemote));
    expect(screen.getByLabelText('Name')).toHaveValue('Newer');
  });

  it.each([403, 503])('does not expose a late acknowledgement when access recheck returns %i', async status => {
    let finish!: (value: ReturnType<typeof row>) => void;
    let deny!: (reason: Error) => void;
    const response = new Promise<ReturnType<typeof row>>(resolve => {
      finish = resolve;
    });
    const check = new Promise<never>((_, reject) => {
      deny = reject;
    });
    api.request.mockResolvedValueOnce(empty).mockReturnValueOnce(response).mockReturnValueOnce(check);
    mount();
    await advance();
    type('Private');
    await advance(800);
    type('Later edit');
    fireEvent(window, new Event('focus'));
    fireEvent(window, new Event('online'));
    expect(screen.queryByLabelText('Name')).toBeNull();
    finish(row('1', 'Private'));
    await advance();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(api.request).toHaveBeenCalledTimes(3);
    expect(api.request.mock.calls[2][0]).toEqual(url);
    expect(api.request.mock.calls[2][1].method).toBeUndefined();
    deny(new ApiRequestError(status, null));
    await advance(2000);
    expect(screen.getByText(t.locked)).toBeVisible();
    expect(screen.queryByText(t.saved(when))).toBeNull();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(api.request).toHaveBeenCalledTimes(3);
  });

  it('syncs newer typing only after a successful recheck following an in-flight PUT', async () => {
    let finish!: (value: ReturnType<typeof row>) => void;
    const response = new Promise<ReturnType<typeof row>>(resolve => {
      finish = resolve;
    });
    api.request.mockResolvedValueOnce(empty).mockReturnValueOnce(response)
      .mockResolvedValueOnce(row('1', 'Private')).mockResolvedValueOnce(row('2', 'Later edit'));
    mount();
    await advance();
    type('Private');
    await advance(800);
    type('Later edit');
    fireEvent(window, new Event('online'));
    finish(row('1', 'Private'));
    await advance();
    expect(screen.getByLabelText('Name')).toHaveValue('Later edit');
    await advance(800);
    expect(api.request).toHaveBeenCalledTimes(4);
    expect(api.request.mock.calls[3][1].json).toEqual({ expectedVersion: '1', payload: { name: 'Later edit' } });
  });

  it('cannot start an official commit if the access check fails during preparation', async () => {
    let finish!: (value: ReturnType<typeof row>) => void;
    const response = new Promise<ReturnType<typeof row>>(resolve => {
      finish = resolve;
    });
    api.request.mockResolvedValueOnce(empty).mockReturnValueOnce(response)
      .mockRejectedValueOnce(new ApiRequestError(503, null)).mockResolvedValueOnce({ ...empty, version: '2' });
    mount();
    await advance();
    type('Private');
    fireEvent.click(screen.getByText('Commit'));
    await advance();
    fireEvent(window, new Event('focus'));
    await advance();
    expect(screen.getByText(t.locked)).toBeVisible();
    finish(row('1', 'Private'));
    await advance(1600);
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(api.request).toHaveBeenCalledTimes(3);
    expect(api.request.mock.calls[2][1].method).toBeUndefined();
  });

  it('hides private content when access cannot be verified again', async () => {
    api.request.mockResolvedValueOnce(row('1', 'Private')).mockRejectedValueOnce(new ApiRequestError(503, null));
    mount();
    await advance();
    fireEvent.click(screen.getByText(t.resume));
    fireEvent(window, new Event('focus'));
    await advance();
    expect(screen.queryByDisplayValue('Private')).toBeNull();
    expect(screen.getByText(t.locked)).toBeVisible();
    api.request.mockRejectedValueOnce(new TypeError('offline'));
    fireEvent(window, new Event('online'));
    await advance();
    expect(screen.queryByDisplayValue('Private')).toBeNull();
    expect(screen.getByText(t.locked)).toBeVisible();
  });

  it('checks an unconfirmed cleanup without resending it or accepting a newer copy implicitly', async () => {
    api.request.mockResolvedValueOnce(row('1', 'Mine')).mockResolvedValueOnce(row('2', 'Mine'))
      .mockRejectedValueOnce(new TypeError('lost reply')).mockResolvedValueOnce(row('3', 'Other'));
    mount();
    await advance();
    fireEvent.click(screen.getByText(t.resume));
    fireEvent.click(screen.getByText('Commit'));
    await advance();
    expect(screen.getByText(t.cleanup)).toBeVisible();
    fireEvent.click(screen.getByText(t.leave));
    await advance(2000);
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(api.request).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByText(t.resume));
    expect(screen.getByLabelText('Name')).toHaveValue('Other');
  });

  it('cancels a queued write and ignores a late acknowledgement when the session ends', async () => {
    let finish!: (value: ReturnType<typeof row>) => void;
    const response = new Promise<ReturnType<typeof row>>(resolve => {
      finish = resolve;
    });
    api.request.mockResolvedValueOnce(empty).mockReturnValueOnce(response).mockResolvedValueOnce(empty);
    const first = mount();
    await advance();
    type('Mine');
    await advance(800);
    type('Later');
    first.unmount();
    expect(api.request.mock.calls[1][1].signal.aborted).toBe(true);
    mount();
    finish(row('1', 'Mine'));
    await advance(1600);
    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(api.request).toHaveBeenCalledTimes(3);
  });
});
