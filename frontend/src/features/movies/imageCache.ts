import { ApiRequestError, type ApiClient, type AuthenticationSnapshot } from '../../lib/api/client';
import type { Grant, Variant } from './artwork';

type Clock = { wall: number; mono: number };
type Failure = 'denied' | 'unavailable';
type Listener = (url: string | null, failure?: Failure) => void;
type Demand = { grant: Grant; size: Variant; consumers: Set<Listener> };
type Entry = Demand & {
  proof?: Clock;
  fetched?: Clock;
  blob?: Blob;
  url?: string;
  pending?: AbortController;
  retries: number;
  retryAt: number;
  used: number;
};

const now = (): Clock => ({ wall: Date.now(), mono: performance.now() });

export function elapsed(start: Clock) {
  const wall = Date.now() - start.wall;
  const mono = performance.now() - start.mono;
  return wall < 0 || mono < 0 || !Number.isFinite(wall + mono) ? Infinity : Math.max(wall, mono);
}

const caches = new WeakMap<ApiClient, ImageCache>();

export function invalidateImages(client: ApiClient) {
  caches.get(client)?.dispose();
  caches.delete(client);
}

export function revalidateImages(client: ApiClient) {
  caches.get(client)?.revalidate();
}

export function images(client: ApiClient) {
  const identity = client.getAuthenticationSnapshot();
  if (!identity) {
    invalidateImages(client);
    return null;
  }
  const previous = caches.get(client);
  if (previous?.current()) return previous;
  invalidateImages(client);
  const cache = new ImageCache(client, identity);
  caches.set(client, cache);
  return cache;
}

/** A cache instance is confined to one viewer identity. Canonical paths include the rest of the key. */
export class ImageCache {
  private entries = new Map<string, Entry>();
  private capacity = new EventTarget();
  private deferred = new WeakMap<Listener, () => boolean>();
  private rescans = new WeakMap<Listener, () => void>();
  // Terminal notifications have no bytes, pins, reservations or queued work.
  private blocked = new Map<string, { reason: Failure; consumers: Set<Listener> }>();
  private demand = new Map<string, Demand>();
  private active = 0;
  private disposed = false;
  private hidden = document.hidden;
  private timer: ReturnType<typeof setInterval>;
  private events = new AbortController();
  private scheduled = false;
  private sequence = 0;
  private roundBytes = 0;
  private roundEnds = 0;

  constructor(private client: ApiClient, private identity: AuthenticationSnapshot,
    private limits = { entries: 64, bytes: 8 * 1024 * 1024, retention: 300000, transfers: 4 }) {
    const options = { signal: this.events.signal };
    window.addEventListener('pagehide', () => this.pause(true), options);
    window.addEventListener('pageshow', () => this.pause(document.hidden), options);
    window.addEventListener('focus', () => this.pause(document.hidden), options);
    window.addEventListener('storage', () => this.schedule(), options);
    document.addEventListener('visibilitychange', () => this.pause(document.hidden), options);
    this.timer = setInterval(() => this.schedule(), 200);
  }

  current() {
    const session = this.client.getAuthenticationSnapshot();
    return !this.disposed && session?.userId === this.identity.userId
      && session.generation === this.identity.generation;
  }

