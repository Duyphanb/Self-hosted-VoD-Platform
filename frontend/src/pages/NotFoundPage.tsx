import { vietnameseStrings as strings } from '../strings/vi';
import { LinkButton } from '../components/Button';

interface NotFoundLink {
  to: string;
  label: string;
}

interface NotFoundPageProps {
  title?: string;
  description?: string;
  /** Where the visitor goes next; the home page by default. */
  link?: NotFoundLink;
}

const HOME_LINK: NotFoundLink = { to: '/', label: strings.common.backHome };

/** Whole-page not-found view with its own `h1`; a detail page can pass its own copy and link. */
export function NotFoundPage({
  title = strings.layout.notFound,
  description = strings.layout.addressNotFound,
  link = HOME_LINK
}: NotFoundPageProps) {
  return (
    <section className="mx-auto max-w-xl rounded-panel border border-line bg-surface p-8 text-center">
      <p className="text-sm font-medium text-accent">404</p>
      <h1 className="mt-2 text-page font-semibold text-text">{title}</h1>
      <p className="mt-4 text-text-muted">{description}</p>
      <LinkButton
        className="mt-6" variant="secondary"
        to={link.to}
      >
        {link.label}
      </LinkButton>
    </section>
  );
}
