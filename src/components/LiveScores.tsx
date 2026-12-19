/**
 * Live scores page.
 *
 * One call to `/api/live-scores` per day, then everything else is local: the
 * competition picker and the team search filter the same array, so typing never
 * hits the network. While any match is in play the page refreshes itself every
 * 60s, but only while the tab is visible — a backgrounded phone should not keep
 * a radio awake fetching scores nobody is looking at.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Radio,
  RefreshCw,
  Search,
  Trophy,
  WifiOff,
  X,
} from "lucide-react";
import { apiFetch } from "../lib/apiFetch";
import {
  filterLiveMatches,
  leagueTier,
  LIVE_TEAM_LOGO_BASE,
  type LiveMatch,
  type LiveScoresPayload,
  type MatchStatus,
} from "../../lib/livescores";

interface LiveScoresProps {
  isLight: boolean;
  language: "mm" | "en";
}

/** Cached day payload plus the wall-clock time it was loaded. */
interface DayState {
  payload: LiveScoresPayload;
  stale: boolean;
  loadedAt: number;
}

const POLL_MS = 60_000;

/** Local `YYYY-MM-DD`, so "today" is the user's today, not UTC's. */
function localIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const base = new Date(y, m - 1, d);
  base.setDate(base.getDate() + days);
  return localIsoDate(base);
}

/**
 * Fade behind the strip arrows, so chips dissolve under the button instead of
 * ending on a hard cut. Kept out of the JSX because the gradient has to run the
 * opposite way on each side and that reads badly inline.
 */
function edgeFade(isLight: boolean, side: "left" | "right"): string {
  // The fade has to match whatever sits behind the strip — the page shell, not
  // the white card — or it shows as a pale block where it should be invisible.
  return side === "left"
    ? `bg-gradient-to-r ${isLight ? "from-slate-50 via-slate-50/85" : "from-slate-950 via-slate-950/85"} to-transparent`
    : `bg-gradient-to-l ${isLight ? "from-slate-50 via-slate-50/85" : "from-slate-950 via-slate-950/85"} to-transparent`;
}