  subscribe(grant: Grant, size: Variant, listener: Listener, rescan?: () => void, speculative?: () => boolean) {
    if (speculative) this.deferred.set(listener, speculative);
    const key = size.path;
    if (!this.current()) return () => listener(null);
    if (rescan) this.rescans.set(listener, rescan);
    const failure = this.blocked.get(key);
    if (failure) {
      failure.consumers.add(listener);
      queueMicrotask(() => {
        if (this.current() && this.blocked.get(key) === failure && failure.consumers.has(listener)) {
          listener(null, failure.reason);
        }
      });
      return () => {
        failure.consumers.delete(listener);
        listener(null);
        if (!failure.consumers.size && this.blocked.get(key) === failure) this.blocked.delete(key);
      };
    }
    if (!this.demand.has(key)) {
      // Conflicting hints cannot establish authority. Stop the old display and recheck all its pins.
      for (const entry of this.entries.values()) {
        if (this.conflicts(entry, { grant, size })) {
          this.detach(entry);
          this.entries.delete(entry.size.path);
        }
      }
    }
    // Version withdrawal precedes admission. At capacity, retire obsolete pins before a new
    // hint can be deferred. A pending read of the old version must never reclaim this slot.
    if (!this.demand.has(key) && this.demand.size >= this.limits.entries) {
      for (const [otherKey, other] of [...this.demand]) {
        if (this.conflicts(other, { grant, size })) this.block(otherKey, 'denied');
      }
    }
    if (!this.demand.has(key) && this.demand.size >= this.limits.entries) {
      // Only the visible component knows how to measure and rescan. Do not queue its key or variant.
      if (!rescan) return () => listener(null);
      this.capacity.addEventListener('release', rescan, { once: true, signal: this.events.signal });
      return () => this.capacity.removeEventListener('release', rescan);
    }
    const demand = this.demand.get(key) ?? { grant, size, consumers: new Set<Listener>() };
    this.demand.set(key, demand);
    demand.consumers.add(listener);
    let entry = this.entries.get(key);
    // A resumed tab can resubscribe before its cleanup timer runs. Never repin expired idle bytes.
    if (entry && !entry.consumers.size && entry.fetched && elapsed(entry.fetched) >= this.limits.retention) {
      this.detach(entry);
      this.entries.delete(key);
      entry = undefined;
    }
    if (entry) {
      entry.consumers = demand.consumers;
      entry.used = ++this.sequence;
      if (entry.proof && elapsed(entry.proof) >= 30000) this.withdraw(entry);
      if (entry.url && entry.proof && this.current() && !this.hidden) {
        listener(entry.url);
      }
    }
    this.schedule();
    return () => {
      demand.consumers.delete(listener);
      listener(null);
      if (demand.consumers.size) return;
      if (this.blocked.get(key)?.consumers === demand.consumers) this.blocked.delete(key);
      if (this.demand.get(key) !== demand) return;
      this.demand.delete(key);
      const hit = this.entries.get(key);
      if (hit) {
        this.detach(hit);
        if (!hit.fetched || elapsed(hit.fetched) >= this.limits.retention) this.entries.delete(key);
      }
      if (!this.disposed) this.capacity.dispatchEvent(new Event('release'));
      this.schedule();
    };
  }

  private conflicts(first: Pick<Demand, 'grant' | 'size'>, second: Pick<Demand, 'grant' | 'size'>) {
    if (first.size.path.startsWith('/admin/') !== second.size.path.startsWith('/admin/')) return false;
    const a = first.grant;
    const b = second.grant;
    return a.ownerType === b.ownerType && a.ownerId === b.ownerId && a.kind === b.kind && a.version !== b.version;
  }

  private detach(entry: Entry) {
    const pending = entry.pending;
    entry.pending = undefined;
    if (pending && ![...this.entries.values()].some(other => other.pending === pending)) pending.abort();
    this.withdraw(entry);
  }

  private withdraw(entry: Entry) {
    entry.proof = undefined;
    entry.consumers.forEach(show => show(null));
    if (entry.url) URL.revokeObjectURL(entry.url);
    entry.url = undefined;
  }

  private pause(hidden: boolean) {
    this.hidden = hidden;
    if (!this.current()) return this.dispose();
    for (const entry of this.entries.values()) this.detach(entry);
    if (!hidden) {
      // An explicit visible revalidation can start a new retry cycle after a transient outage.
      // Denied versions stay withdrawn until the affected projection changes or unmounts.
      for (const [key, failure] of [...this.blocked]) {
        if (failure.reason !== 'unavailable' || this.blocked.get(key) !== failure) continue;
        this.blocked.delete(key);
        for (const show of [...failure.consumers]) this.rescans.get(show)?.();
      }
    }
    this.schedule();
  }

  revalidate() {
    this.pause(this.hidden);
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    this.events.abort();
    for (const entry of this.entries.values()) this.detach(entry);
    this.blocked.clear();
    this.entries.clear();
    this.demand.clear();
  }

