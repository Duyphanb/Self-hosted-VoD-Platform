import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../../../components/Button';
import { ApiRequestError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { vietnameseStrings } from '../../../strings/vi';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { movieKeys, type MovieDetail } from '../moviesApi';
import { ProtectedImage } from './ProtectedImage';

const copy = vietnameseStrings.titleArtwork;
const states = ['STAGING', 'QUEUED', 'PROCESSING', 'SUCCEEDED', 'FAILED'] as const;
type State = typeof states[number];
type Kind = 'poster' | 'backdrop';

function snapshot(raw: unknown, path: string): State {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid job');
  const job = raw as Record<string, unknown>;
  const state = states.find(value => value === job.status);
  if (!state || !isCanonicalUuid(job.jobId) || job.statusPath !== path) throw new Error('Invalid job');
  return state;
}

function jobMessage(raw: unknown, state: State) {
  if (state !== 'FAILED') return copy[state];
  switch ((raw as Record<string, unknown>).failureCode) {
    case 'IMAGE_REJECTED': return copy.invalid;
    case 'TITLE_ARCHIVED': return copy.archived;
    case 'INSUFFICIENT_DISK': return copy.disk;
    case 'UPLOAD_INTERRUPTED':
    case 'IMAGE_PROCESSING_INTERRUPTED': return copy.interrupted;
    default: return copy.FAILED;
  }
}

function savedKey(slot: string, skipped?: Set<string>) {
  try {
    // Separate records prevent a losing 409 in another tab from erasing a lost 202.
    const prefix = slot + ':';
    for (let index = 0; index < localStorage.length; index++) {
      const name = localStorage.key(index);
      if (!name?.startsWith(prefix)) continue;
      const key = name.slice(prefix.length);
      if (isCanonicalUuid(key) && !skipped?.has(key)) return key;
    }
    return null;
  } catch {
    return null;
  }
}

function forget(slot: string, key: string) {
  try {
    localStorage.removeItem(slot + ':' + key);
  } catch {
    // The active page still has its lookup reference.
  }
}

function remember(slot: string, key: string) {
  try {
    localStorage.setItem(slot + ':' + key, key);
  } catch {
    // The active page still has its lookup reference.
  }
}

export function TitleArtwork({ movie }: { movie: MovieDetail }) {
  const { user, generation } = useAuth();
  if (!user) return null;
  return <section className="grid min-w-0 gap-4" aria-labelledby="title-artwork">
    <h2 className="text-xl font-semibold" id="title-artwork">{copy.heading}</h2>
    <p className="text-text-muted">{movie.status === 'ARCHIVED' ? copy.archived : copy.accepts}</p>
    <div className="grid min-w-0 gap-6 md:grid-cols-[1fr_2fr]">
      {(['poster', 'backdrop'] as const).map(kind => {
        const slot = `title-image:${user.id}:${movie.id}:${kind}`;
        return <ArtworkSlot key={slot + generation} slot={slot} movie={movie} kind={kind} />;
      })}
    </div>
  </section>;
}

function ArtworkSlot({ movie, kind, slot }: { movie: MovieDetail; kind: Kind; slot: string }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [key, setKey] = useState(() => savedKey(slot));
  const [file, setFile] = useState<File>();
  const [previewId, setPreview] = useState<string>();
  const preview = previewId ? `blob:${window.location.origin}/${previewId}` : undefined;
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [retry, setRetry] = useState(false);
  const selection = useRef(0);
  const missing = useRef(new Set<string>());
  const upload = useRef<AbortController>();
  const poster = kind === 'poster';
  const current = poster ? movie.posterImage : movie.backdropImage;
  const path = `/admin/titles/${movie.id}/images/${kind}`;
  const busy = sending || Boolean(key && !retry && !uncertain);

  useEffect(() => () => {
    selection.current++;
    upload.current?.abort();
  }, []);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  useEffect(() => {
    if (!key || sending || retry || uncertain) return;
    const controller = new AbortController();
    const statusPath = path + '/jobs/by-request/' + key;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const raw = await client.request<unknown>(statusPath, { authenticated: true, signal: controller.signal });
        if (controller.signal.aborted) return;
        const state = snapshot(raw, statusPath);
        setMessage(jobMessage(raw, state));
        if (state === 'SUCCEEDED' || state === 'FAILED') {
          setFile(undefined);
          setPreview(undefined);
          forget(slot, key);
          setKey(savedKey(slot, missing.current));
          if (state === 'SUCCEEDED') void queries.invalidateQueries({ queryKey: movieKeys.adminDetail(movie.id) });
        } else {
          timer = setTimeout(poll, 2000);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiRequestError && error.status === 404) {
          // An absent request from another tab must not hide an accepted job.
          // Keep its reference for the next visit, but never retry its key with a different file.
          missing.current.add(key);
          const next = savedKey(slot, missing.current);
          if (next) {
            setFile(undefined);
            setPreview(undefined);
            setKey(next);
          } else {
            setMessage(copy.missing);
            setRetry(true);
          }
        } else {
          setMessage(copy.uncertain);
          setUncertain(true);
        }
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, key, movie.id, path, queries, retry, sending, slot, uncertain]);

  async function select(next: File) {
    const attempt = ++selection.current;
    // A 404 can precede another tab's STAGING commit. Only its terminal result retires that reference.
    setFile(undefined);
    setPreview(undefined);
    setRetry(false);
    setKey(null);
    setMessage('');
    if (next.size < 1 || next.size > 8388608 || !['image/jpeg', 'image/png', 'image/webp'].includes(next.type)) {
      setMessage(copy.invalid);
      return;
    }
    const url = URL.createObjectURL(next);
    const image = new Image();
    let retained = false;
    try {
      // Retain only the opaque identifier of a local browser-created Blob.
      const prefix = `blob:${window.location.origin}/`;
      const blobId = url.slice(prefix.length);
      if (!url.startsWith(prefix) || !isCanonicalUuid(blobId)) {
        setMessage(copy.invalid);
        return;
      }
      image.src = url;
      await image.decode();
      if (selection.current !== attempt) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      if (width > 4096 || height > 4096 || width * height > 12000000
        || width < (poster ? 192 : 320) || height < (poster ? 288 : 180)) {
        setMessage(copy.dimensions);
        return;
      }
      setFile(next);
      retained = true;
      setPreview(blobId);
    } catch {
      if (selection.current === attempt) setMessage(copy.invalid);
    } finally {
      if (!retained) URL.revokeObjectURL(url);
    }
  }

  async function send() {
    if (!file || busy || uncertain || upload.current) return;
    const reference = retry && key ? key : crypto.randomUUID();
    const body = new FormData();
    body.append('file', file);
    const controller = new AbortController();
    upload.current = controller;
    remember(slot, reference);
    setKey(reference);
    setSending(true);
    setRetry(false);
    setMessage(copy.sending);
    try {
      const result = await client.upload(path, body, { idempotencyKey: reference, signal: controller.signal });
      const state = snapshot(result.payload, path + '/jobs/by-request/' + reference);
      setMessage(jobMessage(result.payload, state));
    } catch (error) {
      const refusal = error instanceof ApiRequestError && error.status === 503 && error.apiError?.status === 503
        ? error.apiError.code : null;
      if (refusal === 'UPLOAD_CAPACITY_UNAVAILABLE' || refusal === 'AUTH_STATE_UNAVAILABLE') {
        forget(slot, reference);
        setMessage(copy.refused);
        setRetry(true);
      } else if (error instanceof ApiRequestError && [400, 403, 404, 409, 413, 415].includes(error.status)) {
        forget(slot, reference);
        setMessage(error.status === 403 ? copy.denied : error.status === 409 ? copy.conflict : copy.invalid);
        if (error.status === 409) missing.current.clear();
        setKey(error.status === 409 ? savedKey(slot) : null);
        setFile(undefined);
        setPreview(undefined);
      } else {
        setMessage(copy.uncertain);
        setUncertain(true);
      }
    } finally {
      upload.current = undefined;
      setSending(false);
    }
  }

  return <fieldset className="grid min-w-0 content-start gap-3">
    <legend className="mb-2 font-semibold">{copy[kind]}</legend>
    <div className={`relative w-full overflow-hidden rounded-lg bg-[#101010] ${poster
      ? 'aspect-[2/3] max-w-56' : 'aspect-video max-w-xl'}`}>
      {preview ? <img className="h-full w-full object-cover" src={preview} alt={copy.preview} />
        : current ? <ProtectedImage art={current} /> : null}
    </div>
    <p className="text-metadata text-text-muted">{poster ? copy.posterHint : copy.backdropHint}</p>
    {movie.status !== 'ARCHIVED' && <>
      <label className="grid min-w-0 gap-2">{file ? copy.replace : copy.choose}
        <input type="file" className="w-full min-w-0" accept="image/jpeg,image/png,image/webp"
          disabled={busy || uncertain} onChange={event => {
            const next = event.target.files?.[0];
            event.target.value = '';
            if (next) void select(next);
          }} />
      </label>
      <div><Button disabled={!file || busy || uncertain} onClick={() => void send()}>
        {retry ? copy.retry : copy.send}
      </Button></div>
    </>}
    {uncertain && <div><Button variant="secondary" onClick={() => setUncertain(false)}>{copy.check}</Button></div>}
    <p role="status">{message}</p>
  </fieldset>;
}
