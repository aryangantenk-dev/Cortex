"use client";

interface BrandMarkProps {
  className?: string;
  size?: number;
  animated?: boolean;
  spinning?: boolean;
  pulse?: boolean;
  isThinking?: boolean;
  title?: string;
}

/**
 * Monochrome geometric Cortex hexagonal node network emblem.
 * Thin razor-sharp 1px wireframe lattice matching the Geist/Linear aesthetic.
 */
export function BrandMark({
  className = "h-5 w-5",
  size,
  animated = false,
  spinning = false,
  pulse = false,
  isThinking = false,
  title,
}: BrandMarkProps) {
  const shouldPulse = animated || pulse || isThinking;
  const shouldSpin = spinning;

  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={`${className} shrink-0 text-current ${
        shouldSpin ? "animate-spin" : shouldPulse ? "cortex-pulse" : ""
      }`}
    >
      {title ? <title>{title}</title> : null}

      {/* Outer hexagon perimeter */}
      <polygon
        points="16,3.5 26.8,9.75 26.8,22.25 16,28.5 5.2,22.25 5.2,9.75"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
        opacity="0.72"
      />

      {/* Inner triangulated lattice */}
      <polygon
        points="16,3.5 26.8,22.25 5.2,22.25"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinejoin="round"
        opacity="0.52"
      />
      <polygon
        points="16,28.5 26.8,9.75 5.2,9.75"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinejoin="round"
        opacity="0.52"
      />

      {/* Center hub radial spokes */}
      <line x1="16" y1="3.5" x2="16" y2="28.5" stroke="currentColor" strokeWidth="0.9" opacity="0.38" />
      <line x1="5.2" y1="9.75" x2="26.8" y2="22.25" stroke="currentColor" strokeWidth="0.9" opacity="0.38" />
      <line x1="26.8" y1="9.75" x2="5.2" y2="22.25" stroke="currentColor" strokeWidth="0.9" opacity="0.38" />

      {/* Outer vertex node pins */}
      <circle cx="16" cy="3.5" r="1.45" fill="var(--bg-page, #0A0A0B)" stroke="currentColor" strokeWidth="1.1" />
      <circle cx="26.8" cy="9.75" r="1.45" fill="var(--bg-page, #0A0A0B)" stroke="currentColor" strokeWidth="1.1" />
      <circle cx="26.8" cy="22.25" r="1.45" fill="var(--bg-page, #0A0A0B)" stroke="currentColor" strokeWidth="1.1" />
      <circle cx="16" cy="28.5" r="1.45" fill="var(--bg-page, #0A0A0B)" stroke="currentColor" strokeWidth="1.1" />
      <circle cx="5.2" cy="22.25" r="1.45" fill="var(--bg-page, #0A0A0B)" stroke="currentColor" strokeWidth="1.1" />
      <circle cx="5.2" cy="9.75" r="1.45" fill="var(--bg-page, #0A0A0B)" stroke="currentColor" strokeWidth="1.1" />

      {/* Inner core node */}
      <circle cx="16" cy="16" r="1.8" fill="var(--bg-page, #0A0A0B)" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}
