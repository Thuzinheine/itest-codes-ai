/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Compact Google account control for the phone header.
 *
 * The old top-bar chip printed the full Gmail address beside the page title,
 * which crowded the 64px header on iPhone/Android. Phones now show only the
 * avatar (with a signed-in dot); tapping it reveals the account name, email
 * and the sign-out action in a small menu. Hidden from md and up, where the
 * sidebar footer already carries the full account card.
 */

import { useEffect, useId, useRef, useState } from "react";
import { LogOut } from "lucide-react";

export interface MobileAccountMenuProps {
  user: {
    displayName?: string | null;
    email?: string | null;
    photoURL?: string | null;
  };
  isLight: boolean;
  language: "mm" | "en";
  onSignOut: () => void;
}

export function MobileAccountMenu({
  user,
  isLight,
  language,
  onSignOut,
}: MobileAccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = `mobile-account-menu-${useId().replace(/:/g, "")}`;

  const displayName =
    user.displayName?.trim() || user.email?.split("@")[0]?.trim() || (language === "mm" ? "Google အကောင့်" : "Google Account");
  const email = user.email?.trim() || "";
  const initial = (displayName[0] || email[0] || "G").toUpperCase();
  const showPhoto = Boolean(user.photoURL && !avatarFailed);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user.photoURL]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const avatarTone = isLight
    ? "border-emerald-500/30 bg-emerald-50 text-emerald-700"
    : "border-emerald-500/40 bg-emerald-500/15 text-emerald-400";

  return (
    <div ref={rootRef} className="relative shrink-0 md:hidden">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={
          language === "mm"
            ? `${displayName} — Google အကောင့် လှုပ်ရှားမှုများ`
            : `${displayName} — Google account actions`
        }
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        className={`relative inline-flex h-11 w-11 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
          open
            ? isLight
              ? "bg-slate-100"
              : "bg-slate-800"
            : isLight
            ? "hover:bg-slate-100"
            : "hover:bg-slate-800/80"
        }`}
      >
        <span
          className={`relative flex h-9 w-9 items-center justify-center overflow-hidden rounded-full border text-xs font-bold ${avatarTone}`}
        >
          {showPhoto ? (
            <img
              src={user.photoURL || ""}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setAvatarFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <span>{initial}</span>
          )}
        </span>
        <span
          aria-hidden="true"
          className={`absolute bottom-1 right-1 h-2.5 w-2.5 rounded-full border-2 bg-emerald-500 ${
            isLight ? "border-white" : "border-slate-900"
          }`}
        />
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={language === "mm" ? "Google အကောင့်" : "Google account"}
          className={`absolute right-0 top-[calc(100%+0.75rem)] z-40 w-[min(17rem,calc(100vw-3rem))] rounded-2xl border p-2 shadow-2xl animate-fadeIn ${
            isLight
              ? "border-slate-200 bg-white shadow-slate-900/15"
              : "border-slate-700/80 bg-slate-900 shadow-black/50"
          }`}
        >
          <div className="flex items-center gap-3 px-2 py-2">
            <span
              className={`flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border text-sm font-bold ${avatarTone}`}
            >
              {showPhoto ? (
                <img
                  src={user.photoURL || ""}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                <span>{initial}</span>
              )}
            </span>
            <div className="min-w-0">
              <p className={`truncate text-sm font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
                {displayName}
              </p>
              {email && (
                <p className={`truncate text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                  {email}
                </p>
              )}
            </div>
          </div>

          <div className={`my-1.5 h-px ${isLight ? "bg-slate-200" : "bg-slate-800"}`} />

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSignOut();
            }}
            className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
              isLight ? "text-red-600 hover:bg-red-50" : "text-red-400 hover:bg-red-500/10"
            }`}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {language === "mm" ? "Google အကောင့်မှ ထွက်ရန်" : "Sign out of Google"}
          </button>
        </div>
      )}
    </div>
  );
}
