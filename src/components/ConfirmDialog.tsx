/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * In-app confirmation dialog for destructive or irreversible actions.
 *
 * Replaces window.confirm(), which draws the browser's own unstyled prompt and
 * ignores the app's light/dark theme. Focus starts on Cancel so Enter or an
 * accidental tap never deletes anything; Escape, the backdrop and Cancel all
 * dismiss without running onConfirm.
 */

import { useEffect, useId, useRef, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

export type ConfirmDialogTone = "danger" | "primary";

export interface ConfirmDialogProps {
  open: boolean;
  isLight: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  tone?: ConfirmDialogTone;
  icon?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  isLight,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = "danger",
  icon,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId().replace(/:/g, "");
  const descriptionId = useId().replace(/:/g, "");
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Keep the latest handler without re-running the mount effect (and stealing
  // focus back) on every parent render.
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    const previousPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      const currentPadding = Number.parseFloat(window.getComputedStyle(document.body).paddingRight) || 0;
      document.body.style.paddingRight = `${currentPadding + scrollbarWidth}px`;
    }

    const focusTimer = window.setTimeout(() => cancelRef.current?.focus(), 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancelRef.current();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !panelRef.current.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !panelRef.current.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPaddingRight;
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
    };
  }, [open]);

  if (!open) return null;

  const isDanger = tone === "danger";
  const iconTone = isDanger
    ? isLight
      ? "border-red-200 bg-red-50 text-red-600 ring-red-500/10"
      : "border-red-500/30 bg-red-500/10 text-red-400 ring-red-500/10"
    : isLight
    ? "border-emerald-200 bg-emerald-50 text-emerald-600 ring-emerald-500/10"
    : "border-emerald-500/30 bg-emerald-500/10 text-emerald-400 ring-emerald-500/10";

  return (
    <div
      className="confirm-dialog-backdrop fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-[3px] sm:items-center sm:p-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className={`confirm-dialog-panel max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto overscroll-contain rounded-3xl border shadow-2xl ${
          isLight
            ? "border-slate-200 bg-white shadow-slate-900/20"
            : "border-slate-700/80 bg-slate-900 shadow-black/60"
        }`}
      >
        <div className="px-5 pb-5 pt-6 sm:px-6 sm:pb-6 sm:pt-7">
          <div className="flex flex-col items-center text-center">
            <div className={`mb-4 flex h-14 w-14 items-center justify-center rounded-full border ring-8 ${iconTone}`}>
              {icon ?? <AlertTriangle className="h-6 w-6" />}
            </div>
            <h2
              id={titleId}
              className={`text-lg font-bold leading-snug tracking-tight ${
                isLight ? "text-slate-900" : "text-white"
              }`}
            >
              {title}
            </h2>
            <p
              id={descriptionId}
              className={`mt-2 max-w-xs text-sm leading-relaxed ${
                isLight ? "text-slate-600" : "text-slate-300"
              }`}
            >
              {description}
            </p>
          </div>

          <div className="mt-6 flex flex-col-reverse gap-2.5 sm:flex-row">
            <button
              ref={cancelRef}
              type="button"
              onClick={onCancel}
              className={`inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border px-4 py-2.5 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 focus-visible:ring-offset-2 ${
                isLight
                  ? "border-slate-300 bg-white text-slate-700 hover:bg-slate-50 focus-visible:ring-offset-white"
                  : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 focus-visible:ring-offset-slate-900"
              }`}
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className={`inline-flex min-h-11 flex-1 items-center justify-center rounded-xl px-4 py-2.5 text-sm font-bold shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${
                isDanger
                  ? `bg-red-600 text-white hover:bg-red-500 active:bg-red-700 focus-visible:ring-red-400 ${
                      isLight ? "focus-visible:ring-offset-white" : "focus-visible:ring-offset-slate-900"
                    }`
                  : `bg-emerald-500 text-slate-950 hover:bg-emerald-400 active:bg-emerald-600 focus-visible:ring-emerald-400 ${
                      isLight ? "focus-visible:ring-offset-white" : "focus-visible:ring-offset-slate-900"
                    }`
              }`}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
