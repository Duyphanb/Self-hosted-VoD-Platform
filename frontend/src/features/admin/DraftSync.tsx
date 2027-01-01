import { ForbiddenPage } from '../../pages/AccessPages';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ApiRequestError, AuthenticationSupersededError } from '../../lib/api/client';
import { revisionText as t } from '../../strings/revision';
import { useApiClient } from '../auth/AuthContext';
import { DraftAccess, DraftContext } from './drafts';
import { DraftGuard } from './DraftGuard';
import { revision, uncertain } from './revisions';
import { Discard } from './RevisionReview';

type RecordOf<T> = { version: string; payload: T | null; savedAt: string | null };
type Phase = 'checking' | 'ready' | 'saving' | 'offline' | 'restore' | 'conflict' | 'unknown' | 'locked';
type Options<T> = {
  slot: string;
  value: T;
  dirty: boolean;
  restore: (value: T) => void;
  checkRestore?: (value: T, signal: AbortSignal) => Promise<T>;
  keepLocal?: () => void;
  reset: () => void;
};

function checked<T>(row: RecordOf<T>) {
  revision(row.version);
  if (row.payload === null ? row.savedAt !== null
    : !row.payload || typeof row.payload !== 'object' || !row.savedAt || !Number.isFinite(Date.parse(row.savedAt))) {
    throw new Error('Invalid editor draft');
  }
  return row;
}

// JSONB does not preserve object key order. A resume alone must not submit another PUT.
function encode(value: unknown) {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
}