/** "today" / "yesterday" / a weekday, in the user's language. */function describeDate(isoDate: string, language: "mm" | "en"): string {
  const today = localIsoDate(new Date());
  if (isoDate === today) return language === "mm" ? "ယနေ့" : "Today";
  if (isoDate === shiftDate(today, -1)) return language === "mm" ? "မနေ့" : "Yesterday";
  if (isoDate === shiftDate(today, 1)) return language === "mm" ? "မနက်ဖန်" : "Tomorrow";
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(language === "mm" ? "my-MM" : "en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/**
 * Local kick-off as a 12-hour clock with an AM/PM marker, e.g. "7:00 PM".
 *
 * Built from parts rather than via toLocaleTimeString because the Myanmar
 * locale spells the markers out ("နံနက်" / "ညနေ"), which is both longer than
 * the centre column and mixed-script next to Latin digits. AM/PM stays a
 * constant two characters in both languages, so the column keeps one width and
 * the time never wraps.
 *
 * No leading zero on the hour: "7:00 PM" is narrower than "07:00 PM", and the
 * width saved goes to the team names on either side.
 */
function kickoffTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
}

/**
 * Black or white, whichever reads on `hex`.
 *
 * Used for the initials badge, where the background is a colour supplied by
 * the fixture feed rather than one of our own. Takes #rgb or #rrggbb; anything
 * unparseable falls back to white, which is what the old code always used.
 */
function readableOn(hex: string): string {
  const raw = hex.trim().replace(/^#/, "");
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw;
  if (!/^[0-9a-f]{6}$/i.test(full)) return "#ffffff";
  const channel = (i: number) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  // Same crossover the WCAG rules imply: white wins below this luminance.
  return luminance > 0.179 ? "#0f172a" : "#ffffff";
}

/**
 * Memoised: the header hide-on-scroll state lives in App and re-renders it on
 * every show/hide toggle. Without memo, that re-rendered every fixture row of
 * this page while the reader was scrolling — the scroll jank on phones.
 */
export const LiveScores = memo(function LiveScores({ isLight, language }: LiveScoresProps) {
  const today = localIsoDate(new Date());
  const [date, setDate] = useState(today);
  const [days, setDays] = useState<Record<string, DayState>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leagueId, setLeagueId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [liveOnly, setLiveOnly] = useState(false);
  /** Leagues the reader folded shut. Kept per visit, not persisted. */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  /** Crests that returned 404, so the initials badge is used instead. */
  const [failedLogos, setFailedLogos] = useState<Set<string>>(() => new Set());
  const requestId = useRef(0);
  const chipStripRef = useRef<HTMLDivElement | null>(null);
  /** Which edges still hide chips, so the arrow buttons only appear when useful. */
  const [edges, setEdges] = useState({ left: false, right: false });

  const copy = useMemo(
    () => ({
      title: language === "mm" ? "Live ရလဒ်" : "Live Scores",
      subtitle:
        language === "mm"
          ? "ယနေ့နှင့် အနီးအနားရက်များရှိ ဘောလုံးပွဲ ရလဒ်များ"
          : "Football results for today and nearby days",
      today: language === "mm" ? "ယနေ့" : "Today",
      retry: language === "mm" ? "ပြန်ကြိုးစားမည်" : "Retry",
      refresh: language === "mm" ? "ပြန်လည်ဆွဲယူမည်" : "Refresh",
      all: language === "mm" ? "အားလုံး" : "All",
      competitionsLabel: language === "mm" ? "ပြိုင်ပွဲ ရွေးချယ်ရန်" : "Filter by competition",
      scrollLeft: language === "mm" ? "ပြိုင်ပွဲများ ဘယ်ဘက်သို့ ရွှေ့ရန်" : "Scroll competitions left",
      scrollRight: language === "mm" ? "ပြိုင်ပွဲများ ညာဘက်သို့ ရွှေ့ရန်" : "Scroll competitions right",
      liveOnly: language === "mm" ? "ကစားနေဆဲသာ" : "Live only",
      searchPlaceholder: language === "mm" ? "အသင်းနာမည် ရှာရန်" : "Search team",
      noMatches: language === "mm" ? "ဤရက်တွင် ပွဲမရှိပါ။" : "No fixtures on this day.",
      noFilterMatch:
        language === "mm" ? "ရှာဖွေမှုနှင့် ကိုက်ညီသော ပွဲ မရှိပါ။" : "No fixtures match your filter.",
      clearFilters: language === "mm" ? "အားလုံးပြန်ပြမည်" : "Show all fixtures",
      live: language === "mm" ? "ကစားနေဆဲ" : "Live",
      liveShort: language === "mm" ? "Live" : "Live",
      finished: language === "mm" ? "ပြီးဆုံး" : "Finished",
      scheduled: language === "mm" ? "မစသေးပါ" : "Upcoming",
      other: language === "mm" ? "အခြား" : "Other",
      updating: language === "mm" ? "ဆွဲယူနေသည်…" : "Updating…",
      updatedJustNow: language === "mm" ? "ယခုလေးတင်" : "just now",
      updatedAgo: language === "mm" ? "မိနစ်" : "min ago",
      staleNote:
        language === "mm"
          ? "ဆာဗာမှ ယာယီမရရှိသဖြင့် နောက်ဆုံးရရှိထားသော ဒေတာကို ပြသနေသည်။"
          : "The score service is unreachable, showing the last data received.",
      offline:
        language === "mm"
          ? "Live ရလဒ် ဆွဲယူ၍ မရပါ။ အင်တာနက်ချိတ်ဆက်မှုကို စစ်ပြီး ပြန်ကြိုးစားပါ။"
          : "Could not load live scores. Check your connection and try again.",
      count: language === "mm" ? "ပွဲ" : "fixtures",
      collapse: language === "mm" ? "ခေါက်သိမ်းမည်" : "Collapse league",
      expand: language === "mm" ? "ဖြန့်မည်" : "Expand league",
    }),
    [language]
  );

  const load = useCallback(
    async (targetDate: string, options: { silent?: boolean } = {}) => {
      const ticket = ++requestId.current;
      if (!options.silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const response = await apiFetch(`/api/live-scores?date=${targetDate}`);
        const body = await response.json().catch(() => null);
        // A newer day was picked while this was in flight; its answer wins.
        if (ticket !== requestId.current) return;
        if (!response.ok || !body?.ok) {
          throw new Error(String(body?.error || copy.offline));
        }
        setDays((prev) => ({
          ...prev,
          [targetDate]: { payload: body as LiveScoresPayload, stale: Boolean(body.stale), loadedAt: Date.now() },
        }));
        setError(null);
      } catch (err: any) {
        if (ticket !== requestId.current) return;
        // A silent refresh must not replace a good list with an error banner.
        if (!options.silent) setError(String(err?.message || copy.offline));
      } finally {
        if (ticket === requestId.current) setLoading(false);
      }
    },
    [copy.offline]
  );

  // Load whenever the day changes and the day is not already cached.
  useEffect(() => {
    if (days[date]) return;
    void load(date);
    // `days` is deliberately excluded: caching a day must not re-trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, load]);

  const current = days[date];

  /**
   * Warm the neighbouring days in the background once the current day is in.
   * An uncached day takes the upstream several seconds, so the day chips and
   * arrows should not drop to a skeleton every time they are tapped.
   */
  const prefetchDay = useCallback(async (targetDate: string) => {
    try {
      const response = await apiFetch(`/api/live-scores?date=${targetDate}`);
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.ok) return;
      setDays((prev) =>
        prev[targetDate]
          ? prev
          : {
              ...prev,
              [targetDate]: {
                payload: body as LiveScoresPayload,
                stale: Boolean(body.stale),
                loadedAt: Date.now(),
              },
            }
      );
    } catch {
      // Best-effort: a failed prefetch never shows an error.
    }
  }, []);

  useEffect(() => {
    if (loading || !current) return;
    const timer = window.setTimeout(() => {
      const nextDate = shiftDate(date, 1);
      const prevDate = shiftDate(date, -1);
      if (!days[nextDate]) void prefetchDay(nextDate);
      if (!days[prevDate]) void prefetchDay(prevDate);
    }, 1200);
    return () => window.clearTimeout(timer);
    // `days` is deliberately excluded: a prefetch must not re-trigger itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, loading, current, prefetchDay]);

  const hasLive = Boolean(current?.payload.matches.some((match) => match.status === "live"));

  // Self-refresh only while something is actually being played.
  useEffect(() => {
    if (!hasLive) return;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      void load(date, { silent: true });
    };
    const timer = window.setInterval(tick, POLL_MS);
    // Coming back to the tab should not wait for the next interval.
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [hasLive, date, load]);

  // A horizontal strip cannot be scrolled by a wheel on its own: a vertical
  // wheel over an `overflow-x` box is not routed sideways by any browser. So
  // a plain wheel turns into horizontal scroll while the pointer is here, and
  // the page itself never moves underneath it. Added natively (not via React)
  // because `wheel` must be a non-passive listener to call `preventDefault`.

  const matches = current?.payload.matches ?? [];
  const leagues = current?.payload.leagues ?? [];

  // A horizontal strip cannot be scrolled by a wheel on its own: a vertical
  // wheel over an `overflow-x` box is not routed sideways by any browser, so a
  // plain wheel did nothing and the chips looked locked. Bind a non-passive
  // listener that turns the wheel into horizontal scroll while the pointer is
  // over the strip, and hands scrolling back to the page at either end.
  useEffect(() => {
    const strip = chipStripRef.current;
    if (!strip) return;

    const syncEdges = () => {
      const maxScroll = strip.scrollWidth - strip.clientWidth;
      setEdges({
        left: strip.scrollLeft > 4,
        right: maxScroll > 4 && strip.scrollLeft < maxScroll - 4,
      });
    };
    syncEdges();

    const onWheel = (event: WheelEvent) => {
      // Shift+wheel is the browser's own horizontal gesture; leave it alone.
      if (event.shiftKey) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const maxScroll = strip.scrollWidth - strip.clientWidth;
      if (maxScroll <= 0) return;
      const next = Math.min(maxScroll, Math.max(0, strip.scrollLeft + event.deltaY));
      if (next === strip.scrollLeft) return;
      event.preventDefault();
      strip.scrollLeft = next;
    };

    strip.addEventListener("wheel", onWheel, { passive: false });
    strip.addEventListener("scroll", syncEdges, { passive: true });
    // Chip widths change with the language and the day's competitions, and a
    // resize can make the row fit all at once, so both re-check the edges.
    const observer = new ResizeObserver(syncEdges);
    observer.observe(strip);

    return () => {
      strip.removeEventListener("wheel", onWheel);
      strip.removeEventListener("scroll", syncEdges);
      observer.disconnect();
    };
    // The strip only mounts once a day's fixtures exist, so the match list
    // length is what tells this effect to try again.
  }, [matches.length, language]);

  /** Competition chips, ordered by how relevant their fixtures are right now. */
  const leagueChips = useMemo(() => {
    const counts = new Map<string, number>();
    matches.forEach((match) => counts.set(match.leagueId, (counts.get(match.leagueId) || 0) + 1));
    return leagues
      .filter((league) => (counts.get(league.id) || 0) > 0)
      .map((league) => ({
        ...league,
        count: counts.get(league.id) || 0,
        hasLive: matches.some((m) => m.leagueId === league.id && m.status === "live"),
      }))
      .sort((a, b) => {
        // 1. Importance first, as a coarse tier: a fan opens this page for the
        //    Premier League, not for whichever regional division happens to be
        //    kicking off. Putting live matches ahead of everything was the
        //    earlier behaviour and it buried the big leagues under Liga 1 and
        //    Liga 1 (Romania/Algeria), which is exactly what it looked like.
        const tier = leagueTier(a.country, a.name) - leagueTier(b.country, b.name);
        if (tier !== 0) return tier;
        // 2. Within a tier, anything being played right now comes first.
        if (a.hasLive !== b.hasLive) return a.hasLive ? -1 : 1;
        // 3. Then the feed's own order, which is curated by significance and is
        //    what the upstream site itself displays.
        if (a.order !== b.order) return a.order - b.order;
        // 4. Alphabetical, only as a tie-break so the list is never arbitrary.
        return a.name.localeCompare(b.name);
      });
  }, [leagues, matches]);

  const visible = useMemo(
    () => filterLiveMatches(matches, { leagueId, query, liveOnly }),
    [matches, leagueId, query, liveOnly]
  );

  /** Group the filtered list for display, keeping the engine's ordering. */
  const sections = useMemo(() => {
    const byLeague = new Map<string, LiveMatch[]>();
    visible.forEach((match) => {
      const list = byLeague.get(match.leagueId);
      if (list) list.push(match);
      else byLeague.set(match.leagueId, [match]);
    });
    return leagueChips
      .filter((league) => byLeague.has(league.id))
      .map((league) => {
        const list = byLeague.get(league.id)!;
        return {
          league,
          matches: list,
          liveCount: list.filter((m) => m.status === "live").length,
        };
      });
  }, [visible, leagueChips]);

  const liveCount = matches.filter((match) => match.status === "live").length;
  const hasActiveFilters = Boolean(query.trim()) || liveOnly || leagueId !== null;
  const isPresetDate = [-1, 0, 1].some((offset) => date === shiftDate(today, offset));
  const clearFilters = () => {
    setQuery("");
    setLiveOnly(false);
    setLeagueId(null);
  };
  const canScrollLeft = edges.left;
  const canScrollRight = edges.right;

  /**
   * Slide the chip strip by roughly a view (not a chip) so one click reveals
   * several competitions, matching how arrow buttons behave in other carousels.
   */
  const scrollChips = (direction: -1 | 1) => {
    const strip = chipStripRef.current;
    if (!strip) return;
    strip.scrollBy({ left: direction * Math.max(200, strip.clientWidth * 0.7), behavior: "smooth" });
  };

  const card = isLight ? "bg-white border-slate-200" : "bg-slate-900 border-slate-800";
  const muted = isLight ? "text-slate-500" : "text-slate-400";
  const strong = isLight ? "text-slate-900" : "text-white";
  /**
   * Green on white is 2.3:1 at emerald-500 — legible on the dark shell, washed
   * out on paper. Light mode steps down to 600/700 so live scores and the
   * "N live" pill keep contrast without changing hue. Same reason the live dot
   * stays 500: it is a shape, not text, and needs to look identical in both
   * themes.
   */
  const liveText = "text-good";
  const liveScore = "text-good";
  const liveDot = "bg-good";
  const chipIdle = isLight
    ? "bg-slate-100 text-slate-600 hover:bg-slate-200"
    : "bg-slate-800/70 text-slate-300 hover:bg-slate-700";
  /**
   * Active chips are white on green in both themes. The old value was
   * emerald-500 with slate-950 text, which worked on the dark shell and turned
   * into a dark button with a bright halo on paper. emerald-600 with white text
   * is the same green the rest of the app uses in light mode (3.8:1, and the
   * label is 14px bold, so it clears AA for large text).
   */
  const chipActive = isLight
    ? "bg-fill text-on-fill shadow-sm shadow-emerald-900/20 hover:opacity-90"
    : "bg-fill text-on-fill shadow-sm shadow-emerald-500/25";
  /**
   * Row separators. This used to be `divide-slate-200 dark:divide-slate-800`,
   * and the dark: variant follows the OS colour scheme, not the app theme —
   * so a reader on a dark-mode phone who picked the light theme got the
   * dark-mode black rules across a white card. That is the "thick black"
   * divider. It is now chosen from isLight only, and softened to /50 because
   * a rule between two hashes of text does not need to be visible.
   */
  const rowDivider = isLight ? "divide-slate-200/60" : "divide-slate-800/60";

  /**
   * The tag that replaces the clock for a match that is not simply scheduled.
   *
   * Live shows the minute in green (the one thing a live row must tell you),
   * finished shows "FT". Scheduled returns null because the kick-off time sits
   * in the same column and already says everything.
   */
  const clockTag = (match: LiveMatch) => {
    if (match.status === "live") {
      return (
        <span className={`inline-flex items-center gap-1 text-[11px] font-bold tabular-nums ${liveText}`}>
          <span className="relative flex h-1.5 w-1.5">
            <span className={`absolute inline-flex h-full w-full rounded-full opacity-40 ${liveDot}`} />
            <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${liveDot}`} />
          </span>
          {match.statusLabel || copy.live}
        </span>
      );
    }
    if (match.status === "finished") {
      return <span className={`text-[11px] font-bold ${muted}`}>{copy.finished}</span>;
    }
    return null;
  };

  /**
   * Centre column: the score when there is one, the kick-off time when there
   * is not. This is the column that both team names are measured against, so
   * it stays a fixed width — a changing width would move the names on every
   * score change.
   */
  const centreColumn = (match: LiveMatch) => {
    const hasScore =
      (match.status === "live" || match.status === "finished") &&
      match.home.score !== null &&
      match.away.score !== null;

    if (!hasScore) {
      // "12:00 AM" is the widest kick-off and measures 54px at 11px, so the
      // centre column below is sized to hold it (w-14 = 56px). Anything
      // narrower and the longest time would push into the team names.
      return (
        <span className={`whitespace-nowrap text-[11px] font-medium tabular-nums ${muted}`}>
          {kickoffTime(match.kickoff)}
        </span>
      );
    }

    return (
      <>
        <span
          className={`whitespace-nowrap text-sm font-semibold leading-none tabular-nums ${
            match.status === "live" ? liveScore : strong
          }`}
        >
          {match.home.score} - {match.away.score}
        </span>
        <span className="mt-0.5 leading-none">{clockTag(match)}</span>
      </>
    );
  };

  /**
   * One match row.
   *
   * On small screens (below `sm`, e.g. iPhone 13), stacking Home above Away
   * with each club's score right-aligned nearly doubles the width available
   * for long team names (like Premier League clubs) instead of squeezing both
   * names around a centre score column. On `sm` and wider, the classic
   * 3-column horizontal layout stays as-is.
   */
  const matchRow = (match: LiveMatch, homeWon: boolean, awayWon: boolean) => {
    const hasScore =
      (match.status === "live" || match.status === "finished") &&
      match.home.score !== null &&
      match.away.score !== null;

    const statusDivider = isLight ? "border-slate-200/70" : "border-slate-800/70";
    const mobileScoreClass = match.status === "live" ? liveScore : strong;

    return (
      <li key={match.id}>
        {/* Mobile stacked layout (< sm) */}
        <div className="flex items-center gap-3 px-3 py-2.5 sm:hidden">
          <div
            className={`flex w-[3.75rem] shrink-0 flex-col items-center justify-center border-r pr-2.5 text-center leading-tight ${statusDivider}`}
          >
            {hasScore ? (
              clockTag(match)
            ) : (
              <span className={`whitespace-nowrap text-[11px] font-medium tabular-nums ${muted}`}>
                {kickoffTime(match.kickoff)}
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className={`flex min-w-0 items-center gap-2 ${awayWon ? "opacity-55" : ""}`}>
              {crest(match.home, awayWon, true)}
              <span className={`min-w-0 flex-1 truncate text-[13px] font-medium leading-tight ${strong}`}>
                {match.home.name}
              </span>
              {hasScore && (
                <span className={`w-5 shrink-0 text-right text-sm font-bold leading-none tabular-nums ${mobileScoreClass}`}>
                  {match.home.score}
                </span>
              )}
            </div>

            <div className={`flex min-w-0 items-center gap-2 ${homeWon ? "opacity-55" : ""}`}>
              {crest(match.away, homeWon, true)}
              <span className={`min-w-0 flex-1 truncate text-[13px] font-medium leading-tight ${strong}`}>
                {match.away.name}
              </span>
              {hasScore && (
                <span className={`w-5 shrink-0 text-right text-sm font-bold leading-none tabular-nums ${mobileScoreClass}`}>
                  {match.away.score}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Tablet & desktop horizontal 3-column layout (>= sm) */}
        <div
          className={`hidden grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5 px-3 py-2.5 transition-colors duration-150 sm:grid md:gap-2 md:px-4 ${
            isLight ? "hover:bg-slate-50/90" : "hover:bg-slate-800/35"
          }`}
        >
          <div className={`flex min-w-0 items-center gap-1.5 ${awayWon ? "opacity-55" : ""}`}>
            {crest(match.home, awayWon)}
            <span className={`min-w-0 truncate text-[13px] font-medium leading-tight md:text-sm ${strong}`}>
              {match.home.name}
            </span>
          </div>
          <div className="flex w-16 shrink-0 flex-col items-center justify-center gap-1 md:w-20">
            {centreColumn(match)}
          </div>
          <div className={`flex min-w-0 items-center justify-end gap-1.5 ${homeWon ? "opacity-55" : ""}`}>
            <span className={`min-w-0 truncate text-right text-[13px] font-medium leading-tight md:text-sm ${strong}`}>
              {match.away.name}
            </span>
            {crest(match.away, homeWon)}
          </div>
        </div>
      </li>
    );
  };

  /**
   * Club crest, with the initials badge as the fallback.
   *
   * Loaded directly from the crest CDN. The feed does not carry a crest for
   * every club, so the image is allowed to fail and `failed` swaps in an
   * initials badge that keeps the two rows aligned.
   */
  const crest = (team: LiveMatch["home"], dimmed: boolean, compact = false) => {
    const initials = team.short.slice(0, 3);
    // The feed's own club colour is used raw, and plenty of clubs are yellow
    // or white — white initials on those vanish (1.2:1 was measured on the
    // pale grey fallback alone). Pick the initial colour from the badge's
    // luminance instead of assuming white.
    const bg = team.color || (isLight ? "#e2e8f0" : "#1e293b");
    const initialInk = readableOn(bg);
    const boxSize = compact ? "h-5 w-5" : "h-6 w-6 md:h-7 md:w-7";
    const textSize = compact ? "text-[8px]" : "text-[9px] md:text-[10px]";
    return (
      <span
        className={`relative flex shrink-0 items-center justify-center ${boxSize} ${!compact && dimmed ? "opacity-55" : ""}`}
        aria-hidden="true"
      >
        {team.logo && !failedLogos.has(team.logo) ? (
          <img
            src={`${LIVE_TEAM_LOGO_BASE}/${team.logo}`}
            alt=""
            width={compact ? 20 : 24}
            height={compact ? 20 : 24}
            loading="lazy"
            decoding="async"
            // Verbatim from the feed, so it is already a path this origin trusts.
            // Sent with no referer: the CDN serves it either way, and there is no
            // reason to tell a third party which page the visitor is reading.
            referrerPolicy="no-referrer"
            onError={() => setFailedLogos((prev) => new Set(prev).add(team.logo!))}
            className={`object-contain ${boxSize}`}
          />
        ) : (
          <span
            className={`flex items-center justify-center rounded-full font-bold leading-none ${boxSize} ${textSize}`}
            style={{ backgroundColor: bg, color: initialInk }}
          >
            {initials}
          </span>
        )}
      </span>
    );
  };

  return (
    <div className="w-full max-w-full min-w-0 overflow-x-clip space-y-3.5 sm:space-y-4 animate-fadeIn">
      {/* Compact heading + refresh */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex items-center gap-2">
          <Radio className={`h-5 w-5 shrink-0 ${liveText}`} />
          <h2 className={`truncate font-bold text-lg md:text-base ${strong}`}>
            {copy.title}
          </h2>
          {liveCount > 0 && (
            <span className={`shrink-0 text-xs font-bold tabular-nums ${liveText}`}>
              <span aria-hidden="true" className={`mr-1.5 ${muted}`}>·</span>
              {liveCount} {copy.live}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void load(date)}
          disabled={loading}
          aria-label={copy.refresh}
          className={`inline-flex h-10 shrink-0 items-center gap-2 rounded-btn border px-3 sm:px-btn-x text-sm font-semibold transition-colors duration-150 disabled:opacity-60 ${
            isLight
              ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              : "border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800"
          }`}
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          <span className="hidden sm:inline">{copy.refresh}</span>
        </button>
      </div>

      {/* Single-row day stepper with icon calendar picker */}
      <div className={`flex w-full min-w-0 items-center gap-1 sm:gap-1.5 rounded-2xl border p-1 sm:p-1.5 ${card}`}>
        <button
          type="button"
          onClick={() => setDate((d) => shiftDate(d, -1))}
          aria-label={language === "mm" ? "ယမန်နေ့" : "Previous day"}
          className={`inline-flex h-9 w-8 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-xl transition-colors duration-150 ${chipIdle}`}
        >
          <ChevronLeft className="h-4 w-4 sm:h-4.5 sm:w-4.5" />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-1.5">
          {[-1, 0, 1].map((offset) => {
            const target = shiftDate(today, offset);
            const active = date === target;
            return (
              <button
                key={target}
                type="button"
                onClick={() => setDate(target)}
                className={`h-9 sm:h-10 min-w-0 flex-1 sm:flex-none truncate whitespace-nowrap rounded-xl px-1.5 sm:px-3.5 text-[11px] sm:text-sm font-bold transition-colors duration-150 ${
                  active ? chipActive : chipIdle
                }`}
              >
                {describeDate(target, language)}
              </button>
            );
          })}
          {!isPresetDate && (
            <span
              className={`hidden sm:inline-flex h-10 items-center whitespace-nowrap rounded-xl px-3 text-sm font-bold ${chipActive}`}
            >
              {describeDate(date, language)}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setDate((d) => shiftDate(d, 1))}
          aria-label={language === "mm" ? "နောက်နေ့" : "Next day"}
          className={`inline-flex h-9 w-8 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-xl transition-colors duration-150 ${chipIdle}`}
        >
          <ChevronRight className="h-4 w-4 sm:h-4.5 sm:w-4.5" />
        </button>

        {/* The invisible date input sits directly over this control: iOS only
            opens its native picker from a tap on the input itself (showPicker
            is a no-op there). Unconstrained, WebKit gives a date input a 98px
            min-width, which pushed the strip 57px wider than the card: tapping
            a day button then scrolled the whole page sideways by that amount.
            min-w-0 + overflow-hidden pin it to the 36px control. */}
        <label
          title={describeDate(date, language)}
          className={`relative inline-flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-xl transition-colors duration-150 ${
            !isPresetDate ? chipActive : chipIdle
          }`}
        >
          <CalendarDays className="h-4 w-4 sm:h-4.5 sm:w-4.5" aria-hidden="true" />
          <input
            type="date"
            value={date}
            onChange={(event) => event.target.value && setDate(event.target.value)}
            aria-label={language === "mm" ? "ရက်စွဲ ရွေးရန်" : "Pick a date"}
            className="absolute inset-0 m-0 h-full w-full max-w-full min-w-0 cursor-pointer appearance-none border-0 bg-transparent p-0 text-transparent opacity-0"
            style={{ fontSize: "16px" }}
          />
        </label>
      </div>

      {/* Search + live-only toggle side-by-side on both mobile and desktop */}
      <div className="flex items-center gap-2">
        <label
          className={`flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border px-3 transition-colors duration-150 focus-within:border-emerald-500/60 focus-within:ring-2 focus-within:ring-emerald-500/20 ${
            isLight ? "border-slate-200 bg-white" : "border-slate-800 bg-slate-900"
          }`}
        >
          <Search className={`h-4 w-4 shrink-0 ${muted}`} strokeWidth={2.2} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={copy.searchPlaceholder}
            inputMode="search"
            className={`h-full w-full min-w-0 bg-transparent text-sm outline-none placeholder:opacity-60 ${strong}`}
            style={{ fontSize: "16px" }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={language === "mm" ? "ရှာဖွေမှု ရှင်းရန်" : "Clear search"}
              className={`-mr-1.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${chipIdle}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
        <button
          type="button"
          onClick={() => setLiveOnly((value) => !value)}
          aria-pressed={liveOnly}
          className={`inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 sm:px-4 text-xs sm:text-sm font-bold transition-colors duration-150 ${
            liveOnly ? chipActive : chipIdle
          }`}
        >
          <Radio className="h-4 w-4 shrink-0" />
          <span className="hidden min-[390px]:inline">{copy.liveOnly}</span>
          <span className="min-[390px]:hidden">{copy.liveShort}</span>
        </button>
      </div>

      {/* Competition chips — horizontally scrollable, never wrapping into
          three rows that push the fixtures off the screen.
          No scrollbar: a visible one reads as dated, and the chips are a filter
          row, not a table. Instead the mouse wheel is routed sideways below and
          arrow buttons appear at whichever edge still has hidden chips, so a
          desktop user gets an obvious control and a phone user just swipes. */}
      {leagueChips.length > 1 && (
        <div className="relative w-full max-w-full min-w-0">
          <div
            ref={chipStripRef}
            tabIndex={0}
            role="group"
            aria-label={copy.competitionsLabel}
            className="flex w-full max-w-full snap-x gap-2 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
          >
            <button
              type="button"
              onClick={() => setLeagueId(null)}
              className={`inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-bold transition ${
                leagueId === null ? chipActive : chipIdle
              }`}
            >
              {copy.all}
              <span className="tabular-nums opacity-70">{matches.length}</span>
            </button>
            {leagueChips.map((league) => (
              <button
                key={league.id}
                type="button"
                onClick={() => setLeagueId((id) => (id === league.id ? null : league.id))}
                className={`inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-bold transition ${
                  leagueId === league.id ? chipActive : chipIdle
                }`}
              >
              {league.hasLive && <span className="h-1.5 w-1.5 rounded-full bg-good" />}
              <span className="max-w-[11rem] truncate">{league.name}</span>
              <span className="tabular-nums opacity-70">{league.count}</span>
            </button>
          ))}
          </div>

          {/* Edge controls: only rendered on the side that still has hidden
              chips, so an all-visible row stays clean. Fades the chips out
              under the button instead of cutting them with a hard edge. */}
          {canScrollLeft && (
            <button
              type="button"
              onClick={() => scrollChips(-1)}
              aria-label={copy.scrollLeft}
              className={`absolute inset-y-0 left-0 hidden w-11 items-center justify-start pl-0.5 md:flex ${
                edgeFade(isLight, "left")
              }`}
            >
              <span
                className={`inline-flex h-8 w-8 items-center justify-center rounded-full border shadow-sm transition ${
                  isLight
                    ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
                }`}
              >
                <ChevronLeft className="h-4 w-4" strokeWidth={2.4} />
              </span>
            </button>
          )}
          {canScrollRight && (
            <button
              type="button"
              onClick={() => scrollChips(1)}
              aria-label={copy.scrollRight}
              className={`absolute inset-y-0 right-0 hidden w-11 items-center justify-end pr-0.5 md:flex ${
                edgeFade(isLight, "right")
              }`}
            >
              <span
                className={`inline-flex h-8 w-8 items-center justify-center rounded-full border shadow-sm transition ${
                  isLight
                    ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
                }`}
              >
                <ChevronRight className="h-4 w-4" strokeWidth={2.4} />
              </span>
            </button>
          )}
        </div>
      )}

      {current?.stale && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
            isLight
              ? "border-amber-300 bg-amber-50 text-amber-800"
              : "border-amber-500/30 bg-amber-500/10 text-warn"
          }`}
        >
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{copy.staleNote}</span>
        </div>
      )}

      {/* Body */}
      {loading && !current ? (
        <div className="space-y-4" aria-busy="true" aria-label={copy.updating}>
          <p className={`flex items-center justify-center gap-2 text-xs ${muted}`}>
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {copy.updating}
          </p>
          {[0, 1].map((group) => (
            <div key={group} className={`overflow-hidden rounded-2xl border ${card}`}>
              <div
                className={`flex items-center justify-between px-4 py-3 ${
                  isLight ? "bg-slate-50" : "bg-slate-950/40"
                }`}
              >
                <div className={`h-4 w-36 rounded-md animate-pulse ${isLight ? "bg-slate-200" : "bg-slate-800"}`} />
                <div className={`h-3 w-8 rounded-md animate-pulse ${isLight ? "bg-slate-200" : "bg-slate-800"}`} />
              </div>
              <div className={`divide-y ${rowDivider}`}>
                {[0, 1, 2].map((row) => {
                  const bone = isLight ? "bg-slate-200/80" : "bg-slate-800/80";
                  return (
                    <div key={row}>
                      <div className="flex items-center gap-3 px-3 py-2.5 sm:hidden">
                        <div className={`flex w-[3.75rem] shrink-0 justify-center border-r pr-2.5 ${isLight ? "border-slate-200/70" : "border-slate-800/70"}`}>
                          <div className={`h-3 w-10 rounded animate-pulse ${bone}`} />
                        </div>
                        <div className="flex-1 space-y-2">
                          <div className="flex items-center gap-2">
                            <div className={`h-5 w-5 rounded-full animate-pulse ${bone}`} />
                            <div className={`h-3.5 flex-1 max-w-[10rem] rounded animate-pulse ${bone}`} />
                            <div className={`h-3.5 w-4 rounded animate-pulse ml-auto ${bone}`} />
                          </div>
                          <div className="flex items-center gap-2">
                            <div className={`h-5 w-5 rounded-full animate-pulse ${bone}`} />
                            <div className={`h-3.5 flex-1 max-w-[8.5rem] rounded animate-pulse ${bone}`} />
                            <div className={`h-3.5 w-4 rounded animate-pulse ml-auto ${bone}`} />
                          </div>
                        </div>
                      </div>
                      <div className="hidden grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-4 py-3 sm:grid">
                        <div className="flex items-center gap-2">
                          <div className={`h-6 w-6 rounded-full animate-pulse ${bone}`} />
                          <div className={`h-3.5 w-32 rounded animate-pulse ${bone}`} />
                        </div>
                        <div className={`h-4 w-14 rounded animate-pulse ${bone}`} />
                        <div className="flex items-center justify-end gap-2">
                          <div className={`h-3.5 w-28 rounded animate-pulse ${bone}`} />
                          <div className={`h-6 w-6 rounded-full animate-pulse ${bone}`} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : error && !current ? (
        <div className={`rounded-2xl border px-4 py-14 text-center ${card}`}>
          <WifiOff className={`mx-auto mb-3 h-7 w-7 ${muted}`} />
          <p className={`mx-auto mb-4 max-w-sm text-sm ${muted}`}>{error}</p>
          <button
            type="button"
            onClick={() => void load(date)}
            className="inline-flex h-11 items-center gap-2 rounded-btn bg-fill px-btn-x text-sm font-bold text-on-fill shadow-sm transition hover:opacity-90"
          >
            <RefreshCw className="h-4 w-4" />
            {copy.retry}
          </button>
        </div>
      ) : sections.length === 0 ? (
        <div className={`rounded-2xl border px-4 py-14 text-center space-y-4 ${card}`}>
          <Trophy className={`mx-auto h-7 w-7 ${muted}`} />
          <p className={`text-sm ${muted}`}>{matches.length === 0 ? copy.noMatches : copy.noFilterMatch}</p>
          {matches.length > 0 && hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex h-10 items-center gap-2 rounded-btn bg-fill px-btn-x text-sm font-bold text-on-fill shadow-sm transition hover:opacity-90"
            >
              {copy.clearFilters}
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {sections.map(({ league, matches: leagueMatches, liveCount: liveInLeague }) => {
            const folded = collapsed.has(league.id);
            return (
            <section
              key={league.id}
              className={`overflow-hidden rounded-2xl border [content-visibility:auto] [contain-intrinsic-size:auto_480px] ${card}`}
            >
              <button
                type="button"
                onClick={() =>
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(league.id)) next.delete(league.id);
                    else next.add(league.id);
                    return next;
                  })
                }
                aria-expanded={!folded}
                aria-label={`${folded ? copy.expand : copy.collapse}: ${league.name}`}
                className={`flex w-full items-center gap-2.5 px-3.5 sm:px-4 py-2.5 sm:py-3 text-left transition-colors duration-150 ${
                  isLight ? "bg-slate-50 hover:bg-slate-100" : "bg-slate-950/40 hover:bg-slate-900/60"
                }`}
              >
                <span className={`min-w-0 flex-1 truncate text-[15px] font-bold ${strong}`}>
                  {league.name}
                </span>
                {liveInLeague > 0 && (
                  <span className={`shrink-0 inline-flex items-center gap-1 text-xs font-bold tabular-nums ${liveText}`}>
                    <span className="h-1.5 w-1.5 rounded-full bg-good" aria-hidden="true" />
                    {copy.liveShort} {liveInLeague}
                  </span>
                )}
                {league.country && (
                  <span
                    className={`hidden shrink-0 text-xs font-normal sm:inline ${muted}`}
                  >
                    {league.country}
                  </span>
                )}
                <span className={`shrink-0 text-xs font-normal tabular-nums ${muted}`}>
                  {league.count}
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 transition-transform ${muted} ${folded ? "-rotate-90" : ""}`}
                  aria-hidden="true"
                />
              </button>
              {!folded && (
                <ul className={`divide-y ${rowDivider}`}>
                  {leagueMatches.map((match) => {
                    const homeWon =
                      match.status === "finished" &&
                      match.home.score !== null &&
                      match.away.score !== null &&
                      match.home.score > match.away.score;
                    const awayWon =
                      match.status === "finished" &&
                      match.home.score !== null &&
                      match.away.score !== null &&
                      match.away.score > match.home.score;
                    return matchRow(match, homeWon, awayWon);
                  })}
                </ul>
              )}
            </section>
            );
          })}
          <p className={`text-center text-xs ${muted}`}>
            {visible.length} {copy.count} · {describeDate(date, language)}
            {current &&
              (() => {
                const mins = Math.max(0, Math.round((Date.now() - current.loadedAt) / 60000));
                return ` · ${mins === 0 ? copy.updatedJustNow : `${mins} ${copy.updatedAgo}`}`;
              })()}
          </p>
        </div>
      )}
    </div>
  );
});
