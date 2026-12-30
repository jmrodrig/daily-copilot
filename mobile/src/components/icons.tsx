import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 20, children, strokeWidth = 1.7, fill = "none", ...rest }: P) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const ChevronDown = (p: P) => (
  <Icon {...p}>
    <path d="M6 9l6 6 6-6" />
  </Icon>
);
export const ChevronRight = (p: P) => (
  <Icon {...p}>
    <path d="M9 6l6 6-6 6" />
  </Icon>
);
export const ChevronLeft = (p: P) => (
  <Icon {...p}>
    <path d="M15 6l-6 6 6 6" />
  </Icon>
);
export const Plus = (p: P) => (
  <Icon strokeWidth={2.2} {...p}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);
export const Search = (p: P) => (
  <Icon {...p}>
    <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4" />
  </Icon>
);
export const Close = (p: P) => (
  <Icon {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);
export const Dots = (p: P) => (
  <Icon fill="currentColor" stroke="none" {...p}>
    <circle cx="12" cy="5" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="12" cy="19" r="1.6" />
  </Icon>
);
export const Folder = (p: P) => (
  <Icon strokeWidth={1.6} {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Icon>
);
export const Doc = (p: P) => (
  <Icon strokeWidth={1.6} {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6" />
  </Icon>
);
export const Edit = (p: P) => (
  <Icon {...p}>
    <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />
  </Icon>
);
export const Copy = (p: P) => (
  <Icon {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h8" />
  </Icon>
);
export const MoveTo = (p: P) => (
  <Icon {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 13h7M13 10l3 3-3 3" />
  </Icon>
);
export const Trash = (p: P) => (
  <Icon {...p}>
    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
  </Icon>
);
export const FolderPlus = (p: P) => (
  <Icon strokeWidth={1.6} {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v6M9 13h6" />
  </Icon>
);
export const NotePlus = (p: P) => (
  <Icon strokeWidth={1.6} {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 11v6M9 14h6" />
  </Icon>
);
export const Lock = (p: P) => (
  <Icon strokeWidth={1.8} {...p}>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Icon>
);
export const Check = (p: P) => (
  <Icon strokeWidth={2.2} {...p}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Icon>
);
export const Undo = (p: P) => (
  <Icon {...p}>
    <path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />
  </Icon>
);
export const Redo = (p: P) => (
  <Icon {...p}>
    <path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3" />
  </Icon>
);
export const Checklist = (p: P) => (
  <Icon {...p}>
    <path d="M4 7l1.8 1.8L9 5.5M4 17l1.8 1.8L9 15.5M12 7h8M12 17h8" />
  </Icon>
);
export const BulletList = (p: P) => (
  <Icon {...p}>
    <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
  </Icon>
);
export const NumberedList = (p: P) => (
  <Icon {...p}>
    <path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1v4.5M3.5 14.5c0-1 2.5-1 2.5.3 0 1-2.5 1.7-2.5 2.7H6" />
  </Icon>
);
export const Paperclip = (p: P) => (
  <Icon {...p}>
    <path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3l7.5-7.5" />
  </Icon>
);
export const Camera = (p: P) => (
  <Icon {...p}>
    <path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
    <circle cx="12" cy="13" r="3.5" />
  </Icon>
);
export const Image = (p: P) => (
  <Icon {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="M21 16l-5-5-8 8" />
  </Icon>
);
export const Link = (p: P) => (
  <Icon {...p}>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </Icon>
);
export const Tasks = (p: P) => (
  <Icon {...p}>
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <path d="M8.5 12.2l2.4 2.4 4.6-5" />
  </Icon>
);
export const Notes = (p: P) => (
  <Icon {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4" />
  </Icon>
);
export const Chat = (p: P) => (
  <Icon {...p}>
    <path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H10l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />
  </Icon>
);
export const ExternalLink = (p: P) => (
  <Icon {...p}>
    <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </Icon>
);
export const Wifi = (p: P) => (
  <Icon {...p}>
    <path d="M3 9a14 14 0 0 1 18 0M6 12.5a9 9 0 0 1 12 0M9.2 16a4.5 4.5 0 0 1 5.6 0" />
    <circle cx="12" cy="19" r="0.8" fill="currentColor" />
  </Icon>
);
export const Refresh = (p: P) => (
  <Icon {...p}>
    <path d="M20 11a8 8 0 0 0-14-4l-2 2M4 5v4h4M4 13a8 8 0 0 0 14 4l2-2M20 19v-4h-4" />
  </Icon>
);
export const Expand = (p: P) => (
  <Icon {...p}>
    <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
  </Icon>
);

export const Archive = (p: P) => (
  <Icon {...p}>
    <path d="M4 5h16v4H4zM5.5 9v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9M10 13h4" />
  </Icon>
);
export const Warning = (p: P) => (
  <Icon {...p}>
    <path d="M12 4l9 16H3zM12 10v4.5M12 17.2h.01" />
  </Icon>
);
export const Sliders = (p: P) => (
  <Icon {...p}>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9M13 4v6M7 14v6" />
  </Icon>
);

/** The Ashlar mark (brand: docs/brand). */
export function AshlarMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label="Daily Co-Pilot">
      <g strokeLinejoin="round" strokeLinecap="round">
        <polygon points="20,37 60,60 60,106 20,83" fill="none" stroke="#DCE0E2" strokeWidth="5" />
        <polygon points="60,60 100,37 100,83 60,106" fill="none" stroke="#DCE0E2" strokeWidth="5" />
        <path d="M70 54.2 V100.2 M80 48.5 V94.5 M90 42.8 V88.8" stroke="#DCE0E2" strokeWidth="2.5" fill="none" strokeLinecap="butt" />
        <polygon points="60,14 100,37 60,60 20,37" fill="#E0A94A" stroke="#DCE0E2" strokeWidth="5" />
      </g>
    </svg>
  );
}
export const Send = (p: P) => (
  <Icon {...p}>
    <path d="M21 3L10.5 13.5" />
    <path d="M21 3l-6.5 18-4-7.5L3 9.5z" />
  </Icon>
);

export const TreeIcon = (p: P) => (
  <Icon {...p}>
    <path d="M5 4v16M5 6h14M5 12h10M5 18h14" />
  </Icon>
);
export const Clock = (p: P) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </Icon>
);

export const LayoutGrid = (p: P) => (
  <Icon {...p}>
    <rect x="4" y="4" width="7" height="9" rx="1.5" />
    <rect x="13" y="4" width="7" height="5" rx="1.5" />
    <rect x="4" y="15" width="7" height="5" rx="1.5" />
    <rect x="13" y="11" width="7" height="9" rx="1.5" />
  </Icon>
);

export const Stop = (p: P) => (
  <Icon fill="currentColor" stroke="none" {...p}>
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </Icon>
);
export const ArrowDown = (p: P) => (
  <Icon strokeWidth={2} {...p}>
    <path d="M12 5v14M6 13l6 6 6-6" />
  </Icon>
);
export const Wrench = (p: P) => (
  <Icon {...p}>
    <path d="M14.5 6.5a4 4 0 0 0 5 5L11 20a2.1 2.1 0 0 1-3-3l8.5-8.5a4 4 0 0 0-2-2z" />
  </Icon>
);
export const Pdf = (p: P) => (
  <Icon {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5" />
    <path d="M8.5 16.5v-3h1.3a1 1 0 0 1 0 2H8.5M13 13.5v3M13 13.5h1.2" />
  </Icon>
);

export const Mic = (p: P) => (
  <Icon {...p}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
  </Icon>
);
export const Pause = (p: P) => (
  <Icon fill="currentColor" stroke="none" {...p}>
    <rect x="6.5" y="5" width="4" height="14" rx="1.2" />
    <rect x="13.5" y="5" width="4" height="14" rx="1.2" />
  </Icon>
);
export const Play = (p: P) => (
  <Icon fill="currentColor" stroke="none" {...p}>
    <path d="M8 5.2v13.6a1 1 0 0 0 1.5.86l11-6.8a1 1 0 0 0 0-1.72l-11-6.8A1 1 0 0 0 8 5.2z" />
  </Icon>
);
export const Bolt = (p: P) => (
  <Icon {...p}>
    <path d="M13 3L5 13.5h6L10 21l8-10.5h-6z" />
  </Icon>
);
export const Users = (p: P) => (
  <Icon {...p}>
    <circle cx="9" cy="8.5" r="3.2" />
    <path d="M3 19.5c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 5.6a3.2 3.2 0 0 1 0 5.8M18 14.4c1.7.7 3 2.3 3 5.1" />
  </Icon>
);

/** A pencil with a small four-point sparkle at its top-left: "suggest a title" (as Google Keep's). */
export const SparkleEdit = (p: P) => (
  <Icon {...p}>
    <path d="M20.2 8.3l-8.9 8.9-3.6.8.8-3.6 8.9-8.9a1.6 1.6 0 012.2 0l.6.6a1.6 1.6 0 010 2.2z" />
    <path d="M10 3.5l.9 2.1 2.1.9-2.1.9L10 9.5l-.9-2.1L7 6.5l2.1-.9z" fill="currentColor" strokeWidth={1} />
  </Icon>
);
