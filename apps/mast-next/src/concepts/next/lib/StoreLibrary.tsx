import { useDomain } from "../../../api/domain";
import { tabs } from "../tabs";

/** The workflows in Mast Next's own store: each project's workflow, how many versions it has, and which projects use it. Read-only. */
export function StoreLibraryPage() {
  const w = useDomain();
  const snaps = Object.values(w.core.projects);
  const flows = new Map<string, { id: string; name: string; versions: number; users: string[] }>();
  for (const p of snaps) {
    for (const f of p.workflows) {
      const cur = flows.get(f.id) ?? { id: f.id, name: f.name, versions: 0, users: [] };
      cur.versions = Math.max(cur.versions, p.workflowVersions.filter((v) => v.workflowId === f.id).length);
      if (p.project.workflowId === f.id) cur.users.push(p.project.name);
      flows.set(f.id, cur);
    }
  }
  const rows = [...flows.values()];
  return (
    <div className="mn-lib" data-testid="library-page" data-space="all">
      <header className="mn-libh">
        <h2>Workflows</h2>
        <span className="grow" />
        <span className="mut">Read-only. Change workflows in Mast.</span>
      </header>
      <section className="mn-libs">
        <h4>
          Workflows <small>{rows.length}</small>
        </h4>
        {rows.length === 0 ? (
          <p className="mut" data-testid="lib-empty">
            No workflows in the store yet.
          </p>
        ) : (
          <table className="mn-libt">
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  data-testid={`lib-row-${r.id}`}
                  tabIndex={0}
                  onClick={() => tabs.open(`project:${snaps.find((p) => p.project.workflowId === r.id)?.project.id ?? ""}`)}
                >
                  <th>{r.name}</th>
                  <td data-testid={`lib-version-${r.id}`}>
                    {r.versions} {r.versions === 1 ? "version" : "versions"}
                  </td>
                  <td data-testid={`lib-used-${r.id}`}>
                    {r.users.length === 0 ? "not used yet" : `used by ${r.users.length} project${r.users.length === 1 ? "" : "s"}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