// Only the last acknowledged version may be written or cleared. Never place private drafts in the query cache.
export function useDraftSync<T>({ slot, value, dirty, restore, reset, keepLocal, checkRestore }: Options<T>) {
  const api = useApiClient();
  const drafts = useContext(DraftContext);
  const denied = useContext(DraftAccess);
  const enabled = !!drafts && !denied;
  const url = '/admin/editor-drafts?slot=' + encodeURIComponent(slot);
  const encoded = encode(value);
  const [phase, setPhase] = useState<Phase>(enabled ? 'checking' : 'ready');
  const [remote, setRemote] = useState<RecordOf<T>>();
  const [notice, setNotice] = useState('');
  const [resumeFailed, setResumeFailed] = useState(false);
  const [paused, pause] = useState(false);
  const [ack, setAck] = useState('');
  // A 413 rejects one snapshot. The user may already have shortened it while the PUT was in flight.
  const [rejected, setRejected] = useState<string>();
  const tooLarge = rejected === encoded;
  const [force, setForce] = useState(false);
  const dirtyNow = useRef(dirty);
  const last = useRef<RecordOf<T>>();
  const current = useRef<Phase>(phase);
  const stopped = useRef(false);
  const running = useRef<Promise<void>>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const session = useRef<AbortController>();
  const verified = useRef(false);
  // A response to an older mutation must never satisfy a newer access check.
  const [access, setAccess] = useState<'checking' | 'locked'>();
  const accessCycle = useRef(0);
  const writeAccess = useRef<Promise<void>>();
  const cycle = useRef(0);
  // A failed read after an uncertain mutation must not turn a later reconnect into a silent retry.
  const reconcile = useRef<'unknown' | 'conflict'>();
  const transition = useCallback((next: Phase) => {
    if (next === 'locked') verified.current = false;
    current.current = next;
    setPhase(next);
  }, []);
  useLayoutEffect(() => {
    dirtyNow.current = dirty;
  }, [dirty]);

  const read = useCallback(async (after?: 'unknown' | 'conflict') => {
    const signal = session.current?.signal;
    if (!enabled || !signal || signal.aborted) return;
    if (after) reconcile.current = after;
    setResumeFailed(false);
    const check = ++cycle.current;
    clearTimeout(timer.current);
    transition('checking');
    try {
      const row = checked(await api.request<RecordOf<T>>(url, { authenticated: true, signal, cache: 'no-store' }));
      if (signal.aborted || cycle.current !== check) return;
      const previous = last.current;
      setRemote(row);
      verified.current = true;
      if (reconcile.current) transition(reconcile.current);
      else if (previous && previous.version !== row.version) transition('conflict');
      // A kept SPA draft has no proof it was edited after a remote deletion. Never adopt
      // a tombstone as its write version until the user explicitly keeps the local copy.
      else if (!previous && dirtyNow.current && (row.version !== '0' || row.payload)) transition('conflict');
      else if (!previous && row.payload) transition('restore');
      else {
        last.current = row;
        transition('ready');
      }
    } catch (error) {
      if (signal.aborted || cycle.current !== check) return;
      if (error instanceof ApiRequestError || error instanceof AuthenticationSupersededError || !verified.current) {
        transition('locked');
      } else transition('offline');
    }
  }, [api, enabled, transition, url]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    session.current = controller;
    const checkAccess = async () => {
      const { signal } = controller;
      if (signal.aborted) return;
      const check = ++accessCycle.current;
      if (running.current || stopped.current) {
        verified.current = false;
        setAccess('checking');
        // Coalesce events while waiting for autosave, so the GET observes its committed version.
        await running.current;
        if (signal.aborted || check !== accessCycle.current) return;
      }
      if (stopped.current) {
        // Preserve the version pinned by an explicit save or discard. Check authority only.
        try {
          checked(await api.request<RecordOf<T>>(url, { authenticated: true, signal, cache: 'no-store' }));
          if (!signal.aborted && check === accessCycle.current) {
            verified.current = true;
            setAccess(undefined);
          }
        } catch {
          if (!signal.aborted && check === accessCycle.current) {
            verified.current = false;
            setAccess('locked');
          }
        }
        return;
      }
      setAccess(undefined);
      const previous = current.current;
      await read(previous === 'unknown' || previous === 'conflict' ? previous : undefined);
    };
    const verify = () => {
      writeAccess.current = checkAccess();
    };
    verify();
    window.addEventListener('focus', verify);
    window.addEventListener('online', verify);
    return () => {
      controller.abort();
      clearTimeout(timer.current);
      window.removeEventListener('focus', verify);
      window.removeEventListener('online', verify);
    };
  }, [api, enabled, read, url]);

  const put = useCallback(async (text: string, seen: RecordOf<T>, signal: AbortSignal, source = text) => {
    transition('saving');
    try {
      const saved = checked(await api.request<RecordOf<T>>(url, {
        authenticated: true, method: 'PUT', signal, singleAttempt: true, expectedStatus: 200, cache: 'no-store',
        json: { expectedVersion: seen.version, payload: JSON.parse(text) }
      }));
      if (signal.aborted) return;
      if (!saved.payload) throw new Error('Missing draft payload');
      last.current = saved;
      setRemote(saved);
      setRejected(undefined);
      setAck(text);
      setForce(false);
      transition('ready');
      return true;
    } catch (error) {
      if (signal.aborted || error instanceof AuthenticationSupersededError) return;
      if (error instanceof ApiRequestError && error.status === 413) {
        setRejected(source);
        transition('ready');
      } else if (error instanceof ApiRequestError && [401, 403, 503].includes(error.status)) transition('locked');
      else if (error instanceof ApiRequestError && error.status === 409) await read('conflict');
      else if (uncertain(error)) await read('unknown');
      else transition('offline');
    }
    return false;
  }, [api, read, transition, url]);

  const pending = enabled && !!value && (dirty || force || (!!remote?.payload && !!ack)) && encoded !== ack;
  useEffect(() => {
    if (!pending || paused || access || phase !== 'ready' || notice || tooLarge) return;
    timer.current = setTimeout(() => {
      const signal = session.current?.signal;
      const seen = last.current;
      if (!signal || signal.aborted || !seen || stopped.current || running.current || current.current !== 'ready') return;
      running.current = put(encoded, seen, signal).then(() => undefined).finally(() => {
        running.current = undefined;
      });
    }, 800);
    return () => clearTimeout(timer.current);
  }, [access, encoded, notice, paused, pending, phase, put, tooLarge]);

  async function canWrite() {
    // Focus may change more than once before a pending Save can proceed.
    let latest;
    do {
      latest = writeAccess.current;
      await latest;
    } while (latest !== writeAccess.current);
    return verified.current && !session.current?.signal.aborted && current.current === 'ready';
  }

  // Freeze scheduling before the official mutation or discard. Drain the one in-flight PUT first.
  async function freeze() {
    if (!enabled) return true;
    if (stopped.current) return false;
    stopped.current = true;
    pause(true);
    clearTimeout(timer.current);
    await running.current;
    if (!last.current || !await canWrite()) {
      resume();
      return false;
    }
    return true;
  }
  // Persist the exact intent before a write can commit. A reload can interrupt even the first move,
  // before React renders a draft or the debounce expires.
  function prepare(intent = value) {
    return preserve({ ...intent, review: 'unknown' });
  }
  async function preserve(intent: T) {
    if (!enabled) return true;
    if (!await freeze()) return false;
    const signal = session.current?.signal;
    const seen = last.current;
    if (!signal || !seen || signal.aborted || !intent
      || !await put(encode(intent), seen, signal, encoded) || !await canWrite() || signal.aborted) {
      resume();
      return false;
    }
    return true;
  }
  function resume() {
    stopped.current = false;
    pause(false);
  }
  async function remove(official = false, selected?: RecordOf<T>) {
    if (!enabled) return true;
    if (!official && !selected && !await freeze()) return false;
    const signal = session.current?.signal;
    const seen = selected ?? last.current;
    if (!signal || signal.aborted || !seen) return false;
    stopped.current = true;
    pause(true);
    try {
      const deleted = checked(await api.request<RecordOf<T>>(url + '&expectedVersion=' + seen.version, {
        authenticated: true, method: 'DELETE', signal, singleAttempt: true, cache: 'no-store', expectedStatus: 200
      }));
      if (signal.aborted) return false;
      if (deleted.payload !== null) throw new Error('Draft was not cleared');
      reconcile.current = undefined;
      last.current = deleted;
      setRemote(deleted);
      setRejected(undefined);
      setAck('');
      setForce(false);
      setNotice('');
      drafts?.delete(slot);
      transition('ready');
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      setNotice(official ? t.cleanup : t.discardUnknown);
      await read(error instanceof ApiRequestError && error.status === 409 ? 'conflict' : 'unknown');
      return false;
    } finally {
      resume();
    }
  }
  // The page can predate the draft or a competing edit. Verify live preconditions on
  // selection, before exposing the input. A later access check supersedes this result.
  async function selectRemote(row: RecordOf<T>) {
    const signal = session.current?.signal;
    if (!row.payload || !signal || signal.aborted || paused || current.current !== phase) return;
    const check = ++cycle.current;
    const original = row.payload;
    setResumeFailed(false);
    if (checkRestore) transition('checking');
    try {
      const next = checkRestore ? await checkRestore(original, signal) : original;
      if (signal.aborted || cycle.current !== check) return;
      reconcile.current = undefined;
      last.current = row;
      setRejected(undefined);
      setAck(encode(original));
      setForce(false);
      setNotice('');
      restore(next);
      transition('ready');
    } catch (error) {
      if (signal.aborted || cycle.current !== check) return;
      if (error instanceof AuthenticationSupersededError
        || (error instanceof ApiRequestError && [401, 403, 503].includes(error.status))) transition('locked');
      else {
        setResumeFailed(true);
        transition(phase);
      }
    }
  }
  const visiblePhase = access ?? phase;
  const hidden = denied || visiblePhase === 'locked' || visiblePhase === 'checking';
  const choice = phase === 'restore' || phase === 'conflict' || phase === 'unknown';
  const locked = hidden || choice || paused || !!notice;
  const showPanelOnly = hidden || choice || !!notice;
  const limit = slot.startsWith('order/') ? t.orderLimit : t.draftLimit;
  const status = phase === 'saving' ? t.saving : tooLarge ? limit
    : phase === 'offline' || pending ? t.unsynced : remote?.savedAt ? t.saved(remote.savedAt) : '';
  const panel = denied ? <ForbiddenPage /> : !enabled ? null : <div className="grid min-w-0 gap-2 [overflow-wrap:anywhere]">
    {showPanelOnly && dirty && <DraftGuard dirty pending={paused} keep={keepLocal ?? (() => drafts?.set(slot, value))}
      discard={() => {
        // Leaving a conflicted editor discards local input only. Never delete the competing draft.
        drafts?.delete(slot);
      }} />}
    {notice && <p role="alert">{notice}</p>}
    {hidden ? <p role="status">{visiblePhase === 'checking' ? t.loading : t.locked}</p>
      : choice && remote ? <>
        <h2 className="text-lg font-semibold" role="alert">
          {phase === 'restore' ? t.available : phase === 'unknown' ? t.unknown : t.draftConflict}
        </h2>
        <p>{remote.savedAt ? t.saved(remote.savedAt) : t.emptyRemote}</p>
        <div className="flex flex-wrap gap-2">
          {resumeFailed && <p role="alert">{t.loadFailed}</p>}
          {remote.payload && <Button disabled={paused} onClick={() => void selectRemote(remote)}>
            {phase === 'restore' ? t.resume : t.chooseRemote}
          </Button>}
          {phase !== 'restore' && !notice && <Button disabled={paused} onClick={() => {
            reconcile.current = undefined;
            last.current = remote;
            setRejected(undefined);
            setAck('');
            setForce(true);
            transition('ready');
          }}>{t.chooseHere}</Button>}
          {notice || !remote.payload ? <Button disabled={paused} onClick={() => {
            reconcile.current = undefined;
            last.current = remote;
            setRejected(undefined);
            setAck('');
            setForce(false);
            setNotice('');
            drafts?.delete(slot);
            reset();
            // A failed cleanup can leave a newer draft. Require consent before editing over it.
            transition(remote.payload ? 'restore' : 'ready');
          }}>{t.leave}</Button> : <Discard onDiscard={() => {
            if (!paused) void remove(false, remote).then(done => {
              if (done) reset();
            });
          }} />}
        </div>
      </> : status && <p role="status">{status}</p>}
    {['locked', 'offline'].includes(visiblePhase) &&
      <div><Button variant="secondary" disabled={paused} onClick={() => {
        setAccess(undefined);
        void read();
      }}>{t.reload}</Button></div>}
  </div>;
  return { panel, prepare, preserve, resume, remove, hidden: showPanelOnly, locked, pending,
    checkingWrite: !denied && access === 'checking' && paused };
}
