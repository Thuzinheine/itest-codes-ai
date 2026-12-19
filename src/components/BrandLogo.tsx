import { useId } from "react";

/**
 * Brand mark for ဘော်လုံးပွဲ ကြေးတိုက်စနစ် / Football Odds Matcher.
 *
 * Symbol-only mark: a football caught mid-scan.
 *
 *   - left half: the real football — paper panels, ink pentagon seam
 *   - right half: the same ball in shadow, waiting to be read
 *   - the ring, the vertical split line and the sand ray are the scanner
 *
 * This is the small-size drawing kept as the one true mark: it stays clean
 * from 16px (favicon) up to 64px (sign-in), so the app logo and every icon
 * file are the same geometry. Built from primitives on a 64 grid — no
 * traced contours, no clip paths beyond the single half-disc mask.
 *
 * The tile path is the measured superellipse contour carried over from the
 * previous mark (marching-squares walk at 512px, Ramer-Douglas-Peucker at
 * 1.15px).
 *
 * Colours are fixed brand values - they are intentionally not tied to the
 * app's light/dark palette tokens. A brand mark does not restyle itself.
 */
export interface BrandLogoProps {
  size?: number;
  className?: string;
  title?: string;
}

const TILE_PATH =
  "M0.00 11.19C0.01 4.14 0.02 10.79 0.05 10.55C0.08 10.32 0.13 10.04 0.20 9.76C0.27 9.49 0.35 9.20 0.45 8.91C0.55 8.62 0.66 8.32 0.79 8.02C0.92 7.72 1.06 7.42 1.22 7.13C1.38 6.83 1.56 6.53 1.74 6.24C1.93 5.95 2.13 5.65 2.34 5.37C2.55 5.09 2.78 4.81 3.01 4.54C3.25 4.27 3.49 4.00 3.75 3.75C4.00 3.49 4.27 3.25 4.54 3.01C4.81 2.78 5.09 2.55 5.37 2.34C5.65 2.13 5.95 1.93 6.24 1.74C6.53 1.56 6.83 1.38 7.13 1.22C7.42 1.06 7.72 0.92 8.02 0.79C8.32 0.66 8.62 0.55 8.91 0.45C9.20 0.35 9.49 0.27 9.76 0.20C10.04 0.13 10.32 0.08 10.55 0.05C10.79 0.02 4.14 0.01 11.19 0.00C18.23 -0.01 45.77 -0.01 52.81 0.00C59.86 0.01 53.21 0.02 53.45 0.05C53.68 0.08 53.96 0.13 54.24 0.20C54.51 0.27 54.80 0.35 55.09 0.45C55.38 0.55 55.68 0.66 55.98 0.79C56.28 0.92 56.58 1.06 56.87 1.22C57.17 1.38 57.47 1.56 57.76 1.74C58.05 1.93 58.35 2.13 58.63 2.34C58.91 2.55 59.19 2.78 59.46 3.01C59.73 3.25 60.00 3.49 60.25 3.75C60.51 4.00 60.75 4.27 60.99 4.54C61.22 4.81 61.45 5.09 61.66 5.37C61.87 5.65 62.07 5.95 62.26 6.24C62.44 6.53 62.62 6.83 62.78 7.13C62.94 7.42 63.08 7.72 63.21 8.02C63.34 8.32 63.45 8.62 63.55 8.91C63.65 9.20 63.73 9.49 63.80 9.76C63.87 10.04 63.92 10.32 63.95 10.55C63.98 10.79 63.99 4.14 64.00 11.19C64.01 18.23 64.01 45.77 64.00 52.81C63.99 59.86 63.98 53.21 63.95 53.45C63.92 53.68 63.87 53.96 63.80 54.24C63.73 54.51 63.65 54.80 63.55 55.09C63.45 55.38 63.34 55.68 63.21 55.98C63.08 56.28 62.94 56.58 62.78 56.87C62.62 57.17 62.44 57.47 62.26 57.76C62.07 58.05 61.87 58.35 61.66 58.63C61.45 58.91 61.22 59.19 60.99 59.46C60.75 59.73 60.51 60.00 60.25 60.25C60.00 60.51 59.73 60.75 59.46 60.99C59.19 61.22 58.91 61.45 58.63 61.66C58.35 61.87 58.05 62.07 57.76 62.26C57.47 62.44 57.17 62.62 56.87 62.78C56.58 62.94 56.28 63.08 55.98 63.21C55.68 63.34 55.38 63.45 55.09 63.55C54.80 63.65 54.51 63.73 54.24 63.80C53.96 63.87 53.68 63.92 53.45 63.95C53.21 63.98 59.86 63.99 52.81 64.00C45.77 64.01 18.23 64.01 11.19 64.00C4.14 63.99 10.79 63.98 10.55 63.95C10.32 63.92 10.04 63.87 9.76 63.80C9.49 63.73 9.20 63.65 8.91 63.55C8.62 63.45 8.32 63.34 8.02 63.21C7.72 63.08 7.42 62.94 7.13 62.78C6.83 62.62 6.53 62.44 6.24 62.26C5.95 62.07 5.65 61.87 5.37 61.66C5.09 61.45 4.81 61.22 4.54 60.99C4.27 60.75 4.00 60.51 3.75 60.25C3.49 60.00 3.25 59.73 3.01 59.46C2.78 59.19 2.55 58.91 2.34 58.63C2.13 58.35 1.93 58.05 1.74 57.76C1.56 57.47 1.38 57.17 1.22 56.87C1.06 56.58 0.92 56.28 0.79 55.98C0.66 55.68 0.55 55.38 0.45 55.09C0.35 54.80 0.27 54.51 0.20 54.24C0.13 53.96 0.08 53.68 0.05 53.45C0.02 53.21 0.01 59.86 0.00 52.81C-0.01 45.77 -0.01 18.23 0.00 11.19Z";

