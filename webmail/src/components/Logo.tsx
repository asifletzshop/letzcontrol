import { cx } from '../lib/utils';

interface LogoProps {
  size?: number;
  variant?: 'full' | 'mark';
  inverted?: boolean;
  className?: string;
}

/** Brand mark: a cobalt tile with a white bolt and an amber spark. */
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={cx('logo-mark', className)}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="letz-mark-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5270ff" />
          <stop offset="1" stopColor="#2743df" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9.5" fill="url(#letz-mark-grad)" />
      <path d="M18.4 5.6 8.6 18.1h5.9l-1 8.3 10-12.9h-6l.9-7.9Z" fill="#ffffff" />
      <circle cx="24.2" cy="23.4" r="3.3" fill="#ffd36e" />
    </svg>
  );
}

export function Logo({ size = 32, variant = 'full', inverted = false, className }: LogoProps) {
  return (
    <span className={cx('logo', inverted && 'logo-inverted', className)}>
      <LogoMark size={size} />
      {variant === 'full' && (
        <span className="logo-word" style={{ fontSize: Math.round(size * 0.72) }}>
          LetzMail
        </span>
      )}
    </span>
  );
}
