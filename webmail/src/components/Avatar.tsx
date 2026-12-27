import { avatarColorFor, cx, initialsFor } from '../lib/utils';

interface AvatarProps {
  name?: string;
  email?: string;
  color?: string | null;
  size?: number;
  className?: string;
}

export function Avatar({ name, email, color, size = 32, className }: AvatarProps) {
  const seed = email || name || '?';
  const background = color || avatarColorFor(seed);
  const initials = initialsFor(name || '', email);
  return (
    <span
      className={cx('avatar', className)}
      style={{
        width: size,
        height: size,
        background,
        fontSize: Math.max(10, Math.round(size * 0.36)),
      }}
      aria-hidden="true"
      title={name || email}
    >
      {initials}
    </span>
  );
}
