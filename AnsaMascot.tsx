import React from "react";

export type AnsaExpression =
  | "neutral"
  | "curious"
  | "happy"
  | "focused"
  | "playful"
  | "determined";

interface OrbitLogoProps {
  size?: number;
  inverted?: boolean;
}

/**
 * "The Orbit" — ANSA signature emblem from the brand sheet:
 * Central core dot surrounded by an orbital ring with twin diagonal nodes.
 */
export const OrbitLogo: React.FC<OrbitLogoProps> = ({
  size = 24,
  inverted = false,
}) => {
  const stroke = inverted ? "#09090b" : "currentColor";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="The Orbit"
    >
      <path
        d="M 10.5 13.5 A 12 12 0 0 1 26.5 10.5"
        stroke={stroke}
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      <path
        d="M 29.5 26.5 A 12 12 0 0 1 13.5 29.5"
        stroke={stroke}
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      <circle cx="20" cy="20" r="3.8" fill={stroke} />
      <circle cx="29" cy="11" r="2.8" fill={stroke} />
      <circle cx="11" cy="29" r="2.8" fill={stroke} />
    </svg>
  );
};

interface AnsaMascotProps {
  size?: number;
  expression?: AnsaExpression;
  showBody?: boolean;
  listening?: boolean;
}

/**
 * Official ANSA Character Mascot matching the monochrome brand sheet:
 * Rounded white helmet, diagonal top-right antenna, black rounded visor,
 * Orbit chest emblem, and live expression states.
 */
export const AnsaMascot: React.FC<AnsaMascotProps> = ({
  size = 34,
  expression = "neutral",
  showBody = false,
  listening = false,
}) => {
  const effectiveExp: AnsaExpression = listening ? "curious" : expression;
  const viewH = showBody ? 62 : 44;

  return (
    <svg
      width={size}
      height={showBody ? Math.round(size * 1.4) : size}
      viewBox={`0 0 48 ${viewH}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label={`ANSA (${effectiveExp})`}
      style={{
        filter: listening
          ? "drop-shadow(0 0 8px rgba(255, 255, 255, 0.5))"
          : "drop-shadow(0 2px 6px rgba(0, 0, 0, 0.35))",
        transition: "filter 180ms ease",
      }}
    >
      {/* Top-right diagonal antenna */}
      <line
        x1="36"
        y1="14"
        x2="42.5"
        y2="6.5"
        stroke="#09090b"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <line
        x1="36"
        y1="14"
        x2="42.5"
        y2="6.5"
        stroke="rgba(255,255,255,0.45)"
        strokeWidth="0.9"
        strokeLinecap="round"
      />
      <circle cx="43" cy="6" r="3" fill="#09090b" stroke="#ffffff" strokeWidth="1" />

      {/* Body (optional for hero / welcome card) */}
      {showBody && (
        <g>
          {/* Left & Right stubby arms */}
          <ellipse cx="12" cy="46" rx="3.4" ry="4.8" fill="#09090b" stroke="#ffffff" strokeWidth="1" />
          <ellipse cx="36" cy="46" rx="3.4" ry="4.8" fill="#09090b" stroke="#ffffff" strokeWidth="1" />
          {/* Rounded white torso */}
          <rect
            x="14"
            y="36"
            width="20"
            height="19"
            rx="8.5"
            fill="#f7f7f8"
            stroke="#09090b"
            strokeWidth="1.4"
          />
          {/* Legs */}
          <rect x="16.5" y="52" width="6" height="6" rx="2.5" fill="#f7f7f8" stroke="#09090b" strokeWidth="1.3" />
          <rect x="25.5" y="52" width="6" height="6" rx="2.5" fill="#f7f7f8" stroke="#09090b" strokeWidth="1.3" />
          {/* The Orbit chest emblem */}
          <circle cx="24" cy="45.5" r="4.2" stroke="#09090b" strokeWidth="1.4" />
          <circle cx="24" cy="45.5" r="1.4" fill="#09090b" />
          <circle cx="27.2" cy="42.3" r="1.1" fill="#09090b" />
          <circle cx="20.8" cy="48.7" r="1.1" fill="#09090b" />
        </g>
      )}

      {/* White Helmet */}
      <rect
        x="6"
        y="8"
        width="36"
        height="30"
        rx="14.5"
        fill="#f7f7f8"
        stroke="#09090b"
        strokeWidth="1.5"
      />

      {/* Black Pill Visor */}
      <rect x="10.5" y="14.5" width="27" height="18" rx="9" fill="#09090b" />

      {/* Dynamic Expressions */}
      {effectiveExp === "neutral" && (
        <g>
          <rect x="15.5" y="21" width="3.2" height="4.4" rx="1.6" fill="#ffffff" />
          <rect x="29.3" y="21" width="3.2" height="4.4" rx="1.6" fill="#ffffff" />
          <path
            d="M 22 25.5 Q 23 27 24 25.6 Q 25 27 26 25.5"
            stroke="#ffffff"
            strokeWidth="1.2"
            strokeLinecap="round"
            fill="none"
          />
        </g>
      )}

      {effectiveExp === "curious" && (
        <g>
          <circle cx="17.2" cy="23.2" r="2.2" fill="#ffffff" />
          <rect x="28.5" y="22.8" width="4.4" height="1.6" rx="0.8" fill="#ffffff" />
          <circle cx="24" cy="26.3" r="1.1" fill="#ffffff" />
        </g>
      )}

      {effectiveExp === "happy" && (
        <g>
          <path
            d="M 15 24 Q 17 20.5 19 24"
            stroke="#ffffff"
            strokeWidth="1.8"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 29 24 Q 31 20.5 33 24"
            stroke="#ffffff"
            strokeWidth="1.8"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 21.5 25.5 Q 24 28.5 26.5 25.5 Z"
            fill="#ffffff"
          />
        </g>
      )}

      {effectiveExp === "focused" && (
        <g>
          <path d="M 14.5 21 L 19.5 22.8 L 16.2 24.4 Z" fill="#ffffff" />
          <path d="M 33.5 21 L 28.5 22.8 L 31.8 24.4 Z" fill="#ffffff" />
          <line x1="22.2" y1="26.2" x2="25.8" y2="26.2" stroke="#ffffff" strokeWidth="1.2" strokeLinecap="round" />
        </g>
      )}

      {effectiveExp === "playful" && (
        <g>
          <circle cx="17" cy="23.2" r="2.2" fill="#ffffff" />
          <path
            d="M 32.5 21.2 L 29 23.2 L 32.5 25.2"
            stroke="#ffffff"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <path d="M 22.2 25.5 Q 24 28 25.8 25.5 Z" fill="#ffffff" />
        </g>
      )}

      {effectiveExp === "determined" && (
        <g>
          <path d="M 15 21.2 L 19.8 23.2 L 16 24.5 Z" fill="#ffffff" />
          <path d="M 33 21.2 L 28.2 23.2 L 32 24.5 Z" fill="#ffffff" />
          <path d="M 22 26.5 Q 24 25.3 26 26.5" stroke="#ffffff" strokeWidth="1.2" strokeLinecap="round" />
        </g>
      )}
    </svg>
  );
};
