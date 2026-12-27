import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../lib/utils';

let modalSeq = 0;
let modalStack: number[] = [];
let lockCount = 0;
let originalOverflow = '';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
  className?: string;
  backdropClassName?: string;
  labelledBy?: string;
  dismissible?: boolean;
  /** Disable the default auto-focus of the first focusable element. */
  noAutoFocus?: boolean;
}

export function Modal({
  open,
  onClose,
  children,
  size = 'md',
  className,
  backdropClassName,
  labelledBy,
  dismissible = true,
  noAutoFocus = false,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(0);
  if (idRef.current === 0) idRef.current = ++modalSeq;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dismissRef = useRef(dismissible);
  dismissRef.current = dismissible;

  useEffect(() => {
    if (!open) return;
    const id = idRef.current;
    modalStack.push(id);
    if (lockCount === 0) {
      originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    lockCount += 1;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      if (panel.contains(document.activeElement)) return;
      if (!noAutoFocus) {
        const auto = panel.querySelector<HTMLElement>('[data-autofocus]');
        if (auto) {
          auto.focus();
          return;
        }
        const first = panel.querySelector<HTMLElement>(FOCUSABLE);
        if (first && !first.hasAttribute('data-no-autofocus')) {
          first.focus();
          return;
        }
      }
      panel.focus({ preventScroll: true });
    }, 30);

    const handleKey = (event: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== id) return;
      if (event.key === 'Escape') {
        if (dismissRef.current) {
          event.preventDefault();
          event.stopPropagation();
          onCloseRef.current();
        }
        return;
      }
      if (event.key === 'Tab') {
        const panel = panelRef.current;
        if (!panel) return;
        const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
          (node) => node.offsetParent !== null || node === document.activeElement
        );
        if (nodes.length === 0) {
          event.preventDefault();
          panel.focus();
          return;
        }
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey) {
          if (active === first || !panel.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKey, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', handleKey, true);
      modalStack = modalStack.filter((item) => item !== id);
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) document.body.style.overflow = originalOverflow;
      if (previouslyFocused && document.contains(previouslyFocused)) {
        try {
          previouslyFocused.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className={cx('modal-backdrop', backdropClassName)}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && dismissRef.current) onCloseRef.current();
      }}
    >
      <div
        ref={panelRef}
        className={cx('modal-panel', `modal-${size}`, className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}
