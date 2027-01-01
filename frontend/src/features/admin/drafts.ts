import { createContext, useContext, useState } from 'react';

export const DraftAccess = createContext(false);
export const DraftContext = createContext<Map<string, unknown> | null>(null);

/** Only deliberate SPA navigation stores a draft. The value contains its pinned base and the user's input. */
export function useSessionDraft<T>(key: string, initial: () => T) {
  const drafts = useContext(DraftContext);
  const [restored] = useState(() => !!drafts?.has(key));
  const [draft, setDraft] = useState<T>(() => drafts?.has(key) ? drafts.get(key) as T : initial());
  return {
    draft, setDraft, restored,
    keep: (value: T = draft) => drafts?.set(key, value),
    discard: () => drafts?.delete(key)
  };
}
