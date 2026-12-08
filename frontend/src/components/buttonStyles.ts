export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'default' | 'compact' | 'icon';

const variants: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-accent text-on-accent hover:bg-accent-hover',
  secondary: 'border-control-boundary bg-surface text-text hover:bg-raised',
  danger: 'border-transparent bg-danger-solid text-on-solid hover:brightness-110',
  ghost: 'border-transparent text-text hover:bg-raised'
};

const sizes: Record<ButtonSize, string> = {
  default: 'min-h-9 px-4 py-2',
  compact: 'min-h-6 px-2 py-1',
  icon: 'min-h-6 px-1 py-0'
};

export function buttonClass(variant: ButtonVariant, size: ButtonSize = 'default') {
  return 'inline-flex min-w-6 items-center justify-center rounded-control border text-metadata '
    + 'font-semibold disabled:cursor-not-allowed disabled:border-line disabled:bg-raised disabled:text-disabled-text '
    + `${sizes[size]} ${variants[variant]}`;
}

// Existing consumers migrate as their screens adopt the button primitives.
export const primaryButtonClass = buttonClass('primary');
export const secondaryButtonClass = buttonClass('secondary');
