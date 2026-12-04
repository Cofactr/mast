import { useDomain } from "../../../api/domain";
import { askHome, REGIONS, regionStatus, wfView } from "../../canvas/layout";
import { DEFS } from "../../canvas/layout";

/** A short project page for the map's projects that have no project view of their own yet: workflows, who is working, what needs you. */
export function RegionProject({ id, onOpenAsk }: { id: string; onOpenAsk: (id: string) => void }) {
  const w = useDomain();
  const r = REGIONS.find((x) => x.id === id);
  if (!r) return <div className="mn-empty">This project is no longer on the map.</div>;
  const st = regionStatus(r, w);
  const asks = w.standIn.decisions.filter((a) => !a.res && askHome(a, w).project === r.id);
  return (
    <div className="mn-regionproj" data-testid={`project-page-${id}`}>
      <header>
        <h2>{r.name}</h2>
        <span className="mut">{r.sub}</span>
        <span className={`cst s-${st.status}`}>
          {st.status === "needs"
            ? `${st.needs} need${st.needs === 1 ? "s" : ""} you`
            : st.status === "working"
              ? `${st.live} running`
              : "idle"}
        </span>
      </header>
      <h5>Workflows</h5>
      <ul>
        {r.wfs.map((x) => {
          const v = wfView(x.id, w);
          return (
            <li key={x.id}>
              <b>{DEFS[x.id].title}</b>
              <span>{v.runTitle}</span>
              {v.live && <em>running</em>}
            </li>
          );
        })}
      </ul>
      <h5>Needs you</h5>
      {asks.length === 0 ? (
        <p className="mut">Nothing right now.</p>
      ) : (
        <ul>
          {asks.map((a) => (
            <li key={a.id}>
              <button className="mn-chip" onClick={() => onOpenAsk(a.id)}>
                <i className="mn-wdot" /> {a.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
