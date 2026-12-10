/** Small presentational building blocks for the admin page. */
import { useEffect, useRef, type ReactNode } from 'react';
import type { Band } from '../types.ts';

export function Dialog(props: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (props.open && !d.open) d.showModal();
    if (!props.open && d.open) d.close();
  }, [props.open]);
  return (
    <dialog
      ref={ref}
      className={`adm-dialog${props.wide ? ' adm-dialog--wide' : ''}`}
      onClose={props.onClose}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) props.onClose(); // backdrop click
      }}
      aria-labelledby="adm-dialog-title"
    >
      {props.open && (
        <div className="adm-dialog__body">
          <header className="adm-dialog__head">
            <h3 id="adm-dialog-title">{props.title}</h3>
            <button type="button" className="adm-icon-btn" onClick={props.onClose} aria-label="Close">
              ×
            </button>
          </header>
          <div className="adm-dialog__content">{props.children}</div>
          {props.footer && <footer className="adm-dialog__foot">{props.footer}</footer>}
        </div>
      )}
    </dialog>
  );
}

export function BandBadge({ band }: { band: Band | null | undefined }) {
  if (!band) return <span className="adm-muted">—</span>;
  return <span className={`adm-badge adm-band-${band}`}>{band}</span>;
}

export function SourceBadge({ source }: { source: string }) {
  return <span className={`adm-badge adm-src-${source}`}>{source}</span>;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="adm-spinner" role="status">
      <span className="adm-spinner__dot" aria-hidden="true" />
      {label ?? 'Loading…'}
    </span>
  );
}

export function ErrorBanner({ message, onRetry, onDismiss }: { message: string; onRetry?: () => void; onDismiss?: () => void }) {
  return (
    <div className="adm-alert adm-alert--error" role="alert">
      <span>{message}</span>
      <span className="adm-alert__actions">
        {onRetry && (
          <button type="button" className="adm-btn adm-btn--small" onClick={onRetry}>
            Retry
          </button>
        )}
        {onDismiss && (
          <button type="button" className="adm-icon-btn" onClick={onDismiss} aria-label="Dismiss">
            ×
          </button>
        )}
      </span>
    </div>
  );
}

export function Notice({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDismiss, 6000);
    return () => clearTimeout(t);
  }, [message, onDismiss]);
  return (
    <div className="adm-alert adm-alert--ok" role="status">
      <span>{message}</span>
      <button type="button" className="adm-icon-btn" onClick={onDismiss} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
