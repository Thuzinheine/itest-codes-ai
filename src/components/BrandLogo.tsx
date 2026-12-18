import { useId } from "react";

interface BrandLogoProps {
  size?: number;
  className?: string;
}

/**
 * Custom emblem for "ဘော်လုံးပွဲ ကြေးတိုက်စနစ်" (Football Odds Matcher):
 * pitch-emerald crest housing opposing Local (amber) and Online (mint)
 * comparison chevrons locked onto a crisp geometric football core.
 */
export function BrandLogo({ size = 36, className = "" }: BrandLogoProps) {
  const uid = useId().replace(/:/g, "");
  const bgGrad = `brand-bg-${uid}`;
  const rimGrad = `brand-rim-${uid}`;
  const ballGrad = `brand-ball-${uid}`;
  const goldGrad = `brand-gold-${uid}`;
  const mintGrad = `brand-mint-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={bgGrad} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0A3B2E" />
          <stop offset="55%" stopColor="#06251D" />
          <stop offset="100%" stopColor="#031510" />
        </linearGradient>
        <linearGradient id={rimGrad} x1="4" y1="4" x2="60" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#34D399" stopOpacity="0.65" />
          <stop offset="50%" stopColor="#10B981" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#FBBF24" stopOpacity="0.35" />
        </linearGradient>
        <radialGradient id={ballGrad} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(28 27) rotate(50) scale(18)">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="70%" stopColor="#E2F7EE" />
          <stop offset="100%" stopColor="#B8EBD6" />
        </radialGradient>
        <linearGradient id={goldGrad} x1="9" y1="21" x2="17" y2="43" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="50%" stopColor="#FBBF24" />
          <stop offset="100%" stopColor="#D97706" />
        </linearGradient>
        <linearGradient id={mintGrad} x1="55" y1="21" x2="47" y2="43" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6EE7B7" />
          <stop offset="50%" stopColor="#34D399" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>
      </defs>

      {/* Crest container */}
      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${bgGrad})`} />
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="15.25" stroke={`url(#${rimGrad})`} strokeWidth="1.5" />

      {/* Subtle stadium center ring & halfway axis */}
      <circle cx="32" cy="32" r="22" stroke="#10B981" strokeOpacity="0.18" strokeWidth="1.3" />
      <path d="M32 6.5V13.5M32 50.5V57.5" stroke="#10B981" strokeOpacity="0.28" strokeWidth="1.6" strokeLinecap="round" />

      {/* Local (left) & Online (right) odds comparison chevrons */}
      <path
        d="M9.5 22L16.2 32L9.5 42"
        stroke={`url(#${goldGrad})`}
        strokeWidth="3.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M54.5 22L47.8 32L54.5 42"
        stroke={`url(#${mintGrad})`}
        strokeWidth="3.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Center geometric football */}
      <circle cx="32" cy="32" r="11.2" fill={`url(#${ballGrad})`} />
      <circle cx="32" cy="32" r="11.2" stroke="#064E3B" strokeOpacity="0.25" strokeWidth="0.9" />
      <polygon points="32,27.4 36.37,30.58 34.7,35.72 29.3,35.72 27.63,30.58" fill="#064E3B" />
      <path
        d="M32 27.4V20.9M36.37 30.58L42.55 28.57M34.7 35.72L38.52 40.98M29.3 35.72L25.48 40.98M27.63 30.58L21.45 28.57"
        stroke="#064E3B"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
