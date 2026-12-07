import { vietnameseStrings as strings } from '../strings/vi';
import { LinkButton } from '../components/Button';
import { useAuth } from '../features/auth/AuthContext';

export function AccountPage() {
  const { user } = useAuth();
  return (
    <section className="max-w-2xl rounded-panel border border-line bg-surface p-6">
      <p className="text-sm font-medium text-accent">{strings.layout.protectedRoute}</p>
      <h1 className="mt-2 text-page font-semibold text-text">{strings.common.account}</h1>
      <p className="mt-4 text-text-muted">
        {strings.layout.signedInAs} {user?.displayName ?? strings.layout.authenticatedUser}.
      </p>
    </section>
  );
}

export function ForbiddenPage() {
  return (
    <section className="mx-auto max-w-xl rounded-panel border border-line bg-surface p-8 text-center">
      <p className="text-sm font-medium text-warning">{strings.layout.forbiddenGuard}</p>
      <h1 className="mt-2 text-page font-semibold text-text">{strings.layout.accessForbidden}</h1>
      <p className="mt-4 text-text-muted">
        {strings.layout.adminRequired}
      </p>
      <LinkButton
        className="mt-6" variant="secondary"
        to="/"
      >
        {strings.common.backHome}
      </LinkButton>
    </section>
  );
}
