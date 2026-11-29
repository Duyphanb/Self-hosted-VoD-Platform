import { Button } from '../../../components/Button';
import { Field, TextInput } from '../../../components/Primitives';
import type { InputHTMLAttributes, PropsWithChildren } from 'react';
import { Link } from 'react-router-dom';

interface AuthFormCardProps extends PropsWithChildren {
  title: string;
  description: string;
  alternateText: string;
  alternateLinkText: string;
  alternateTo: string;
}

export function AuthFormCard({
  title,
  description,
  alternateText,
  alternateLinkText,
  alternateTo,
  children
}: AuthFormCardProps) {
  return (
    <section className="mx-auto w-full max-w-md rounded-panel border border-line bg-surface p-6 sm:p-8">
      <p className="mb-2 text-metadata font-bold text-accent">Yuumé</p>
      <h1 className="text-page font-semibold text-text">{title}</h1>
      <p className="mt-2 text-sm leading-6 text-text-muted">{description}</p>
      <div className="mt-6">{children}</div>
      <p className="mt-6 text-center text-sm text-text-muted">
        {alternateText}{' '}
        <Link className="inline-flex min-h-6 items-center font-semibold text-accent hover:text-accent-hover" to={alternateTo}>
          {alternateLinkText}
        </Link>
      </p>
    </section>
  );
}

interface AuthFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  name: string;
  error?: string;
}

export function AuthField({ label, name, error, className, ...inputProps }: AuthFieldProps) {
  return (
    <Field error={error} id={`auth-${name}`} label={label}>
      {attributes => <TextInput {...inputProps} {...attributes} className={className} name={name} />}
    </Field>
  );
}

interface SubmitButtonProps {
  idleLabel: string;
  loadingLabel: string;
  loadingStatusLabel: string;
  loading: boolean;
}

export function SubmitButton({
  idleLabel,
  loadingLabel,
  loadingStatusLabel,
  loading
}: SubmitButtonProps) {
  return (
    <>
      <Button className="w-full gap-2" loading={loading}
        type="submit"
      >
        {loading ? (
          <>
            <svg
              aria-hidden="true"
              className="h-4 w-4"
              fill="none"
              viewBox="0 0 24 24"
            >
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" d="M4 12a8 8 0 018-8" stroke="currentColor" strokeLinecap="round" strokeWidth="4" />
            </svg>
            {loadingLabel}
          </>
        ) : idleLabel}
      </Button>
      <span aria-live="polite" className="sr-only" role="status">
        {loading ? loadingStatusLabel : ''}
      </span>
    </>
  );
}
