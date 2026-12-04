import { useEffect, useState, type ReactNode } from "react";
import { player, usePlayer } from "../../player";
import { Icon, Mark } from "../../ui";
import "./common.css";

export const SCENARIOS = [
  { id: "morning", key: "morning", label: "Morning status" },
  { id: "pipeline", key: "ship", label: "Ship a feature" },
] as const;
export type ScenarioId = (typeof SCENARIOS)[number]["id"];

/** Header: brand, the one-line pitch and the SYNTHETIC label. */
export function ConceptHeader({ name, pitch, right }: { name: string; pitch: string; right?: ReactNode }) {
  return (
    <header className="cc-head" data-testid="concept-header">
      <span className="cc-mark">
        <Mark />
      </span>
      <b className="cc-name">Mast</b>
      <span className="cc-concept" data-testid="concept-name">
        {name}
      </span>
      <span className="cc-pitch" data-testid="concept-pitch">
        {pitch}
      </span>
      <span className="grow" />
      {right}
      <span className="cc-syn" title="All data in this prototype is synthetic, based on real work">
        SYNTHETIC DATA
      </span>
    </header>
  );
}

/** Play / step control and caption for the two shared scenarios. Loads Morning status on mount (paused). */
export interface ConceptProps {
  scenario?: "morning" | "ship" | null;
  step?: number;
  play?: boolean;
}
export function ScenarioBar({ children, scenario, step, play }: ConceptProps & { children?: ReactNode }) {
  const p = usePlayer();
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const sc = scenario ?? q.get("scenario");
    const id = sc === "ship" ? "pipeline" : "morning";
    const n = step ?? (Number(q.get("step")) || 0);
    player.load(id, { auto: true });
    for (let k = 0; k < n; k++) player.step();
    if (play ?? q.get("autoplay") === "1") player.play();
    return () => player.stop();
  }, []);
  const label = p.mode === "done" ? "Done" : p.mode === "gate" ? "Your turn" : `${p.i}/${p.total}`;
  const playing = p.mode === "playing";
  return (
    <div className="cc-bar" data-testid="scenario-bar">
      <div className="cc-seg" role="tablist" aria-label="Scenario">
        {SCENARIOS.map((s) => (
          <button
            key={s.id}
            role="tab"
            aria-selected={p.chapter === s.id}
            data-testid={`sc-${s.key}`}
            className={p.chapter === s.id ? "on" : ""}
            onClick={() => player.load(s.id, { auto })}
          >
            {s.label}
          </button>
        ))}
      </div>
      <button
        className="cc-ib"
        data-testid="sc-play"
        aria-label={playing ? "Pause" : "Play"}
        title={playing ? "Pause" : "Play"}
        onClick={() => (playing ? player.pause() : player.play())}
      >
        <Icon n={playing ? "pause" : "play"} />
      </button>
      <button className="cc-ib" data-testid="sc-step" aria-label="Step" title="Step" onClick={() => player.step()}>
        <Icon n="chevron" />
      </button>
      <button
        className="cc-ib"
        data-testid="sc-restart"
        aria-label="Restart"
        title="Restart"
        onClick={() => p.chapter && player.load(p.chapter, { auto })}
      >
        <Icon n="restart" />
      </button>
      <span className="cc-state" data-testid="sc-state">
        {label}
      </span>
      <span className="cc-pips" aria-hidden="true">
        {Array.from({ length: p.total }, (_, i) => (
          <i key={i} className={i < p.i ? "on" : ""} />
        ))}
      </span>
      <label className="cc-auto" title="On: the script answers gates for you after a pause. Off: you answer.">
        <input
          type="checkbox"
          data-testid="sc-auto"
          checked={auto}
          onChange={(e) => {
            setAuto(e.target.checked);
            if (p.chapter) player.load(p.chapter, { auto: e.target.checked });
          }}
        />
        script answers gates
      </label>
      <button
        className="cc-ib sp"
        data-testid="sc-speed"
        title="Playback speed"
        onClick={() => player.setSpeed(p.speed >= 8 ? 1 : p.speed * 2)}
      >
        {p.speed}×
      </button>
      <span className="cc-cap" data-testid="sc-caption">
        <i>SYNTHETIC</i>
        {p.caption}
      </span>
      {children}
    </div>
  );
}

export interface TabDef {
  id: string;
  title: string;
  closable?: boolean;
  badge?: number | string;
  icon?: string;
}
export function TabStrip({
  tabs,
  active,
  onPick,
  onClose,
}: {
  tabs: TabDef[];
  active: string;
  onPick: (id: string) => void;
  onClose: (id: string) => void;
}) {
  return (
    <div className="cc-tabs" role="tablist" data-testid="tabs">
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tab"
          aria-selected={active === t.id}
          className={`cc-tab${active === t.id ? " on" : ""}`}
          data-testid={`tab-${t.id}`}
        >
          <button className="cc-tabb" onClick={() => onPick(t.id)}>
            {t.icon && <Icon n={t.icon} />}
            <span>{t.title}</span>
            {t.badge ? <em>{t.badge}</em> : null}
          </button>
          {t.closable && (
            <button className="cc-x" aria-label={`Close ${t.title}`} onClick={() => onClose(t.id)}>
              <Icon n="x" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export const useTheme = (def: "light" | "dark") =>
  useEffect(() => {
    const t = new URLSearchParams(location.search).get("theme") ?? def;
    const prev = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = t;
    return () => {
      document.documentElement.dataset.theme = prev;
    };
  }, [def]);
