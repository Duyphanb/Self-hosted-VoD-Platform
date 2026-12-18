import { vietnameseStrings as strings } from '../strings/vi';
import { LinkButton } from '../components/Button';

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
