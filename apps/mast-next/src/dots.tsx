import { useEffect, useState } from "react";
import { useDesign } from "./design";

/** Colours for activity dots. */
export const HUES = {
  clover: "#38D059",
  cobalt: "#6F92E0",
  bromine: "#DFBE1B",
  fir: "#619C82",
  cadmium: "#FE4B25",
  silicon: "#B5B5B5",
  moss: "#CardsF1DB",
} as const;
export type Hue = keyof typeof HUES;

/** A small strip of dots that breathe while something is live. */
export function Dots({
  hue = "clover",
  live = true,
  className = "",
  label,
  cols = 5,
  h = 14,
}: {
  pattern?: string;
  cols?: number;
  rows?: number;
  h?: number;
  hue?: Hue;
  value?: number;
  live?: boolean;
  className?: string;
  mask?: "rect" | "rounded" | "circle";
  label?: string;
}) {
  const n = Math.max(3, Math.min(7, cols));
  return (
    <span
      className={`mn-dots${live ? " live" : ""} ${className}`}
      role="img"
      aria-label={label ?? "activity"}
      style={{ ["--h" as string]: HUES[hue], height: h }}
    >
      {Array.from({ length: n }, (_, i) => (
        <i key={i} style={{ animationDelay: `${i * 0.12}s` }} />
      ))}
    </span>
  );
}

/** An activity pill: a few dots and the verb. */
export function VerbPill({
  verbs,
  hue = "clover",
  big = false,
  testid = "verb-pill",
  still = false,
  detail,
}: {
  verbs: string | string[];
  hue?: Hue;
  pattern?: string;
  big?: boolean;
  testid?: string;
  still?: boolean;
  detail?: string;
}) {
  const list = Array.isArray(verbs) ? verbs : [verbs];
  const [i, setI] = useState(0);
  const { activity } = useDesign();
  const [secs, setSecs] = useState(() => 12 + (((list[0]?.length ?? 3) * 7) % 50));
  useEffect(() => {
    if (activity !== "line") return;
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [activity]);
  useEffect(() => {
    if (list.length < 2 || still) return;
    const t = setInterval(() => setI((n) => (n + 1) % list.length), 2400);
    return () => clearInterval(t);
  }, [list.length, still]);
  if (activity === "line")
    return (
      <span className={`vline h-${hue}`} data-testid={testid} role="status">
        <i className="pulsedot" style={{ ["--h" as string]: HUES[hue] }} />
        <span>
          {list[i % list.length]} · {secs} s{detail ? ` · ${detail}` : ""}
        </span>
      </span>
    );
  return (
    <span className={`vpill h-${hue}${big ? " big" : ""}`} data-testid={testid} role="status">
      <Dots hue={hue} live={!still} h={big ? 14 : 11} />
      <span className="vv" key={list[i % list.length]}>
        {list[i % list.length]}
      </span>
    </span>
  );
}
export const MiniDots = ({ hue = "cobalt" }: { hue?: Hue }) => <Dots cols={3} h={10} hue={hue} className="mini" />;
