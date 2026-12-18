import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import type { UserProfile } from '../../lib/api/types';
import { vietnameseStrings as strings } from '../../strings/vi';
import { defaults, preferenceKey, rates, readSettings, writePreference } from '../player/preferences';
import { useApiClient, useAuth } from './AuthContext';
import { decodeUserProfile } from './authApi';
import { trimDisplayName, validateDisplayName } from './authForm';

const t = strings.settings;
const panel = 'space-y-4 rounded-panel border border-line bg-surface p-4 sm:p-6';
const field = 'rounded-control border border-control-boundary bg-raised px-3 py-2';

function Profile({ user }: { user: UserProfile }) {
  const client = useApiClient();
  const { updateUser, generation } = useAuth();
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? user.displayName;
  const invalid = validateDisplayName(name);
  const save = useMutation({
    // Keep PUTs ordered even if the viewer leaves Settings and returns before the first response.
    scope: { id: JSON.stringify(['profile', user.id, generation]) },
    mutationFn: async (displayName: string) => {
      const identity = client.getAuthenticationSnapshot();
      if (!identity || identity.userId !== user.id || identity.generation !== generation) throw new Error();
      const profile = decodeUserProfile(await client.request<unknown>('/users/me', {
        authenticated: true, identity, method: 'PUT', json: { displayName }
      }));
      if (profile.id !== user.id || !updateUser(profile, identity.generation)) throw new Error();
    }
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (invalid || save.isPending || trimDisplayName(name) === user.displayName) return;
    save.mutate(trimDisplayName(name), { onSuccess: () => setDraft(null) });
  }
  return (
    <form id="profile" aria-labelledby="profile-title" className={panel} onSubmit={submit}>
      <h2 id="profile-title" className="text-xl font-semibold">{t.profile}</h2>
      <label className="block">{strings.auth.displayName}
        <input className={field + ' mt-2 block w-full'} value={name} readOnly={save.isPending}
          autoComplete="nickname" aria-invalid={!!invalid} aria-describedby={invalid ? 'name-error' : 'name-help'}
          onChange={event => {
            save.reset();
            setDraft(event.target.value);
          }} />
      </label>
      <p id="name-help" className="text-sm text-text-muted">{t.length}</p>
      {invalid && <p role="alert" id="name-error">{invalid}</p>}
      <label className="block">{strings.auth.email}
        <input className={field + ' mt-2 block w-full text-text-muted'} value={user.email} aria-describedby="email-help" readOnly />
      </label>
      <p id="email-help" className="text-sm text-text-muted">{t.emailHelp}</p>
      <Button type="submit" loading={save.isPending} disabled={!!invalid || trimDisplayName(name) === user.displayName}>
        {save.isPending ? t.saving : t.save}
      </Button>
      {save.isError && <p role="alert">{t.failed}</p>}
      <p role="status">{save.isSuccess && t.saved}</p>
    </form>
  );
}

function PlayerSettings({ id }: { id: string }) {
  const [{ prefs, temporary }, setPrefs] = useState(() => readSettings(id));
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== null && event.key !== preferenceKey) return;
      setPrefs(readSettings(id));
      setRestored(false);
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [id]);
  function refresh(reset = false) {
    setPrefs(readSettings(id));
    setRestored(reset);
  }
  return (
    <section id="player" aria-labelledby="player-title" className={panel}>
      <h2 id="player-title" className="text-xl font-semibold">{t.player}</h2>
      <p role="status" className="text-accent">{temporary ? t.temporary : t.device}</p>
      <p className="text-sm text-text-muted">{t.local}</p>
      <div className="flex items-center justify-between gap-3">
        <div><p id="auto-label">{t.auto}</p><p className="text-sm text-text-muted" id="delay">{t.delay}</p></div>
        <span aria-hidden="true" className="ml-auto">{prefs.autoNext ? t.on : t.off}</span>
        <button type="button" role="switch" aria-labelledby="auto-label" aria-describedby="delay" aria-checked={prefs.autoNext}
          className="w-12 shrink-0 rounded-full border border-control-boundary p-1 aria-checked:bg-accent"
          onClick={() => {
            writePreference(id, 'autoNext', !prefs.autoNext);
            refresh();
          }}>
          <span className={'block size-5 rounded-full ' + (prefs.autoNext ? 'ml-auto bg-black' : 'bg-white')} />
        </button>
      </div>
      <div className="flex items-center justify-between gap-3">
        <div>
          <label htmlFor="speed">{t.speed}</label>
          <p id="speed-help" className="text-sm text-text-muted">{t.speedHelp}</p>
        </div>
        <select id="speed" aria-describedby="speed-help" className={field} value={prefs.playbackRate} onChange={event => {
          writePreference(id, 'playbackRate', Number(event.target.value));
          refresh();
        }}>
          {rates.map(rate => <option value={rate} key={rate}>{rate.toLocaleString('vi-VN')}x</option>)}
        </select>
      </div>
      <Button variant="secondary" disabled={prefs.autoNext && prefs.playbackRate === defaults.playbackRate}
        onClick={() => {
          writePreference(id, 'autoNext', defaults.autoNext);
          writePreference(id, 'playbackRate', defaults.playbackRate);
          refresh(true);
        }}>{t.reset}</Button>
      <p role="status">{restored && t.restored}</p>
      <h3 className="border-t border-line pt-4 font-semibold">{t.shortcuts}</h3>
      <p>{t.native}</p>
      <p>{t.scope}</p>
      <dl className="grid grid-cols-[2fr_3fr] gap-3 text-sm">
        {t.keys.map(([keys, action]) => <div className="contents" key={keys}>
          <dt><kbd>{keys}</kbd></dt><dd>{action}</dd>
        </div>)}
      </dl>
    </section>
  );
}

export function AccountPage() {
  const { user, generation } = useAuth();
  if (!user) return null;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <h1 className="text-page font-semibold">{strings.common.account}</h1>
      <div className="grid gap-6 lg:grid-cols-[12rem_minmax(0,1fr)]">
        <nav aria-label={t.sections} className="flex gap-4 self-start lg:sticky lg:top-[calc(var(--shell-header-height,0px)+0.5rem)] lg:flex-col">
          <a className="hover:underline" href="#profile">{t.profile}</a>
          <a className="hover:underline" href="#player">{t.player}</a>
        </nav>
        <div className="min-w-0 space-y-6" key={user.id + ':' + generation}>
          <Profile user={user} />
          <PlayerSettings id={user.id} />
        </div>
      </div>
    </div>
  );
}
