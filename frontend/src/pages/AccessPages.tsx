import { vi } from '../strings/vi';
import { LinkButton } from '../components/Button';
import { useAuth } from '../features/auth/AuthContext';

export function AccountPage() {
  const { user } = useAuth();
  return (
    <section className="max-w-2xl rounded-panel border border-line bg-surface p-6">
      <p className="text-sm font-medium text-accent">{vi.layout.protectedRoute}</p>
      <h1 className="mt-2 text-page font-semibold text-text">{vi.common.account}</h1>
      <p className="mt-4 text-text-muted">
        {vi.layout.signedInAs} {user?.displayName ?? vi.layout.authenticatedUser}.
      </p>
    </section>
  );
}

export function ForbiddenPage() {
  return (
    <section className="mx-auto max-w-xl rounded-panel border border-line bg-surface p-8 text-center">
      <p className="text-sm font-medium text-warning">{vi.layout.forbiddenGuard}</p>
      <h1 className="mt-2 text-page font-semibold text-text">{vi.layout.accessForbidden}</h1>
      <p className="mt-4 text-text-muted">
        {vi.layout.adminRequired}
      </p>
      <LinkButton
        className="mt-6" variant="secondary"
        to="/"
      >
        {vi.common.backHome}
      </LinkButton>
    </section>
  );
}
