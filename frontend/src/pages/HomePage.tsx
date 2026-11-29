import { LinkButton } from '../components/Button';

/** Landing page for visitors who are not signed in; GuestRoute sends a signed-in user to /movies. */
export function HomePage() {
  return (
    <section className="grid gap-6">
      <div className="max-w-3xl">
        <p className="mb-2 text-metadata font-bold text-accent">Yuumé</p>
        <h1 className="text-hero font-semibold text-text">
          Your self-hosted video library
        </h1>
        <p className="mt-4 text-base leading-7 text-text-muted">
          Sign in to browse the movie library. New here? Register for an account first.
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <LinkButton to="/login">Sign in</LinkButton>
        <LinkButton variant="secondary" to="/register">Register</LinkButton>
      </div>
    </section>
  );
}
