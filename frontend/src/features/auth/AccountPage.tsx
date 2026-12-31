import { useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { Select, TextInput } from '../../components/Primitives';
import { AccountInitial } from '../../components/AccountInitial';
import type { UserProfile } from '../../lib/api/types';
import { vietnameseStrings as strings } from '../../strings/vi';
import { defaults, preferenceKey, rates, readSettings, writePreference } from '../player/preferences';
import { useApiClient, useAuth } from './AuthContext';
import { decodeUserProfile } from './authApi';
import { trimDisplayName, validateDisplayName } from './authForm';
import './account.css';

const t = strings.settings;

function Profile({ user }: { user: UserProfile }) {
  const client = useApiClient();
  const { updateUser, generation } = useAuth();
  const [draft, setDraft] = useState<string | null>(null);
  const role = user.roles.includes('ROLE_ADMIN') ? t.admin : user.roles.includes('ROLE_USER') ? t.viewer : null;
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
    <form id="profile" tabIndex={-1} aria-labelledby="profile-title" className="account-panel" onSubmit={submit}>
      <h2 id="profile-title">{t.profile}</h2>
      <p>{t.identity}</p>
      <div className="account-identity">
        <AccountInitial name={user.displayName} />
        <div>
          <strong>{user.displayName}</strong>
          {role && <p>{role}</p>}
        </div>
      </div>
      <div className="account-fields">
        <div>
          <label htmlFor="profile-name">{strings.auth.displayName}</label>
          <TextInput id="profile-name" value={name} readOnly={save.isPending}
            autoComplete="nickname" aria-invalid={!!invalid} aria-describedby={invalid ? 'name-error' : 'name-help'}
            onChange={event => {
              save.reset();
              setDraft(event.target.value);
            }} />
          {invalid ? <p role="alert" id="name-error">{invalid}</p> : <p id="name-help">{t.length}</p>}
        </div>
        <div>
          <label htmlFor="profile-email">{strings.auth.email}</label>
          <TextInput id="profile-email" value={user.email} aria-describedby="email-help" readOnly />
          <p id="email-help">{t.emailHelp}</p>
        </div>
      </div>
      <div className="account-actions">
        <Button type="submit" loading={save.isPending} disabled={!!invalid || trimDisplayName(name) === user.displayName}>
          {save.isPending ? t.saving : t.save}
        </Button>
        {save.isError && <p role="alert">{t.failed}</p>}
        <p role="status">{save.isSuccess && t.saved}</p>
      </div>
    </form>
  );
}

function PlayerSettings({ id }: { id: string }) {
  const [{ prefs, temporary }, setPrefs] = useState(() => readSettings(id));
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== null && event.key !== preferenceKey) return;
      setPrefs(readSettings(id));
      setFeedback('');
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [id]);
  function refresh(reset = false) {
    const next = readSettings(id);
    setPrefs(next);
    setFeedback(reset ? t.restored : next.temporary ? t.applied : t.preferenceSaved);
  }
  return (
    <section id="player" tabIndex={-1} aria-labelledby="player-title" className="account-panel">
      <h2 id="player-title">{t.player}</h2>
      <p>{t.local}</p>
      <p role="status" className="account-storage">{temporary ? t.temporary : t.device}</p>
      <div className="account-row">
        <div>
          <h3 id="auto-label">{t.auto}</h3>
          <p id="delay">{t.delay}</p>
        </div>
        <button type="button" role="switch" aria-labelledby="auto-label" aria-describedby="delay"
          aria-checked={prefs.autoNext} onClick={() => {
            writePreference(id, 'autoNext', !prefs.autoNext);
            refresh();
          }}>
          <span aria-hidden="true">{prefs.autoNext ? t.on : t.off}</span>
          <span className="account-track" aria-hidden="true" />
        </button>
      </div>
      <div className="account-row account-speed">
        <div>
          <label htmlFor="speed">{t.speed}</label>
          <p id="speed-help">{t.speedHelp}</p>
        </div>
        <Select id="speed" aria-describedby="speed-help" value={prefs.playbackRate} onChange={event => {
          writePreference(id, 'playbackRate', Number(event.target.value));
          refresh();
        }}>
          {rates.map(rate => <option value={rate} key={rate}>{rate.toLocaleString('vi-VN')}×</option>)}
        </Select>
      </div>
      <div className="account-actions">
        <Button variant="secondary" disabled={prefs.autoNext && prefs.playbackRate === defaults.playbackRate}
          onClick={() => {
            writePreference(id, 'autoNext', defaults.autoNext);
            writePreference(id, 'playbackRate', defaults.playbackRate);
            refresh(true);
          }}>{t.reset}</Button>
        <p role="status">{feedback}</p>
      </div>
      <p className="account-help">{t.resetHelp}</p>
    </section>
  );
}

function Shortcuts() {
  return <details className="account-panel" open>
    <summary id="shortcuts"><h2>{t.shortcuts}</h2></summary>
    <p>{t.native}</p>
    <p>{t.scope}</p>
    <dl className="account-keys">
      {t.keys.map(([keys, action]) => <div key={keys}>
        <dt><kbd>{keys}</kbd></dt><dd>{action}</dd>
      </div>)}
    </dl>
  </details>;
}

export function AccountPage() {
  const { user, generation } = useAuth();
  const { hash } = useLocation();
  const active = hash === '#player' || hash === '#shortcuts' ? hash : '#profile';
  useEffect(() => {
    if (hash !== active) return;
    const target = document.getElementById(active.slice(1));
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'start' });
  }, [active, hash]);
  if (!user) return null;
  return (
    <div className="account-page">
      <h1>{t.heading}</h1>
      <p>{t.intro}</p>
      <div className="account-layout">
        <nav aria-label={t.sections}>
          <a aria-current={active === '#profile' ? 'location' : undefined} href="#profile">{t.profile}</a>
          <a aria-current={active === '#player' ? 'location' : undefined} href="#player">{t.player}</a>
          <span>{t.appearance} <small>{t.soon}</small></span>
          <a aria-current={active === '#shortcuts' ? 'location' : undefined} href="#shortcuts">{t.shortcuts}</a>
        </nav>
        <div className="account-panels" key={user.id + ':' + generation}>
          <Profile user={user} />
          <PlayerSettings id={user.id} />
          <Shortcuts />
        </div>
      </div>
    </div>
  );
}
