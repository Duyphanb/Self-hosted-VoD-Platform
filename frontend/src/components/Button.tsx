import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { buttonClass, type ButtonVariant } from './buttonStyles';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', loading, disabled, type = 'button', className = '', ...props }, ref
) {
  return <button {...props} aria-busy={loading || props['aria-busy']} className={`${buttonClass(variant)} ${className}`}
    disabled={disabled || loading} ref={ref} type={type} />;
});

export const LinkButton = forwardRef<HTMLAnchorElement, LinkProps & { variant?: ButtonVariant }>(function LinkButton(
  { variant = 'primary', className = '', ...props }, ref
) {
  return <Link {...props} className={`${buttonClass(variant)} ${className}`} ref={ref} />;
});
