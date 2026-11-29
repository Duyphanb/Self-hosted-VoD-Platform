export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

const variants: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-accent text-on-accent hover:bg-accent-hover',
  secondary: 'border-control-boundary bg-surface text-text hover:bg-raised',
  danger: 'border-transparent bg-danger-solid text-on-solid hover:brightness-110',
  ghost: 'border-transparent text-text hover:bg-raised'
};

export function buttonClass(variant: ButtonVariant) {
  return 'inline-flex min-h-9 min-w-6 items-center justify-center rounded-control border px-4 py-2 text-metadata '
    + 'font-semibold disabled:cursor-not-allowed disabled:border-line disabled:bg-raised disabled:text-disabled-text '
    + variants[variant];
}

// Existing consumers migrate as their screens adopt the button primitives.
export const primaryButtonClass = buttonClass('primary');
export const secondaryButtonClass = buttonClass('secondary');
