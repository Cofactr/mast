import { createContext, useContext, type ReactNode } from "react";

const P: Record<string, string> = {
  chevron: "M9 6l6 6-6 6",
  down: "M12 5v14M5 12l7 7 7-7",
  play: "M7 4.5v15l12-7.5z",
  pause: "M8 5v14M16 5v14",
  restart: "M4 4v6h6M4.5 15a8 8 0 1 0 2-8.5L4 10",
  send: "M12 19V5M5 12l7-7 7 7",
  stop: "M7 7h10v10H7z",
  clip: "M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 5 5l-8.5 8.5a1.7 1.7 0 0 1-2.5-2.5L15 6.5",
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  check: "M5 12.5l4.5 4.5L19 7",
  x: "M6 6l12 12M18 6L6 18",
  copy: "M9 9h10v11H9zM5 15V4h10",
  expand: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7",
  sun: "M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6L4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8",
  moon: "M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M21 21l-5-5",
  spark: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z",
  wrench: "M14.5 6a4 4 0 0 0 4.9 4.9L21 12.5 12.5 21 3 11.5 11.5 3z",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  rail: "M4 5h16v14H4zM9 5v14",
  insp: "M4 5h16v14H4zM15 5v14",
  branch: "M6 4v12M6 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4M18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4M18 8c0 6-12 3-12 8",
  cmd: "M9 9V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z",
  alert: "M12 4l9 16H3zM12 10v4M12 17h.01",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01",
  plus: "M12 5v14M5 12h14",
  table: "M4 5h16v14H4zM4 10h16M10 5v14",
  code: "M9 7l-5 5 5 5M15 7l5 5-5 5",
  tree: "M5 4h5v4H5zM14 10h5v4h-5zM14 17h5v4h-5zM7.5 8v11h6.5M7.5 12h6.5",
  diff: "M12 4v8M8 8h8M8 18h8",
  chart: "M5 20V10M11 20V4M17 20v-7M3 20h18",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  users: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M3 20a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M17 14a6 6 0 0 1 4 6",
};
export function Icon({ n, className = "" }: { n: keyof typeof P | string; className?: string }) {
  return (
    <svg className={`i ${className}`} viewBox="0 0 24 24" aria-hidden="true">
      <path d={P[n] ?? P.cube} />
    </svg>
  );
}
export const Mark = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <defs>
      <linearGradient id="mk" x1="0" x2="1" y1="0" y2="1">
        <stop offset="0" stopColor="#CardsF1DB" />
        <stop offset=".5" stopColor="#38D059" />
        <stop offset="1" stopColor="#3F69CC" />
      </linearGradient>
    </defs>
    <circle cx="12" cy="8" r="4.2" fill="url(#mk)" />
    <path d="M12 12.5V21M7 21h10M12 14L6.5 20M12 14l5.5 6" stroke="#B5B5B5" strokeWidth="1.4" strokeLinecap="round" fill="none" />
  </svg>
);

export interface UIContext {
  expanded: Record<string, boolean>;
  toggle: (k: string, def?: boolean) => void;
  isOpen: (k: string, def: boolean) => boolean;
  mark: boolean;
  openBlock: (b: import("./types").Block) => void;
  copy: (text: string, what?: string) => void;
  resolveGate: (rowId: string, key: string, text?: string) => void;
  gateCountdown: number | null;
  holdGate: (v: boolean) => void;
  askAbout: (ref: string) => void;
  sendAnswer: (text: string) => void;
}
const Ctx = createContext<UIContext>(null as never);
export const UIProvider = ({ value, children }: { value: UIContext; children: ReactNode }) => (
  <Ctx.Provider value={value}>{children}</Ctx.Provider>
);
export const useUI = () => useContext(Ctx);

export function fmtTime(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
