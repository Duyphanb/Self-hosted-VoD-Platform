import { LinkButton } from '../components/Button';
import { useAuth } from '../features/auth/AuthContext';

export function AccountPage() {
  const { user } = useAuth();
  return (
    <section className="max-w-2xl rounded-panel border border-line bg-surface p-6">
      <p className="text-sm font-medium text-accent">Protected route</p>
      <h1 className="mt-2 text-page font-semibold text-text">Account</h1>
      <p className="mt-4 text-text-muted">
        Signed in as {user?.displayName ?? 'authenticated user'}.
      </p>
    </section>
  );
}

export function ForbiddenPage() {
  return (
    <section className="mx-auto max-w-xl rounded-panel border border-line bg-surface p-8 text-center">
      <p className="text-sm font-medium text-warning">403-style access guard</p>
      <h1 className="mt-2 text-page font-semibold text-text">Access forbidden</h1>
      <p className="mt-4 text-text-muted">
        This area requires an administrator role.
      </p>
      <LinkButton
        className="mt-6" variant="secondary"
        to="/"
      >
        Return home
      </LinkButton>
    </section>
  );
}
