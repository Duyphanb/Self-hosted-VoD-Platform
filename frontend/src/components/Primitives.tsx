import {
  forwardRef, type ComponentPropsWithoutRef, type PropsWithChildren
} from 'react';

const control = 'block min-h-9 w-full rounded-control border border-control-boundary bg-surface px-3 py-2 '
  + 'text-text placeholder:text-text-muted aria-[invalid=true]:border-danger '
  + 'disabled:border-line disabled:bg-raised disabled:text-disabled-text';

export const TextInput = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<'input'>>(function TextInput(
  { className = '', ...props }, ref
) {
  return <input {...props} className={`${control} ${className}`} ref={ref} />;
});

export const TextArea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<'textarea'>>(function TextArea(
  { className = '', ...props }, ref
) {
  return <textarea {...props} className={`${control} ${className}`} ref={ref} />;
});

export const Select = forwardRef<HTMLSelectElement, ComponentPropsWithoutRef<'select'>>(function Select(
  { className = '', ...props }, ref
) {
  return <select {...props} className={`${control} ${className}`} ref={ref} />;
});

export function Field({ id, label, help, error, children }: {
  id: string;
  label: string;
  help?: string;
  error?: string;
  children: (attributes: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby'?: string;
  }) => React.ReactNode;
}) {
  const helpId = help ? `${id}-help` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div>
      <label className="mb-2 block text-metadata font-medium" htmlFor={id}>{label}</label>
      {children({
        id,
        'aria-invalid': !!error,
        'aria-describedby': [helpId, errorId].filter(Boolean).join(' ') || undefined
      })}
      {help && <p className="mt-2 text-metadata text-text-muted" id={helpId}>{help}</p>}
      {error && <p className="mt-2 text-metadata text-danger" id={errorId} role="alert">{error}</p>}
    </div>
  );
}

export function Banner({ children, role = 'note' }: PropsWithChildren<{ role?: 'note' | 'alert' }>) {
  return (
    <div className="border-b border-line bg-raised">
      <div className="shell-frame flex flex-wrap items-center gap-3 py-2 text-metadata" role={role}>
        {children}
      </div>
    </div>
  );
}

export function StatusBadge({ children, tone = 'neutral' }: PropsWithChildren<{
  tone?: 'neutral' | 'success' | 'warning' | 'danger';
}>) {
  const text = { neutral: 'text-text-muted', success: 'text-success', warning: 'text-warning', danger: 'text-danger' };
  const badge = 'inline-flex rounded-full border border-line bg-raised px-3 py-1 text-metadata';
  return <span className={`${badge} ${text[tone]}`}>
    {children}
  </span>;
}

export function ProgressBar({ className = '', ...props }: ComponentPropsWithoutRef<'progress'>) {
  return <progress {...props} className={`yuume-progress h-2 w-full ${className}`} />;
}
