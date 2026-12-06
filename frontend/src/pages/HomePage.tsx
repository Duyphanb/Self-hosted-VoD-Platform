import { vi } from '../strings/vi';
import { LinkButton } from '../components/Button';

/** Landing page for visitors who are not signed in; GuestRoute sends a signed-in user to /movies. */
export function HomePage() {
  return (
    <section className="grid gap-6">
      <div className="max-w-3xl">
        <p className="mb-2 text-metadata font-bold text-accent">Yuumé</p>
        <h1 className="text-hero font-semibold text-text">
          {vi.layout.homeTitle}
        </h1>
        <p className="mt-4 text-base leading-7 text-text-muted">
          {vi.layout.homeDescription}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <LinkButton to="/login">{vi.auth.signIn}</LinkButton>
        <LinkButton variant="secondary" to="/register">{vi.auth.register}</LinkButton>
      </div>
    </section>
  );
}
