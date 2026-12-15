/**
 * Toast / error centre. Every message carries an optional recovery action
 * ("Retry", "Load demo", "Open help"), so a failure never dead-ends in a status
 * line the user has already missed.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";

export type ToastKind = "info" | "success" | "error";

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: string;
  kind: ToastKind;
  message: string;
  action?: ToastAction;
  /** ms; 0 keeps the toast until dismissed. Errors default to sticky. */
  timeout?: number;
}

export interface ToastInput {
  kind?: ToastKind;
  message: string;
  action?: ToastAction;
  timeout?: number;
}

let toastSeq = 0;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismiss = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (input: ToastInput) => {
      const kind = input.kind || "info";
      const id = `toast-${++toastSeq}`;
      const timeout = input.timeout ?? (kind === "error" ? 0 : 4200);
      const toast: Toast = { id, kind, message: input.message, action: input.action, timeout };
      setToasts((prev) => [...prev.slice(-3), toast]);
      if (timeout > 0) {
        const timer = window.setTimeout(() => dismiss(id), timeout);
        timersRef.current.set(id, timer);
      }
      return id;
    },
    [dismiss]
  );

  const clear = useCallback(() => {
    timersRef.current.forEach((timer) => window.clearTimeout(timer));
    timersRef.current.clear();
    setToasts([]);
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  return { toasts, push, dismiss, clear };
}

interface ToastCenterProps {
  toasts: Toast[];
  onDismiss: (id: string) => void;
}

export const ToastCenter: React.FC<ToastCenterProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div className="cl-toasts" aria-label="Notifications">
      {toasts.map((toast) => (
        <div key={toast.id} className={`cl-toast cl-toast-${toast.kind}`}>
          <span className="cl-toast-bar" aria-hidden="true" />
          <div className="cl-toast-body">
            <div className="cl-toast-kind">
              {toast.kind === "error" ? "Error" : toast.kind === "success" ? "Done" : "Info"}
            </div>
            <div className="cl-toast-message">{toast.message}</div>
          </div>
          {toast.action && (
            <button
              className="cl-toast-action"
              onClick={() => {
                toast.action?.run();
                onDismiss(toast.id);
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button className="cl-toast-close" onClick={() => onDismiss(toast.id)} aria-label="Dismiss notification">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <line x1="5" y1="5" x2="19" y2="19" />
              <line x1="19" y1="5" x2="5" y2="19" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
};
