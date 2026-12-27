import type { ReactNode } from 'react';
import { Logo } from './Logo';
import { cx } from '../lib/utils';

export function Spinner({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cx('spinner', className)}
      style={{ width: size, height: size }}
      role="status"
      aria-label="Loading"
    />
  );
}

export function FullPageLoader({ label = 'Loading LetzMail…' }: { label?: string }) {
  return (
    <div className="fullpage-loader">
      <div className="fullpage-loader-inner">
        <Logo size={44} />
        <div className="fullpage-loader-bar">
          <span />
        </div>
        <p>{label}</p>
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  children,
  className,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx('empty-state', className)}>
      <div className="empty-state-icon">{icon}</div>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {children && <div className="empty-state-actions">{children}</div>}
    </div>
  );
}
