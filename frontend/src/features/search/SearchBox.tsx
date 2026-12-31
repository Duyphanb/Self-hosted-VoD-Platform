import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/Button';
import { TextInput } from '../../components/Primitives';
import { AuthenticationSupersededError } from '../../lib/api/client';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient, useAuth } from '../auth/AuthContext';
import { findSuggestions } from './searchApi';
import { searchLocation, viewerEntryKey } from './searchState';
import { withList } from '../library/listApi';

const DEBOUNCE_MS = 300;
type Suggestions = Awaited<ReturnType<typeof findSuggestions>>;

export function SearchBox() {
  const { user, generation } = useAuth();
  const location = useLocation();
  const { pathname, hash } = location;
  const search = pathname.toLowerCase().replace(/\/$/, '') === '/search';
  return <SearchInput key={`${user?.id}:${generation}:${viewerEntryKey(location)}`} search={search}
    initial={search ? new URLSearchParams(hash.slice(1)).get('q') ?? '' : ''} />;
}

function SearchInput({ search, initial }: { search: boolean; initial: string }) {
  const navigate = useNavigate();
  const client = useApiClient();
  const listId = useId();
  const location = useLocation();
  const [draft, setDraft] = useState(initial);
  const [open, setOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const [active, setActive] = useState(-1);
  const [response, setResponse] = useState<{ query: string; items: Suggestions | null }>();
  const latestRequest = useRef<AbortController>();
  const inComposition = useRef(false);
  const query = draft.trim();
  const show = open && !composing && query !== '';
  const result = show && response?.query === query ? response : undefined;
  const items = result?.items ?? [];
  const expanded = items.length > 0;

  useEffect(() => {
    if (!show) return;
    const request = new AbortController();
    latestRequest.current = request;
    const timeout = window.setTimeout(() => {
      void findSuggestions(client, draft, request.signal).then((items) => {
        if (latestRequest.current === request && !request.signal.aborted) setResponse({ query, items });
      }, (error: unknown) => {
        if (latestRequest.current === request && !request.signal.aborted
          && !(error instanceof AuthenticationSupersededError)) {
          setResponse({ query, items: null });
        }
      });
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timeout);
      request.abort();
    };
  }, [client, query, show, draft]);

  const clearSuggestions = () => {
    latestRequest.current?.abort();
    setActive(-1);
    setResponse(undefined);
  };

  const close = () => {
    clearSuggestions();
    setOpen(false);
  };

  const select = (index: number) => {
    const item = items[index];
    if (!item) return;
    close();
    const params = new URLSearchParams(search ? location.hash.slice(1) : location.search);
    const list = withList(new URLSearchParams(), params, location.pathname === '/library');
    void navigate({ pathname: `/titles/${item.titleId}`, search: list.toString() });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inComposition.current || !query) return;
    close();
    void navigate(searchLocation(location.pathname, location.hash, location.search, draft));
  };

  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (inComposition.current || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      close();
    } else if (event.key === 'Enter' && expanded && active >= 0) {
      event.preventDefault();
      select(active);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!query) return;
      event.preventDefault();
      setOpen(true);
      if (expanded && event.key === 'ArrowDown') {
        setActive((index) => (index + 1) % items.length);
      } else if (expanded) {
        setActive((index) => index <= 0 ? items.length - 1 : index - 1);
      }
    }
  };

  return (
    <form
      aria-label={strings.search.heading}
      className="relative ml-auto flex min-w-0 basis-full gap-2 lg:w-80 lg:basis-auto"
      onSubmit={submit}
      role="search"
    >
      <label className="sr-only" htmlFor={`${listId}-input`}>{strings.search.query}</label>
      <TextInput
        aria-activedescendant={expanded && active >= 0 ? `${listId}-${items[active]?.titleId}` : undefined}
        aria-autocomplete="list"
        aria-controls={expanded ? listId : undefined}
        aria-expanded={expanded}
        autoComplete="off"
        className="min-w-0"
        id={`${listId}-input`}
        onBlur={close}
        onChange={(event) => {
          if (event.currentTarget.value !== draft) clearSuggestions();
          setDraft(event.currentTarget.value);
          setOpen(true);
        }}
        onCompositionStart={() => {
          inComposition.current = true;
          clearSuggestions();
          setComposing(true);
        }}
        onCompositionEnd={(event) => {
          inComposition.current = false;
          setDraft(event.currentTarget.value);
          setComposing(false);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={keyDown}
        placeholder={strings.search.query}
        role="combobox"
        value={draft}
      />
      <Button className="shrink-0 whitespace-nowrap" type="submit" variant="secondary">
        <span>{strings.search.heading}</span>
        <svg className="hidden" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24"
          stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round">
          <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
        </svg>
      </Button>
      {expanded && (
        <ul
          aria-label={strings.search.suggestions}
          className="absolute inset-x-0 top-full z-30 mt-1 grid rounded-panel border border-line bg-raised p-1"
          id={listId}
          role="listbox"
        >
          {items.map((item, index) => (
            <li
              aria-selected={index === active}
              className="yuume-selectable-option min-h-9 cursor-pointer rounded-control px-3 py-2 hover:bg-selected-bg"
              id={`${listId}-${item.titleId}`}
              key={item.titleId}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => select(index)}
              role="option"
            >
              <span className="block break-words">{item.displayTitle}</span>
              <span className="break-words text-metadata text-text-muted">
                {[strings.contentTypes[item.contentType], item.partLabel, item.releaseYear, item.franchiseName,
                  item.matchedName !== item.franchiseName ? item.matchedName : null].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p
        className={show && !expanded
          ? 'absolute inset-x-0 top-full z-30 mt-1 rounded-control border border-line bg-raised p-2 text-metadata'
          : 'sr-only'}
        role="status"
      >
        {show ? suggestionStatus(result) : ''}
      </p>
    </form>
  );
}

function suggestionStatus(result: { items: Suggestions | null } | undefined) {
  if (!result) return strings.search.loadingSuggestions;
  if (!result.items) return strings.search.suggestionError;
  return result.items.length === 0 ? strings.search.noSuggestions : '';
}
