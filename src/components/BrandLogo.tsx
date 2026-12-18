import { useId, useState } from "react";
import brandLogoImg from "../assets/images/logo_v3_refined_interlock_1797594098516.jpg";

interface BrandLogoProps {
  size?: number;
  className?: string;
}

/**
 * Flagship brand emblem for "ဘော်လုံးပွဲ ကြေးတိုက်စနစ်" (Football Odds Matcher):
 * crisp geometric football crescent joined along a 45-degree cut with
 * chamfered emerald-to-mint comparison bars on deep midnight slate.
 */
export function BrandLogo({ size = 36, className = "" }: BrandLogoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const clipId = `ball-clip-${useId().replace(/:/g, "")}`;
  const radiusClass = size >= 52 ? "rounded-2xl" : "rounded-xl";

  return (
    <div
      style={{ width: size, height: size }}
      className={`relative overflow-hidden ${radiusClass} bg-[#0B1320] ring-1 ring-inset ring-emerald-400/20 shrink-0 select-none ${className}`}
    >
      {!imgFailed ? (
        <img
          src={brandLogoImg}
          alt="Football Odds Matcher"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover scale-[1.52]"
        />
      ) : (
        <svg
          width="100%"
          height="100%"
          viewBox="0 0 64 64"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <rect width="64" height="64" fill="#0B1320" />
          <defs>
            <clipPath id={clipId}>
              <circle cx="32" cy="32" r="20" />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clipId})`}>
            <path d="M10 10H45L28 31V54H10V10Z" fill="#FFFFFF" />
            <circle cx="32" cy="32" r="18.2" stroke="#0B1320" strokeWidth="2.8" />
            <polygon points="28,26 33.5,30 31.4,36.5 24.6,36.5 22.5,30" fill="#0B1320" />
            <path
              d="M28 26V14M22.5 30L12 27M24.6 36.5L18 46M31.4 36.5L36 45M33.5 30L43 26"
              stroke="#0B1320"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <polygon points="31.5,34 37,28.5 37,54 31.5,54" fill="#059669" />
            <polygon points="39,26.5 44.5,21 44.5,54 39,54" fill="#10B981" />
            <polygon points="46.5,19 52,13.5 52,54 46.5,54" fill="#34D399" />
          </g>
        </svg>
      )}
    </div>
  );
}
