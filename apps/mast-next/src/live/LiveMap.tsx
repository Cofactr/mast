import { useBridge } from "../api/bridge";
import { projectsOf } from "./derive";
import "./live.css";

/** The map when the bridge serves only the contract: one card per project with its counts. No workflow drawings until Mast serves definitions. */
export function LiveMap({ onOpenProject }: { onOpenProject: (id: string) => void }) {
  const { snapshot } = useBridge();
  const projects = projectsOf(snapshot);
  if (!projects.length)
    return (
      <div className="mn-empty" data-testid="live-map-empty">
        Mast has no projects to show yet.
      </div>
    );
  const spaces = [...new Set(projects.map((p) => p.spaceName))];
  return (
    <div className="mn-live-map" data-testid="live-map">
      {spaces.map((sp) => (
        <section key={sp}>
          {sp && <h2>{sp}</h2>}
          <div className="mn-live-cards">
            {projects
              .filter((p) => p.spaceName === sp)
              .map((p) => (
                <article key={p.id} className="mn-live-card" data-testid={`live-project-${p.id}`}>
                  <h3>{p.name}</h3>
                  <p className="mut">
                    {p.items.length} item{p.items.length === 1 ? "" : "s"}
                    {p.decisions.length > 0 && ` · ${p.decisions.length} need${p.decisions.length === 1 ? "s" : ""} you`}
                  </p>
                  <button className="btn sm" data-testid={`open-project-${p.id}`} onClick={() => onOpenProject(p.id)}>
                    Open project
                  </button>
                </article>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