  private schedule() {
    if (this.scheduled || this.disposed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.current()) return this.dispose();
      this.pump();
    });
  }

  private reserve(demand: Demand) {
    const items = [...this.entries.values()];
    const cost = (entry: Entry) => entry.blob?.size ?? entry.size.cap;
    let total = items.reduce((sum, entry) => sum + cost(entry), demand.size.cap);
    const free = items.filter(item => !item.consumers.size).sort((a, b) => a.used - b.used);
    while (this.entries.size >= this.limits.entries || total > this.limits.bytes) {
      const victim = free.shift();
      if (!victim) return;
      this.detach(victim);
      this.entries.delete(victim.size.path);
      total -= cost(victim);
    }
    const entry: Entry = { ...demand, used: ++this.sequence, retries: 0, retryAt: 0 };
    this.entries.set(demand.size.path, entry);
    return entry;
  }

  private pump() {
    for (const [key, entry] of this.entries) {
      if (!entry.consumers.size && (!entry.fetched || elapsed(entry.fetched) >= this.limits.retention)) {
        this.detach(entry);
        this.entries.delete(key);
      }
      if (entry.proof && elapsed(entry.proof) >= 30000) this.withdraw(entry);
    }
    if (this.hidden) return;
    // The DOM is the backlog. Only admitted keys (including pending reservations) can start work.
    const renew: Entry[] = [];
    const fetches: Entry[] = [];
    // A new hint supersedes previous pending reads. Prove just one version at a time for each
    // owner and kind. A rejected hint lets the remaining consumers obtain a new proof.
    const slot = ({ grant, size }: Demand) => (size.path.startsWith('/admin/') ? 'admin/' : '') +
      grant.ownerType + '/' + grant.ownerId + '/' + grant.kind;
    const latest = new Map<string, string>();
    for (const demand of this.demand.values()) latest.set(slot(demand), demand.grant.version);
    for (const [key, demand] of this.demand) {
      if (latest.get(slot(demand)) !== demand.grant.version) continue;
      const entry = this.entries.get(key) ?? this.reserve(demand);
      if (!entry || entry.pending || entry.retryAt > performance.now()) continue;
      if (entry.proof && elapsed(entry.proof) < 20000) continue;
      if (entry.blob) renew.push(entry);
      else fetches.push(entry);
    }
    for (const admin of [false, true]) {
      if (this.active >= this.limits.transfers) break;
      const batch = renew.filter(entry => entry.size.path.startsWith('/admin/') === admin);
      if (batch.length) this.transfer(batch, true);
    }
    if (performance.now() >= this.roundEnds) {
      this.roundBytes = 0;
      this.roundEnds = performance.now() + 200;
    }
    const speculative = (entry: Entry) => [...entry.consumers].every(show => this.deferred.get(show)?.());
    const critical = [...this.entries.values()].some(entry =>
      entry.consumers.size && !speculative(entry) && (entry.pending || !entry.proof && !entry.retries));
    const budget = location.pathname.startsWith('/watch/') ? 320
      : /^\/(home|collections)(\/|$)/i.test(location.pathname) ? 1024 : location.pathname.startsWith('/titles/') ? 480 : 960;
    fetches.sort((a, b) => Number(b.grant.kind === 'backdrop') - Number(a.grant.kind === 'backdrop'));
    for (const entry of fetches) {
      if (this.active >= this.limits.transfers) break;
      if (speculative(entry)) {
        if (!critical && entry.size.byteLength <= 450 * 1024) this.transfer([entry], false);
        continue;
      }
      if (this.roundBytes && this.roundBytes + entry.size.byteLength > budget * 1024) break;
      this.roundBytes += entry.size.byteLength;
      this.transfer([entry], false);
    }
  }

  private transfer(batch: Entry[], renewal: boolean) {
    const request = new AbortController();
    for (const entry of batch) entry.pending = request;
    this.active++;
    const started = now();
    const valid = (entry: Entry) => this.current() && !this.hidden && entry.pending === request
      && !request.signal.aborted && entry.consumers.size && elapsed(started) < 30000;
    const execute = async () => {
      const size = batch[0].size;
      const keys = batch.map(entry => JSON.stringify(entry.grant));
      const grants = [...new Map(batch.map((entry, index) => [keys[index], entry.grant])).values()];
      const grantPath = size.path.startsWith('/admin/') ? '/admin/images/grants' : '/images/grants';
      const bytes = await this.client.readBounded(renewal ? grantPath : size.path, {
        signal: request.signal, timeoutMs: 8000, identity: this.identity,
        mediaType: renewal ? 'application/json' : 'image/webp',
        limit: renewal ? 1024 : size.cap, length: renewal ? undefined : size.byteLength,
        grants: renewal ? grants : undefined
      });
      const allowed: unknown = renewal ? JSON.parse(new TextDecoder().decode(bytes)) : [true];
      if (!Array.isArray(allowed) || allowed.length !== grants.length || allowed.some(v => typeof v !== 'boolean')) {
        throw new Error('Invalid grant response');
      }
      for (const entry of batch) {
        if (!valid(entry)) continue;
        const index = grants.findIndex(grant => JSON.stringify(grant) === JSON.stringify(entry.grant));
        if (!allowed[index]) {
          this.fail(entry, true);
          continue;
        }
        for (const [key, other] of this.demand) {
          if (this.conflicts(other, entry)) this.block(key, 'denied');
        }
        if (!valid(entry)) continue;
        if (!renewal) {
          entry.blob = new Blob([bytes], { type: 'image/webp' });
          entry.fetched = now();
        }
        if (!entry.blob) continue;
        // A suspended tab can deliver a renewal before the expiry timer gets a turn.
        if (entry.proof && elapsed(entry.proof) >= 30000) this.withdraw(entry);
        if (!valid(entry)) continue;
        entry.proof = started;
        entry.retries = 0;
        const url = entry.url ?? URL.createObjectURL(entry.blob);
        if (!valid(entry)) {
          URL.revokeObjectURL(url);
          continue;
        }
        entry.url = url;
        entry.consumers.forEach(show => show(url));
      }
    };
    void execute().catch(error => {
      const denied = error instanceof ApiRequestError && [401, 403, 404].includes(error.status);
      for (const entry of batch) if (valid(entry)) this.fail(entry, denied);
    }).finally(() => {
      for (const entry of batch) if (entry.pending === request) entry.pending = undefined;
      this.active--;
      this.schedule();
    });
  }

  private block(key: string, reason: Failure) {
    const item = this.entries.get(key);
    if (item) {
      this.detach(item);
      this.entries.delete(key);
    }
    const demand = this.demand.get(key);
    if (!demand) return;
    this.demand.delete(key);
    if (this.blocked.size >= this.limits.entries) {
      const oldest = this.blocked.keys().next().value;
      if (oldest !== undefined) this.blocked.delete(oldest);
    }
    this.blocked.set(key, { reason, consumers: demand.consumers });
    demand.consumers.forEach(show => show(null, reason));
    // Let a fallback or replacement take the released slot before rescanning unrelated visible boxes.
    queueMicrotask(() => {
      if (!this.disposed) this.capacity.dispatchEvent(new Event('release'));
    });
  }

  private fail(entry: Entry, denied: boolean) {
    if (denied) {
      // A denial applies to every size in this scope, including pending siblings and unmounted private bytes.
      const same = (item: Demand) => item.size.path.startsWith('/admin/') === entry.size.path.startsWith('/admin/')
        && JSON.stringify(item.grant) === JSON.stringify(entry.grant);
      for (const [key, item] of this.entries) if (same(item)) this.block(key, 'denied');
      for (const [key, item] of this.demand) {
        if (same(item)) this.block(key, 'denied');
      }
      return;
    }
    const delay = [1000, 3000][entry.retries++];
    if (!delay) return this.block(entry.size.path, 'unavailable');
    this.detach(entry);
    entry.retryAt = performance.now() + delay;
    entry.consumers.forEach(show => show(null, 'unavailable'));
  }
}
