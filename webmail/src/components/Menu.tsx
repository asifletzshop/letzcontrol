import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../lib/utils';

export type MenuEntry =
  | {
      type?: 'item';
      label: string;
      icon?: ReactNode;
      onClick?: () => void;
      danger?: boolean;
      disabled?: boolean;
      hint?: string;
    }
  | { type: 'divider' }
  | { type: 'header'; label: string };

interface MenuProps {
  items: MenuEntry[];
  trigger: (state: { open: boolean; toggle: () => void; close: () => void }) => ReactNode;
  align?: 'start' | 'end';
  width?: number;
  className?: string;
  label?: string;
}

interface Coords {
  top: number;
  left: number;
  minWidth: number;
  ready: boolean;
}

/**
 * A small popover menu rendered into a portal so it never clips inside
 * scrolling lists or cards. Closes on outside click, Escape, scroll or resize.
 */
export function Menu({ items, trigger, align = 'end', width, className, label }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<Coords>({ top: 0, left: 0, minWidth: 0, ready: false });
  const anchorRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen((value) => !value), []);

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    const rect = anchor.getBoundingClientRect();
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    let left = align === 'end' ? rect.right - menuWidth : rect.left;
    left = Math.min(Math.max(8, left), window.innerWidth - menuWidth - 8);
    let top = rect.bottom + 6;
    if (top + menuHeight > window.innerHeight - 8) {
      top = Math.max(8, rect.top - menuHeight - 6);
    }
    setCoords({
      top,
      left,
      minWidth: Math.round(Math.min(Math.max(rect.width, width ?? 0), window.innerWidth - 16)),
      ready: true,
    });
  }, [align, width]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place, items.length]);

  useEffect(() => {
    if (!open) {
      setCoords((c) => ({ ...c, ready: false }));
      return;
    }
    const handlePointer = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    const handleScroll = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return;
      setOpen(false);
    };
    const handleResize = () => setOpen(false);
    document.addEventListener('mousedown', handlePointer, true);
    document.addEventListener('touchstart', handlePointer, true);
    document.addEventListener('keydown', handleKey, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handlePointer, true);
      document.removeEventListener('touchstart', handlePointer, true);
      document.removeEventListener('keydown', handleKey, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [open]);

  return (
    <>
      <span ref={anchorRef} className={cx('menu-anchor', className)}>
        {trigger({ open, toggle, close })}
      </span>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="menu-pop"
            role="menu"
            aria-label={label}
            style={{
              top: coords.top,
              left: coords.left,
              minWidth: coords.minWidth || undefined,
              visibility: coords.ready ? 'visible' : 'hidden',
            }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {items.map((entry, index) => {
              if (entry.type === 'divider') {
                return <div key={`divider-${index}`} className="menu-divider" role="separator" />;
              }
              if (entry.type === 'header') {
                return (
                  <div key={`header-${index}`} className="menu-header">
                    {entry.label}
                  </div>
                );
              }
              return (
                <button
                  key={`${entry.label}-${index}`}
                  type="button"
                  role="menuitem"
                  className={cx('menu-item', entry.danger && 'is-danger')}
                  disabled={entry.disabled}
                  onClick={() => {
                    if (entry.disabled) return;
                    setOpen(false);
                    entry.onClick?.();
                  }}
                >
                  {entry.icon && <span className="menu-item-icon">{entry.icon}</span>}
                  <span className="menu-item-label">{entry.label}</span>
                  {entry.hint && <span className="menu-item-hint">{entry.hint}</span>}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
