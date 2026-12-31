import { useId, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { workspace } from '../strings/adminWorkspace';
import { editorial } from '../strings/editorial';
import { vietnameseStrings as strings } from '../strings/vi';

import { queue } from '../strings/encoding';

const sections = [
  { to: '/admin/titles', label: workspace.library,
    path: 'M3 4h18v16H3z M7 4v16 M17 4v16 M3 9h4 M3 15h4 M17 9h4 M17 15h4' },
  { to: '/admin/queue', label: queue.heading, path: 'M4 5h16 M4 12h9 M4 19h9 M16 10l6 5-6 5z' },
  { to: '/admin/franchises', label: strings.admin.franchises,
    path: 'M4 9h16v12H4z M6 6h12 M8 3h8 M10 12l5 3-5 3z' },
  { to: '/admin/collections', label: editorial.admin,
    path: 'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z' }
];

export function StudioNavigation() {
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const { key, pathname } = useLocation();
  const expanded = openedAt === key;
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (openedAt !== null && !expanded) setOpenedAt(null);

  return (
    <nav aria-label={strings.layout.administration} className="admin-nav" onKeyDown={event => {
      if (event.key === 'Escape' && expanded && toggle.current?.offsetHeight) {
        setOpenedAt(null);
        toggle.current?.focus();
      }
    }}>
      <button type="button" aria-expanded={expanded} aria-controls={id} ref={toggle}
        onClick={() => setOpenedAt(expanded ? null : key)}>
        {workspace.sectionsLabel}
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2" fill="none" />
        </svg>
      </button>
      <div id={id}>
        {sections.map(({ to, label, path }) => (
          <NavLink className="yuume-nav-link" key={to} to={to} onClick={() => {
            // The shared route focus does not move when only the query changes.
            if (pathname === to && toggle.current?.offsetHeight) toggle.current.focus();
          }}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            </svg>
            {label}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
