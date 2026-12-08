import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { buttonClass, type ButtonSize, type ButtonVariant } from './buttonStyles';

interface ButtonAppearance {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, ButtonAppearance {
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size, loading, disabled, type = 'button', className = '', ...props }, ref
) {
  return <button {...props} aria-busy={loading || props['aria-busy']}
    className={`${buttonClass(variant, size)} ${className}`}
    disabled={disabled || loading} ref={ref} type={type} />;
});

export const LinkButton = forwardRef<HTMLAnchorElement, LinkProps & ButtonAppearance>(function LinkButton(
  { variant = 'primary', size, className = '', ...props }, ref
) {
  return <Link {...props} className={`${buttonClass(variant, size)} ${className}`} ref={ref} />;
});
