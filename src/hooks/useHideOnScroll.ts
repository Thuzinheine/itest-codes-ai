/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Hides the app header while the reader scrolls down and brings it back on the
 * first upward swipe — the bar behaviour used by Facebook's mobile app.
 *
 * The app scrolls a container, not `window`, so the hook watches the element
 * handed to it (see `scrollRef`). Rules:
 * - Past 32px, a downward scroll hides the bar.
 * - Any upward scroll of 8px or more shows it again.
 * - Near the top the bar is always visible.
 * - Momentum jitter below 8px is ignored so the bar does not flicker.
 *
 * Overlays must never be hidden by a stray scroll, so the caller disables the
 * hook while the drawer, the search field or the account menu is open.
 */

import { useEffect, useState, type RefObject } from "react";

export function useHideOnScroll(
  scrollRef: RefObject<HTMLElement | null>,
  enabled: boolean
) {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setHidden(false);
      return;
    }
    const node = scrollRef.current;
    if (!node) return;

    let lastY = node.scrollTop;
    let frame = 0;

    const update = () => {
      frame = 0;
      const y = node.scrollTop;
      const delta = y - lastY;
      lastY = y;

      if (y < 32) {
        setHidden(false);
        return;
      }
      if (Math.abs(delta) < 8) return;
      setHidden(delta > 0);
    };

    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(update);
    };

    node.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      node.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [scrollRef, enabled]);

  return hidden;
}