/** Ink from the light theme — the tile and the football's dark seam. */
const TILE = "#14181C";
/** Deep ink — the unscanned right half of the ball. */
const DEEP = "#0A0F14";
/** Paper from the light theme — the scanned half, ring and split line. */
const PAPER = "#FBFBF9";

/**
 * Ray ramp, centre to tip. It stays on the pale half of the brand ramp:
 * the deep amber disappears against ink once the mark is below 32px.
 */
const RAY_RAMP: ReadonlyArray<{ o: number; c: string }> = [
  { o: 0, c: "#D9BE86" },
  { o: 0.55, c: "#F0DCAE" },
  { o: 1, c: "#FBFBF9" },
];

/** Ball radius — shared by the disc, the paper half and the scan ring. */
const BALL_R = 21;
/** Scanner ring stroke. */
const RING_W = 3;
/** Central pentagon radius (the pin clipped to the scanned half). */
const PIN_R = 5.9;
/** Soft sand bloom behind the ray, then the ray itself. */
const GLOW_W = 5.4;
const RAY_W = 3.1;
/** Vertical split line and its centre hub. */
const LINE_W = 2.6;
const HUB_R = 2.2;

/** Left half-disc of the r=21 ball, used both as fill and as the pin mask. */
const BALL_LEFT = "M32 11A21 21 0 0 0 32 53Z";
/** Top of the central pentagon (r=5.9, point up), clipped to the left half. */
const PIN_POINTS = "32,26.1 37.61,30.18 35.47,36.77 28.53,36.77 26.39,30.18";
/** Diagonal scan ray leaving the ball at the upper right. */
const RAY_PATH = "M32 32L55.6 10.8";
/** Vertical split line, passing through the ring at both ends. */
const SCAN_LINE = "M32 5.4V58.6";

export function BrandLogo({ size = 36, className = "", title }: BrandLogoProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const rayId = `brand-ray-${uid}`;
  const clipId = `brand-left-${uid}`;

  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      role={title ? "img" : "presentation"}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={`shrink-0 select-none ${className}`}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient
          id={rayId}
          gradientUnits="userSpaceOnUse"
          x1="32"
          y1="32"
          x2="55.6"
          y2="10.8"
        >
          {RAY_RAMP.map((s) => (
            <stop key={s.o} offset={s.o} stopColor={s.c} />
          ))}
        </linearGradient>
        <clipPath id={clipId}>
          <path d={BALL_LEFT} />
        </clipPath>
      </defs>

      {/* tile */}
      <path d={TILE_PATH} fill={TILE} />

      {/* ball: deep right half, paper left half, ink seam pinned to the left */}
      <circle cx={32} cy={32} r={BALL_R} fill={DEEP} />
      <path d={BALL_LEFT} fill={PAPER} />
      <polygon points={PIN_POINTS} fill={TILE} clipPath={`url(#${clipId})`} />

      {/* scan ring */}
      <circle cx={32} cy={32} r={BALL_R} fill="none" stroke={PAPER} strokeWidth={RING_W} />

      {/* scan ray */}
      <path
        d={RAY_PATH}
        fill="none"
        stroke="#F0DCAE"
        strokeWidth={GLOW_W}
        strokeLinecap="round"
        opacity={0.2}
      />
      <path
        d={RAY_PATH}
        fill="none"
        stroke={`url(#${rayId})`}
        strokeWidth={RAY_W}
        strokeLinecap="round"
      />

      {/* split line and hub */}
      <path
        d={SCAN_LINE}
        fill="none"
        stroke={PAPER}
        strokeWidth={LINE_W}
        strokeLinecap="round"
        opacity={0.92}
      />
      <circle cx={32} cy={32} r={HUB_R} fill={PAPER} />
    </svg>
  );
}
