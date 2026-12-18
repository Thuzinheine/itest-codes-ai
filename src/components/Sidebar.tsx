/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Navigation drawer.
 *
 * Sizes follow the admin-shell standard: 256px expanded, 72px collapsed to an
 * icon rail, 40px items on a 8px grid (44px on touch), 8px inset so the active
 * pill floats clear of the edge. Brand sits on top, destinations in the middle,
 * API-key status + Settings at the foot.
 *
 * It used to live inline in App.tsx as six near-identical <button> blocks, so
 * every spacing tweak had to be repeated six times and one missed copy was
 * enough to look misaligned. Items come from a single array now, and every
 * measurement comes from the shell tokens in index.css.
 */

import { useState } from "react";
import {
  ArrowRightLeft,
  ChevronRight,
  History,
  Key,
  LayoutDashboard,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Scale,
  ScanText,
  Settings as SettingsIcon,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type AppTab = "dashboard" | "scan" | "compare" | "history" | "teamNames" | "settings";

type BadgeTone = "emerald" | "amber" | "neutral";

interface NavItem {
  id: AppTab;
  icon: LucideIcon;
  labelKey?: string;
  /** Only the team-names entry is not in the translation dictionary. */
  labelText?: string;
  count?: number;
  tone?: BadgeTone;
  /** Dashboard gets a chevron instead of a counter. */
  chevron?: boolean;
}

export interface SidebarProps {
  language: "mm" | "en";
  isLight: boolean;
  activeTab: AppTab;
  mobileMenuOpen: boolean;
  /** Opens or closes the full drawer below md. */
  onToggleMobile: () => void;
  /** Collapses the drawer to the icon rail at md and up. */
  onToggleCollapse: () => void;
  onSelect: (tab: AppTab) => void;
  t: (key: string) => string;
  /** Icon-only rail on desktop. Mobile always shows the full drawer. */
  collapsed: boolean;
  /** Counters shown at the right edge of the relevant items. */
  scanCount: number;
  compareCount: number;
  historyCount: number;
  teamCount: number;
  apiProvider: "gemini" | "openrouter";
  keyActive: boolean;
  maskedKey: string;
  googleUser?: {
    displayName?: string | null;
    email?: string | null;
    photoURL?: string | null;
  } | null;
  onGoogleSignOut?: () => void;
}

const ACTIVE_ITEM =
  "bg-emerald-500 text-slate-950 font-bold shadow-md shadow-emerald-500/20";

/** Item background + label colour when the item is not the current page. */
function idleItem(isLight: boolean): string {
  return isLight ? "hover:bg-slate-100 text-slate-700" : "hover:bg-slate-800/80 text-slate-200";
}

const BADGE_TONE: Record<BadgeTone, { light: string; dark: string }> = {
  emerald: { light: "bg-emerald-50 text-emerald-700", dark: "bg-emerald-500/20 text-emerald-500" },
  amber: { light: "bg-amber-50 text-amber-700", dark: "bg-amber-500/20 text-amber-500" },
  neutral: { light: "bg-slate-200 text-slate-700", dark: "bg-slate-700 text-slate-300" },
};

export function Sidebar({
  language,
  isLight,
  activeTab,
  mobileMenuOpen,
  onToggleMobile,
  onToggleCollapse,
  onSelect,
  t,
  collapsed,
  scanCount,
  compareCount,
  historyCount,
  teamCount,
  apiProvider,
  keyActive,
  maskedKey,
  googleUser,
  onGoogleSignOut,
}: SidebarProps) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const profileName = googleUser?.displayName?.trim() || googleUser?.email?.split("@")[0] || "Google Account";
  const profileEmail = googleUser?.email?.trim() || "";
  const profileInitial = (profileName[0] || profileEmail[0] || "G").toUpperCase();
  const items: NavItem[] = [
    { id: "dashboard", icon: LayoutDashboard, labelKey: "dash", chevron: true },
    { id: "scan", icon: ScanText, labelKey: "scan", count: scanCount, tone: "emerald" },
    { id: "compare", icon: Scale, labelKey: "compare", count: compareCount, tone: "amber" },
    { id: "history", icon: History, labelKey: "history", count: historyCount, tone: "neutral" },
    {
      id: "teamNames",
      icon: Users,
      labelText: language === "mm" ? "အသင်းနာမည်များ" : "Team Names",
      count: teamCount,
      tone: "neutral",
    },
    { id: "settings", icon: SettingsIcon, labelKey: "settings", chevron: true },
  ];

  const labelOf = (item: NavItem) => item.labelText ?? t(item.labelKey || "");

  /** Fixed 44px height with unified padding; left 44x44 icon slot stays stationary during rail collapse. */
  const itemBase =
    "group relative w-full h-12 md:h-11 flex items-center rounded-xl font-bold text-sm transition-colors duration-150";

  const openLabel = language === "mm" ? "ဘေးဘက်ဘားကို ဖွင့်" : "Open sidebar";
  const closeLabel = language === "mm" ? "ဘေးဘက်ဘားကို ပိတ်" : "Close sidebar";

  /** Display is set per button: a base `inline-flex` here would beat `hidden`
   *  and leak the desktop toggle onto mobile. */
  const toggleButton = `group relative h-11 w-11 items-center justify-center rounded-xl shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
    isLight
      ? "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
      : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
  }`;

  /** Below the button while the drawer is wide; beside the rail when collapsed,
   *  so the pill never covers the labels it is describing. */
  const tooltipPosition = collapsed
    ? "top-full right-0 mt-2 md:left-full md:right-auto md:top-1/2 md:mt-0 md:ml-3 md:-translate-y-1/2"
    : "top-full right-0 mt-2";

  const tooltipLook = `pointer-events-none absolute z-50 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold opacity-0 shadow-lg transition-opacity duration-150 group-hover:delay-100 group-hover:opacity-100 group-focus-visible:opacity-100 ${
    isLight ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-900"
  }`;

  const easeRail = "ease-[cubic-bezier(0.22,1,0.36,1)]";

  return (
    <aside
      id="app-drawer"
      className={`w-full border-r shrink-0 flex flex-col will-change-[width] transition-[width,background-color,border-color] duration-[220ms] ${easeRail} z-30 md:h-screen ${
        collapsed ? "md:w-sidebar-collapsed" : "md:w-sidebar"
      } ${isLight ? "bg-white border-slate-200 shadow-sm" : "bg-slate-900 border-slate-800"}`}
    >
      {/* Brand block shares the same 14px (px-3.5) horizontal inset as nav/footer
          so collapsing gently glides the toggle into the exact 44px center axis. */}
      <div
        className={`h-header px-3.5 border-b flex items-center shrink-0 ${
          isLight ? "border-slate-200" : "border-slate-800/60"
        }`}
      >
        <div className="min-w-0 flex-1 overflow-hidden">
          <div
            className={`flex w-full md:w-[216px] items-center gap-2.5 pr-2 whitespace-nowrap transition-[opacity,transform] duration-200 ${easeRail} ${
              collapsed ? "md:opacity-0 md:-translate-x-2 md:pointer-events-none" : "opacity-100 translate-x-0"
            }`}
          >
            <div className="h-9 w-9 rounded-lg bg-gradient-to-tr from-emerald-600 to-teal-400 flex items-center justify-center shadow-md shadow-emerald-500/20 shrink-0">
              <ArrowRightLeft className="w-[18px] h-[18px] text-slate-950" strokeWidth={2.6} />
            </div>
            <div className="min-w-0">
              <h1
                className={`font-bold text-[13px] leading-tight truncate ${
                  isLight
                    ? "text-slate-900"
                    : "bg-gradient-to-r from-emerald-400 to-teal-200 bg-clip-text text-transparent"
                }`}
              >
                {t("appName")}
              </h1>
              <span
                className={`block text-[11px] font-medium leading-tight truncate ${
                  isLight ? "text-emerald-600" : "text-emerald-500"
                }`}
              >
                {t("appSub")}
              </span>
            </div>
          </div>
        </div>

        {/* Mobile: opens and closes the full drawer. */}
        <button
          type="button"
          onClick={onToggleMobile}
          aria-label={mobileMenuOpen ? closeLabel : openLabel}
          aria-expanded={mobileMenuOpen}
          aria-controls="app-drawer"
          className={`inline-flex md:hidden ml-auto ${toggleButton}`}
        >
          <span className="relative flex h-5 w-5 items-center justify-center">
            <PanelLeftClose
              aria-hidden="true"
              strokeWidth={2.2}
              className={`absolute h-5 w-5 transition-[transform,opacity] duration-200 ${
                mobileMenuOpen ? "opacity-100 scale-100" : "opacity-0 scale-75"
              }`}
            />
            <PanelLeftOpen
              aria-hidden="true"
              strokeWidth={2.2}
              className={`absolute h-5 w-5 transition-[transform,opacity] duration-200 ${
                mobileMenuOpen ? "opacity-0 scale-75" : "opacity-100 scale-100"
              }`}
            />
          </span>
          <span role="tooltip" className={`${tooltipPosition} ${tooltipLook}`}>
            {mobileMenuOpen ? closeLabel : openLabel}
          </span>
        </button>

        {/* Desktop: collapses the drawer to the icon rail. */}
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? openLabel : closeLabel}
          aria-expanded={!collapsed}
          aria-controls="app-drawer"
          className={`hidden md:inline-flex shrink-0 ${toggleButton}`}
        >
          <span className="relative flex h-5 w-5 items-center justify-center">
            <PanelLeftClose
              aria-hidden="true"
              strokeWidth={2.2}
              className={`absolute h-5 w-5 transition-[transform,opacity] duration-200 ${
                collapsed ? "opacity-0 scale-75" : "opacity-100 scale-100"
              }`}
            />
            <PanelLeftOpen
              aria-hidden="true"
              strokeWidth={2.2}
              className={`absolute h-5 w-5 transition-[transform,opacity] duration-200 ${
                collapsed ? "opacity-100 scale-100" : "opacity-0 scale-75"
              }`}
            />
          </span>
          <span role="tooltip" className={`${tooltipPosition} ${tooltipLook}`}>
            {collapsed ? openLabel : closeLabel}
          </span>
        </button>
      </div>

      <nav
        aria-label="Main"
        className={`px-3.5 py-3 flex-col gap-nav-gap flex-1 ${
          collapsed ? "overflow-y-auto md:overflow-visible" : "overflow-y-auto"
        } ${mobileMenuOpen ? "flex" : "hidden"} md:flex`}
      >
        {items.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          const tone = BADGE_TONE[item.tone || "neutral"];
          return (
            <button
              key={item.id}
              onClick={() => onSelect(item.id)}
              aria-current={active ? "page" : undefined}
              aria-label={collapsed ? labelOf(item) : undefined}
              className={`${itemBase} ${active ? ACTIVE_ITEM : idleItem(isLight)}`}
            >
              {/* Fixed 44x44 icon anchor: never shifts a pixel during collapse/expand */}
              <span className="flex h-12 md:h-11 w-11 shrink-0 items-center justify-center">
                <Icon className="w-5 h-5" strokeWidth={2.4} />
              </span>

              <span className="min-w-0 flex-1 overflow-hidden">
                <span
                  className={`flex w-full md:w-[216px] items-center justify-between gap-2 pr-3 whitespace-nowrap transition-[opacity,transform] duration-200 ${easeRail} ${
                    collapsed ? "md:opacity-0 md:-translate-x-1.5 md:pointer-events-none" : "opacity-100 translate-x-0"
                  }`}
                >
                  <span className="truncate">{labelOf(item)}</span>
                  <span className="flex items-center justify-end shrink-0">
                    {item.chevron ? (
                      <ChevronRight className="w-4 h-4 opacity-60" strokeWidth={2.6} />
                    ) : (
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-mono ${
                          active ? "bg-slate-950/20 text-slate-950" : isLight ? tone.light : tone.dark
                        }`}
                      >
                        {item.count ?? 0}
                      </span>
                    )}
                  </span>
                </span>
              </span>

              {collapsed && (
                <span role="tooltip" className={`hidden md:block ${tooltipPosition} ${tooltipLook}`}>
                  {labelOf(item)}
                  {!item.chevron && typeof item.count === "number" && item.count > 0 ? ` (${item.count})` : ""}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Foot: provider status + Google profile. */}
      <div
        className={`px-3.5 py-2.5 border-t shrink-0 ${
          mobileMenuOpen ? "block" : "hidden md:block"
        } ${isLight ? "border-slate-200" : "border-slate-800/60"}`}
      >
        <button
          onClick={() => onSelect("settings")}
          aria-label={
            keyActive
              ? `${apiProvider === "openrouter" ? "OpenRouter" : "Google Gemini"} · ${maskedKey}`
              : language === "mm"
              ? "API Key မရှိသေးပါ"
              : "No API key set"
          }
          className={`group relative w-full h-12 md:h-11 flex items-center rounded-xl text-left transition-colors duration-150 ${
            isLight ? "hover:bg-slate-100" : "hover:bg-slate-800/70"
          }`}
        >
          <span className="flex h-12 md:h-11 w-11 shrink-0 items-center justify-center">
            <span
              className={`relative flex items-center justify-center w-8 h-8 rounded-lg ${
                isLight ? "bg-slate-100 group-hover:bg-white" : "bg-slate-800 group-hover:bg-slate-700"
              }`}
            >
              <Key
                className={`w-4 h-4 ${
                  keyActive
                    ? isLight
                      ? "text-emerald-600"
                      : "text-emerald-500"
                    : isLight
                    ? "text-slate-400"
                    : "text-slate-500"
                }`}
                strokeWidth={2.6}
              />
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 ${
                  isLight ? "border-white" : "border-slate-900"
                } ${keyActive ? "bg-emerald-500" : isLight ? "bg-slate-300" : "bg-slate-600"}`}
              />
            </span>
          </span>

          <span className="min-w-0 flex-1 overflow-hidden">
            <span
              className={`flex w-full md:w-[216px] items-center justify-between gap-2 pr-2 whitespace-nowrap transition-[opacity,transform] duration-200 ${easeRail} ${
                collapsed ? "md:opacity-0 md:-translate-x-1.5 md:pointer-events-none" : "opacity-100 translate-x-0"
              }`}
            >
              <span className="min-w-0 flex-1">
                <span
                  className={`block text-xs font-bold leading-tight truncate ${
                    isLight ? "text-slate-800" : "text-slate-100"
                  }`}
                >
                  {apiProvider === "openrouter" ? "OpenRouter" : "Google Gemini"}
                </span>
                <span
                  className={`mt-0.5 block text-[11px] font-medium leading-tight truncate ${
                    keyActive
                      ? isLight
                        ? "text-slate-500 font-mono"
                        : "text-slate-400 font-mono"
                      : isLight
                      ? "text-amber-600"
                      : "text-amber-500"
                  }`}
                >
                  {keyActive ? maskedKey : language === "mm" ? "Key မရှိသေးပါ" : "No key set"}
                </span>
              </span>
              <ChevronRight className="w-4 h-4 opacity-0 group-hover:opacity-60 transition-opacity shrink-0" />
            </span>
          </span>

          {collapsed && (
            <span role="tooltip" className={`hidden md:block ${tooltipPosition} ${tooltipLook}`}>
              {apiProvider === "openrouter" ? "OpenRouter" : "Google Gemini"} ·{" "}
              {keyActive ? maskedKey : language === "mm" ? "Key မရှိသေးပါ" : "No key set"}
            </span>
          )}
        </button>

        {googleUser && (
          <div
            className={`mt-2 pt-2 border-t ${
              isLight ? "border-slate-200/80" : "border-slate-800/80"
            }`}
          >
            <div
              className={`group relative h-12 md:h-11 flex items-center rounded-xl transition-[background-color,box-shadow] duration-200 ${
                collapsed
                  ? isLight
                    ? "bg-slate-50/90 ring-1 ring-inset ring-slate-200/70 md:bg-transparent md:ring-transparent"
                    : "bg-slate-950/60 ring-1 ring-inset ring-slate-800/80 md:bg-transparent md:ring-transparent"
                  : isLight
                  ? "bg-slate-50/90 ring-1 ring-inset ring-slate-200/70"
                  : "bg-slate-950/60 ring-1 ring-inset ring-slate-800/80"
              }`}
            >
              <button
                type="button"
                onClick={collapsed ? onToggleCollapse : undefined}
                aria-label={`${profileName}${profileEmail ? ` (${profileEmail})` : ""}`}
                className={`relative flex h-12 md:h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors duration-150 ${
                  collapsed
                    ? isLight
                      ? "md:cursor-pointer md:hover:bg-slate-100"
                      : "md:cursor-pointer md:hover:bg-slate-800/80"
                    : "cursor-default"
                }`}
              >
                <span className="relative h-9 w-9 shrink-0">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full overflow-hidden border border-emerald-500/40 bg-emerald-500/15 text-xs font-bold text-emerald-500">
                    {googleUser.photoURL && !avatarFailed ? (
                      <img
                        src={googleUser.photoURL}
                        alt={profileName}
                        referrerPolicy="no-referrer"
                        onError={() => setAvatarFailed(true)}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span>{profileInitial}</span>
                    )}
                  </span>
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 bg-emerald-500 ${
                      isLight ? "border-white" : "border-slate-900"
                    }`}
                  />
                </span>
              </button>

              <div className="min-w-0 flex-1 overflow-hidden">
                <div
                  className={`flex w-full md:w-[216px] items-center gap-2 pr-2 whitespace-nowrap transition-[opacity,transform] duration-200 ${easeRail} ${
                    collapsed ? "md:opacity-0 md:-translate-x-1.5 md:pointer-events-none" : "opacity-100 translate-x-0"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-xs font-bold leading-tight truncate ${
                        isLight ? "text-slate-900" : "text-slate-100"
                      }`}
                    >
                      {profileName}
                    </p>
                    {profileEmail && (
                      <p
                        className={`mt-0.5 text-[11px] leading-tight truncate ${
                          isLight ? "text-slate-500" : "text-slate-400"
                        }`}
                      >
                        {profileEmail}
                      </p>
                    )}
                  </div>

                  {onGoogleSignOut && (
                    <button
                      type="button"
                      onClick={onGoogleSignOut}
                      title={language === "mm" ? "Google Sign Out လုပ်ရန်" : "Sign out of Google"}
                      aria-label={language === "mm" ? "Google Sign Out လုပ်ရန်" : "Sign out of Google"}
                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 ${
                        isLight
                          ? "text-slate-500 hover:bg-red-50 hover:text-red-600"
                          : "text-slate-400 hover:bg-red-500/15 hover:text-red-400"
                      }`}
                    >
                      <LogOut className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {collapsed && (
                <span role="tooltip" className={`hidden md:block ${tooltipPosition} ${tooltipLook}`}>
                  {profileName}
                  {profileEmail ? ` · ${profileEmail}` : ""}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
