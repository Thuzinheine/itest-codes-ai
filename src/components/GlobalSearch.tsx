/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Site-wide search for the top bar.
 *
 * The app has no server-side index, so App passes every searchable thing in as
 * a flat `hits` array (pages, teams, scanned rows, saved history) and this
 * component only filters, groups and renders it. Keeping the data ownership in
 * App means the index is rebuilt whenever the underlying records change and no
 * stale copy can drift out of sync.
 *
 * Keyboard: ↑/↓ move, Enter opens, Esc clears. The result list closes on an
 * outside click so it never traps the pointer.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { FileText, History as HistoryIcon, LayoutDashboard, Search, Users, X } from "lucide-react";
import type { AppTab } from "./Sidebar";

export type SearchKind = "page" | "team" | "scan" | "history";

export interface SearchHit {
  id: string;
  kind: SearchKind;
  tab: AppTab;
  /** Main line shown in the result row. */
  label: string;
  /** Secondary line: league, date, source table. */
  sub?: string;
  /** Extra text that should match but is not displayed (aliases, league…). */
  terms?: string;
  /** Applied to the destination page when it has a filter box. */
  query?: string;
  /** Scanned rows remember which of the two tables they came from. */
  scanSource?: "local" | "online";
}

interface GlobalSearchProps {
  hits: SearchHit[];
  language: "mm" | "en";
  isLight: boolean;
  onSelect: (hit: SearchHit) => void;
  className?: string;
  autoFocus?: boolean;
}

const KIND_ICON = {
  page: LayoutDashboard,
  team: Users,
  scan: FileText,
  history: HistoryIcon,
} as const;

const KIND_LABEL = {
  page: { mm: "စာမျက်နှာ", en: "Page" },
  team: { mm: "အသင်း", en: "Team" },
  scan: { mm: "စကန်ရလဒ်", en: "Scan" },
  history: { mm: "မှတ်တမ်း", en: "History" },
} as const;

export function GlobalSearch({
  hits,
  language,
  isLight,
  onSelect,
  className = "",
  autoFocus = false,
}: GlobalSearchProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return hits
      .filter((hit) => `${hit.label} ${hit.sub || ""} ${hit.terms || ""}`.toLowerCase().includes(q))
      .slice(0, 12);
  }, [hits, query]);

  // Reset the highlighted row whenever the result set changes under it.
  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const choose = (hit: SearchHit) => {
    onSelect(hit);
    setQuery("");
    setOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActive((index) => Math.min(index + 1, Math.max(results.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      if (results[active]) {
        event.preventDefault();
        choose(results[active]);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
      setQuery("");
      inputRef.current?.blur();
    }
  };

  const fieldLook = isLight
    ? "bg-white border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
    : "bg-slate-900 border-slate-800 text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:ring-2 focus:ring-emerald-500/20";

  const menuLook = isLight
    ? "bg-white border-slate-200 shadow-xl shadow-slate-900/10"
    : "bg-slate-900 border-slate-800 shadow-xl shadow-black/40";

  return (
    <div ref={boxRef} className={`relative ${className}`}>
      <Search
        aria-hidden="true"
        className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 ${
          isLight ? "text-slate-400" : "text-slate-500"
        }`}
      />
      <input
        ref={inputRef}
        type="text"
        inputMode="search"
        role="combobox"
        aria-expanded={open && results.length > 0}
        aria-controls="global-search-results"
        aria-autocomplete="list"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        placeholder={language === "mm" ? "တစ်ခုခု ရှာရန်…" : "Search…"}
        className={`h-11 md:h-btn w-full rounded-btn border pl-9 pr-11 md:pr-9 text-sm outline-none transition ${fieldLook}`}
      />
      {query && (
        <button
          type="button"
          onClick={() => {
            setQuery("");
            setOpen(false);
            inputRef.current?.focus();
          }}
          aria-label={language === "mm" ? "ရှာစကား ရှင်းမည်" : "Clear search"}
          className={`absolute right-1 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg transition md:right-1.5 md:h-auto md:w-auto md:p-1.5 ${
            isLight ? "text-slate-400 hover:bg-slate-100 hover:text-slate-700" : "text-slate-500 hover:bg-slate-800 hover:text-slate-200"
          }`}
        >
          <X className="h-4 w-4" />
        </button>
      )}

      {open && query.trim() && (
        <div
          id="global-search-results"
          role="listbox"
          className={`absolute left-0 right-0 top-full z-50 mt-2 max-h-96 overflow-y-auto rounded-xl border p-1.5 ${menuLook}`}
        >
          {results.length === 0 ? (
            <p className={`px-3 py-6 text-center text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
              {language === "mm" ? `"${query}" နှင့် ကိုက်ညီသည့် ရလဒ် မတွေ့ပါ` : `No results for "${query}"`}
            </p>
          ) : (
            results.map((hit, index) => {
              const Icon = KIND_ICON[hit.kind];
              const selected = index === active;
              return (
                <button
                  key={hit.id}
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => choose(hit)}
                  className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition md:min-h-0 ${
                    selected
                      ? isLight
                        ? "bg-slate-100"
                        : "bg-slate-800"
                      : isLight
                      ? "hover:bg-slate-50"
                      : "hover:bg-slate-800/60"
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      isLight ? "bg-slate-100 text-slate-500" : "bg-slate-800 text-slate-400"
                    }`}
                  >
                    <Icon className="h-4 w-4" strokeWidth={2.2} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{hit.label}</span>
                    {hit.sub && (
                      <span
                        className={`block truncate text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}
                      >
                        {hit.sub}
                      </span>
                    )}
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      isLight ? "bg-slate-100 text-slate-600" : "bg-slate-800 text-slate-300"
                    }`}
                  >
                    {KIND_LABEL[hit.kind][language]}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
