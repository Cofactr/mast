import { useEffect } from "react";
import { player, usePlayer } from "../../player";
import { Icon } from "../../ui";

/** Play/step control for the two comparison scenarios. Drives the shared player (world.ts + scenarios.ts). */
export const SCENARIOS = [
  { id: "morning", name: "Morning status" },
  { id: "pipeline", name: "Ship a feature" },
] as const;

export interface ConceptProps {
  scenario?: "morning" | "ship" | null;
  step?: number;
  play?: boolean;
}
/** Honours the picker contract: an incoming scenario, step count and play flag (falls back to the URL). */
export function useScenarioBoot(props: ConceptProps = {}) {
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const s = props.scenario ?? q.get("scenario") ?? "morning";
    const n = props.step ?? (Number(q.get("step")) || 0);
    const sp = Number(q.get("showspeed"));
    if (sp) player.setSpeed(sp);
    player.load(s === "ship" ? "pipeline" : s === "pipeline" ? "pipeline" : "morning", { auto: q.get("gates") !== "me" });
    for (let i = 0; i < n; i++) player.step();
    if (props.play || q.get("play") === "1") player.play();
    return () => player.stop();
  }, []); // eslint-disable-line
}

export function ScenarioBar({ compact = false, extraTab }: { compact?: boolean; extraTab?: React.ReactNode }) {
  const p = usePlayer();
  const playing = p.mode === "playing";
  return (
    <div className={`scn${compact ? " compact" : ""}`} data-testid="scenario-bar" data-mode={p.mode}>
      <div className="scn-row">
        <div className="scn-seg" role="tablist" aria-label="Scenario">
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              role="tab"
              aria-selected={p.chapter === s.id}
              className={p.chapter === s.id ? "on" : ""}
              data-testid={`scn-${s.id}`}
              onClick={() => player.load(s.id, { auto: p.auto })}
            >
              {s.name}
            </button>
          ))}
          {extraTab}
        </div>
        <button
          className="scn-b"
          data-testid="scn-play"
          onClick={() => (playing ? player.pause() : player.play())}
          title={playing ? "Pause" : "Play"}
        >
          <Icon n={playing ? "pause" : "play"} />
          {p.mode === "done" ? "Replay" : playing ? "Pause" : "Play"}
        </button>
        <button className="scn-b" data-testid="scn-step" onClick={() => player.step()} disabled={p.mode === "done"} title="Step">
          <Icon n="chevron" />
          Step
        </button>
        <button
          className="scn-b ic"
          data-testid="scn-restart"
          onClick={() => p.chapter && player.load(p.chapter, { auto: p.auto })}
          title="Restart"
        >
          <Icon n="restart" />
        </button>
        <span className="scn-pips" aria-hidden="true">
          {Array.from({ length: p.total }).map((_, i) => (
            <i key={i} className={i < p.i ? "on" : ""} />
          ))}
        </span>
        <span className="scn-state" data-testid="scn-state">
          {p.mode === "done"
            ? "Done"
            : p.mode === "gate"
              ? "Waiting for you"
              : p.mode === "playing"
                ? "Playing"
                : p.mode === "paused"
                  ? "Paused"
                  : "Idle"}{" "}
          · {p.i}/{p.total}
        </span>
        <select className="scn-sp" aria-label="Speed" value={p.speed} onChange={(e) => player.setSpeed(Number(e.target.value))}>
          {[1, 2, 4, 8].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        <label className="scn-chk" title="Off: the demo makes the decisions for you">
          <input
            type="checkbox"
            data-testid="scn-me"
            checked={!p.auto}
            onChange={(e) => {
              if (p.chapter) player.load(p.chapter, { auto: !e.target.checked });
            }}
          />
          I make the decisions
        </label>
      </div>
      <div className="scn-cap" data-testid="scn-caption">
        <span className="syn">SYNTHETIC</span>
        {p.caption}
      </div>
    </div>
  );
}
