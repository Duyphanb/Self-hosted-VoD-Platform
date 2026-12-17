import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import type { AuthenticationSnapshot } from '../../lib/api/client';

type Identity = Pick<AuthenticationSnapshot, 'userId' | 'generation'>;
type Grant = Identity & { episodeId: string; nonce: string };
let slot: Grant | undefined;

export function grantStart(episodeId: string, { userId, generation }: Identity) {
  slot = { episodeId, userId, generation, nonce: crypto.randomUUID() };
  return slot.nonce;
}

export function takeStart(nonce: unknown, push: boolean, episodeId: string, identity: Identity | null) {
  const grant = slot;
  slot = undefined;
  return !!grant && push && nonce === grant.nonce && episodeId === grant.episodeId
    && identity?.userId === grant.userId && identity.generation === grant.generation;
}

export function usePendingStart(episodeId: string, identity: Identity | null, failed: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const navigation = useNavigationType();
  const pending = useRef(false);
  const replacing = useRef(false);

  useLayoutEffect(() => {
    const clear = () => {
      slot = undefined;
      pending.current = false;
      replacing.current = false;
    };
    window.addEventListener('pagehide', clear);
    return () => {
      window.removeEventListener('pagehide', clear);
      clear();
    };
  }, [identity]);

  useLayoutEffect(() => {
    const nonce = location.state?.playerAutoStart;
    const granted = takeStart(nonce, navigation === 'PUSH', episodeId, identity);
    const cleared = replacing.current && navigation === 'REPLACE' && !nonce;
    if (!cleared) pending.current = granted;
    replacing.current = nonce !== undefined;
    if (replacing.current) {
      const { pathname, search, hash } = location;
      void navigate({ pathname, search, hash }, { replace: true, state: null });
    }
  }, [episodeId, identity, location, navigate, navigation]);

  useLayoutEffect(() => {
    if (failed) pending.current = false;
  }, [failed]);
  return pending;
}
