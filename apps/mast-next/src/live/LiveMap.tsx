import { useBridge } from "../api/bridge";
import type { Snapshot } from "../api/contract";
import { summaryOf, type MapSummary } from "./mapSummary";
import { ago } from "../acting/time";
import { NO_PROJECT, projectsOf, type LiveProject } from "./derive";
import "../acting/live.css";

/** A space slug as a name: "personal-workspace" becomes "Personal workspace". */
export const humanSpace = (name: string) => {
  const t = name.replace(/[-_]+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
interface Card {
  p: LiveProject;
  sum: MapSummary;
  recent: number;
}
const cardOf = (s: Snapshot, p: LiveProject): Card => {
  const sum = summaryOf(s, p);
  const recent = Math.max(0, ...p.decisions.map((d) => d.createdAt), sum.lastActivity ?? 0, ...p.items.map((i) => i.createdAt));
  return { p, sum, recent };
};
const DAY = 86_400_000;
/** The map when the bridge serves only the contract: one card per project, most waiting on you first, then most recent. The whole card opens the project. */
export function LiveMap({ onOpenProject }: { onOpenProject: (id: string) => void }) {
  const { snapshot } = useBridge();
  const cards = projectsOf(snapshot)
    .map((p) => cardOf(snapshot, p))
    .sort(
      (a, b) =>
        Number(a.p.id === NO_PROJECT) - Number(b.p.id === NO_PROJECT) || b.p.decisions.length - a.p.decisions.length || b.recent - a.recent,
    );
  if (!cards.length)
    return (
      <div className="mn-empty" data-testid="live-map-empty">
        Mast has no projects to show yet.
      </div>
    );
  const spaces = [...new Set(cards.map((c) => c.p.spaceName))]; // already in need-first order
  return (
    <div className="mn-live-map" data-testid="live-map">
      {spaces.map((sp) => (
        <section key={sp}>
          {sp && <h2>{humanSpace(sp)}</h2>}
          <div className="mn-live-cards">
            {cards
              .filter((c) => c.p.spaceName === sp)
              .map(({ p, sum }) => (
                <button key={p.id} className="mn-live-card" data-testid={`open-project-${p.id}`} onClick={() => onOpenProject(p.id)}>
                  <h3>{p.name}</h3>
                  <p className={p.decisions.length ? "" : "mut"} data-testid={`state-${p.id}`}>
                    {[
                      p.decisions.length ? `${p.decisions.length} ${p.decisions.length === 1 ? "decision" : "decisions"}` : "",
                      sum.working ? `${sum.working} ${sum.working === 1 ? "agent" : "agents"} working` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Quiet"}
                  </p>
                  {sum.lastActivity && (
                    <p className="mut" data-testid={`active-${p.id}`}>
                      {Date.now() - sum.lastActivity < 60_000 ? "Active now" : `Active ${ago(sum.lastActivity)} ago`}
                    </p>
                  )}
                  {sum.where && (
                    <p className="mut" data-testid={`where-${p.id}`}>
                      {sum.where}
                    </p>
                  )}
                  {sum.oldest !== null && sum.oldest > DAY && (
                    <p className="mn-oldest" data-testid={`oldest-${p.id}`}>
                      Oldest decision: {ago(Date.now() - sum.oldest)}
                    </p>
                  )}
                </button>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
