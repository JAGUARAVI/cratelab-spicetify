import React from "react";

interface IconProps {
  size?: number;
  className?: string;
}

const base = (size = 14, className?: string) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className,
  "aria-hidden": true,
  style: { flexShrink: 0 },
});

export const IconWave: React.FC<IconProps> = ({ size = 15 }) => (
  <svg {...base(size)}>
    <path d="M2 12h2M6 8v8M10 4v16M14 7v10M18 10v4M22 12h0" />
  </svg>
);

export const IconRecord: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <circle cx="12" cy="12" r="6" fill="currentColor" stroke="none" />
  </svg>
);

export const IconStop: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
  </svg>
);

export const IconPlay: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <polygon points="7 5 19 12 7 19 7 5" fill="currentColor" stroke="none" />
  </svg>
);

export const IconPause: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="7" y="5" width="3.5" height="14" rx="1.2" fill="currentColor" stroke="none" />
    <rect x="13.5" y="5" width="3.5" height="14" rx="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export const IconLoop: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <polyline points="17 2 21 6 17 10" />
    <path d="M3 11V9a3 3 0 0 1 3-3h15" />
    <polyline points="7 22 3 18 7 14" />
    <path d="M21 13v2a3 3 0 0 1-3 3H3" />
  </svg>
);

export const IconMetronome: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <path d="M9.5 3h5L19 21H5L9.5 3z" />
    <line x1="12" y1="17" x2="15.5" y2="8" />
  </svg>
);

export const IconUndo: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <polyline points="9 14 4 9 9 4" />
    <path d="M4 9h10a6 6 0 0 1 0 12h-1" />
  </svg>
);

export const IconRedo: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <polyline points="15 14 20 9 15 4" />
    <path d="M20 9H10a6 6 0 0 0 0 12h1" />
  </svg>
);

export const IconUpload: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="17 8 12 3 7 8" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </svg>
);

export const IconDownload: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

export const IconRefresh: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <path d="M3 12a9 9 0 0 1 15.5-6.3L21 8" />
    <path d="M21 3v5h-5" />
    <path d="M21 12a9 9 0 0 1-15.5 6.3L3 16" />
    <path d="M3 21v-5h5" />
  </svg>
);

export const IconLock: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

export const IconUnlock: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 7.4-2" />
  </svg>
);

export const IconGrid: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </svg>
);

export const IconNodes: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="2" y="9" width="6" height="6" rx="1.5" />
    <rect x="16" y="4" width="6" height="6" rx="1.5" />
    <rect x="16" y="14" width="6" height="6" rx="1.5" />
    <path d="M8 12h4l4-5M12 12l4 5" />
  </svg>
);

export const IconSplit: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <line x1="3" y1="12" x2="21" y2="12" />
  </svg>
);

export const IconReverse: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <polyline points="17 2 21 6 17 10" />
    <path d="M3 11V9a4 4 0 0 1 4-4h14" />
    <polyline points="7 22 3 18 7 14" />
    <path d="M21 13v2a4 4 0 0 1-4 4H3" />
  </svg>
);

export const IconTrash: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6" />
  </svg>
);

export const IconSequencer: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <line x1="4" y1="6" x2="10" y2="6" />
    <line x1="14" y1="6" x2="20" y2="6" />
    <line x1="4" y1="12" x2="14" y2="12" />
    <line x1="18" y1="12" x2="20" y2="12" />
    <line x1="8" y1="18" x2="18" y2="18" />
  </svg>
);

export const IconScore: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <path d="M5 4h14v16H5z" />
    <line x1="8" y1="8" x2="16" y2="8" />
    <line x1="8" y1="11" x2="16" y2="11" />
    <line x1="8" y1="14" x2="16" y2="14" />
    <line x1="8" y1="17" x2="13" y2="17" />
  </svg>
);

export const IconVideo: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="3" y="5" width="13" height="14" rx="2" />
    <path d="M16 10l5-3v10l-5-3z" />
  </svg>
);

export const IconRadio: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
    <path d="M16.24 7.76a6 6 0 0 1 0 8.49" />
    <path d="M7.76 16.24a6 6 0 0 1 0-8.49" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    <path d="M4.93 19.07a10 10 0 0 1 0-14.14" />
  </svg>
);

export const IconLibrary: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v16H6.5A2.5 2.5 0 0 0 4 21z" />
    <path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H19" />
    <path d="M8 7.5h7M8 11h5" />
  </svg>
);

export const IconMixer: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <line x1="6" y1="3" x2="6" y2="21" />
    <line x1="12" y1="3" x2="12" y2="21" />
    <line x1="18" y1="3" x2="18" y2="21" />
    <rect x="4" y="7" width="4" height="3" rx="1" fill="currentColor" stroke="none" />
    <rect x="10" y="14" width="4" height="3" rx="1" fill="currentColor" stroke="none" />
    <rect x="16" y="5" width="4" height="3" rx="1" fill="currentColor" stroke="none" />
  </svg>
);

export const IconMeter: React.FC<IconProps> = ({ size = 13 }) => (
  <svg {...base(size)}>
    <rect x="4" y="4" width="4" height="16" rx="1" />
    <rect x="10" y="8" width="4" height="12" rx="1" />
    <rect x="16" y="11" width="4" height="9" rx="1" />
    <line x1="3" y1="4" x2="21" y2="4" />
  </svg>
);

export const IconChevron: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg {...base(size, className)}>
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

export const IconCommand: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...base(size, className)}>
    <path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6z" />
  </svg>
);

export const IconHelp: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...base(size, className)}>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.2 9.3a2.9 2.9 0 0 1 5.6.9c0 1.9-2.8 2.2-2.8 4" />
    <line x1="12" y1="17.2" x2="12" y2="17.3" />
  </svg>
);
