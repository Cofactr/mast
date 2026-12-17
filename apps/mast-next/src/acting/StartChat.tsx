import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  defaultHarness,
  defaultModel,
  defaultOptions,
  defaultReasoning,
  useActions,
  type HarnessOption,
  type ModelChoice,
  type WorkTarget,
} from "../api/actions";
import { transport, useBridge } from "../api/bridge";
import { tabs } from "../concepts/next/tabs";
import { ProjectFolder, UseWorkflow } from "../concepts/next/wf/Dialogs";
import { useDomain } from "../api/domain";
import { nextApi } from "../api/engine";
import { useEscapeLayer } from "../escape";
import { ActionUnavailable, RunLine, useRun } from "./act";
import { loadConfig, saveConfig } from "./lastConfig";
import "./act.css";

/** Who asked for a new chat: a project or an item. Null target means "pick a project in the dialog". */
let open: { target: WorkTarget | null; preset?: StartPreset } | null = null;
/** A first prompt and the run it continues, when the dialog is opened from somewhere that already knows them. */
export interface StartPreset {
  prompt: string;
  /** Start a side chat beside this planner chat instead of a run of the project's workflow. */
  plannerChatId: string;
}
const subs = new Set<() => void>();
export const startChat = {
  open(target: WorkTarget | null = null, preset?: StartPreset) {
    open = { target, preset };
    subs.forEach((f) => f());
  },
  close() {
    open = null;
    subs.forEach((f) => f());
  },
};
const useOpen = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => open,
  );

/** "New chat" on a project, an item or a ticket: what to ask, which agent and model, and whether it gets its own worktree. */
export function StartChatDialog() {
  const o = useOpen();
  return o ? <Dialog key={`${o.target?.kind}:${o.target?.id}:${o.preset?.plannerChatId ?? ""}`} initial={o.target} preset={o.preset} /> : null;
}
function Dialog({ initial, preset }: { initial: WorkTarget | null; preset?: StartPreset }) {
  const { snapshot } = useBridge();
  const domain = useDomain();
  // the store's own projects: the bridge snapshot has none on Mast Next
  const projects = domain.standIn.projectMeta;
  const { api } = useActions();
  const [target, setTarget] = useState<WorkTarget | null>(
    initial ?? (projects[0] ? { kind: "project", id: projects[0].id } : null),
  );
  const [prompt, setPrompt] = useState(preset?.prompt ?? "");
  const [workflowState, setWorkflowState] = useState<"loading" | "attached" | "unattached" | "error">("loading");
  const [choosingWorkflow, setChoosingWorkflow] = useState(false);
  const projectId = target?.kind === "project" ? target.id : Object.values(domain.core.projects).find((p) => p.tickets.some((ticket) => ticket.id === target?.id))?.project.id;
  const existingFolder = projectId ? domain.core.projects[projectId]?.project.executionRoot ?? null : null;
  const [folderPath, setFolderPath] = useState<string | null>(existingFolder);
  useEffect(() => { setFolderPath(existingFolder); }, [projectId, existingFolder]);
  useEffect(() => {
    // a side chat needs no workflow, only the project's folder
    if (domain.source !== "next" || !projectId || preset) { setWorkflowState("attached"); return; }
    let active = true;
    setWorkflowState("loading"); setChoosingWorkflow(false);
    void nextApi.projectWorkflow(projectId).then((selected) => { if (active) setWorkflowState(selected ? "attached" : "unattached"); }, () => { if (active) setWorkflowState("error"); });
    return () => { active = false; };
  }, [domain.source, projectId]);
  const [harnesses, setHarnesses] = useState<HarnessOption[]>([]);
  const [harness, setHarness] = useState("");
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  const [model, setModel] = useState("");
  const [reasoning, setReasoning] = useState<string | null>(null);
  const [modelOptions, setModelOptions] = useState<Record<string, string>>({});
  // what this item, its project or the last chat anywhere used; Mast's own defaults when there is none
  const storedConfig = projectId ? domain.core.projects[projectId]?.project.lastStartConfig : null;
  const saved = useRef(domain.source === "next" ? storedConfig ?? null : loadConfig(target, snapshot.items));
  const [worktree, setWorktree] = useState<"new" | "shared">(saved.current?.worktree === "shared" ? "shared" : "new");
  useEffect(() => {
    if (domain.source !== "next") return;
    const config = projectId ? domain.core.projects[projectId]?.project.lastStartConfig : null;
    saved.current = config ?? null;
    setWorktree(config?.worktree === "shared" ? "shared" : "new");
    const nextHarness = config?.harness && harnesses.some((option) => option.id === config.harness) ? config.harness : defaultHarness(harnesses);
    if (nextHarness) {
      if (nextHarness === harness && models) {
        const selected = models.find((option) => option.id === config?.model) ?? defaultModel(models);
        setModel(selected?.id ?? "");
        setReasoning(config?.reasoning && selected?.reasoningLevels.includes(config.reasoning) ? config.reasoning : defaultReasoning(selected?.reasoningLevels ?? []));
        setModelOptions(config?.modelOptions ? Object.fromEntries(Object.entries(config.modelOptions).filter((entry): entry is [string, string] => entry[1] !== undefined)) : defaultOptions(selected));
      }
      setHarness(nextHarness);
    }
  }, [projectId]);
  const run = useRun(1000);
  const area = useRef<HTMLTextAreaElement>(null);
  useEscapeLayer(() => startChat.close());
  const actions = transport.api?.actions;
  useEffect(() => {
    area.current?.focus();
    actions?.harnesses().then(
      (h) => {
        setHarnesses(h);
        setHarness((cur) => cur || (h.some((x) => x.id === saved.current?.harness) ? saved.current!.harness : defaultHarness(h)));
      },
      () => setHarnesses([]),
    );
  }, [actions]);
  // the models of the chosen harness, and what Mast's own picker would choose among them
  useEffect(() => {
    if (!harness) return;
    setModels(null);
    actions?.models(harness).then(
      (m) => {
        const last = saved.current?.harness === harness ? saved.current : null;
        const d = m.find((x) => x.id === last?.model) ?? defaultModel(m);
        setModels(m);
        setModel(d?.id ?? "");
        setReasoning(
          last?.reasoning && d?.reasoningLevels.includes(last.reasoning) ? last.reasoning : defaultReasoning(d?.reasoningLevels ?? []),
        );
        // saved choices only where the model still offers them
        const own = defaultOptions(d);
        for (const o of d?.options ?? []) {
          const v = last?.modelOptions[o.id];
          if (v && o.choices.some((c) => c.id === v)) own[o.id] = v;
        }
        setModelOptions(own);
      },
      () => setModels([]),
    );
  }, [harness, actions]);
  const chosen = models?.find((m) => m.id === model);
  const pickModel = (id: string) => {
    const m = models?.find((x) => x.id === id);
    setModel(id);
    setReasoning((cur) => (cur && m?.reasoningLevels.includes(cur) ? cur : defaultReasoning(m?.reasoningLevels ?? [])));
    setModelOptions(defaultOptions(m));
  };
  const name = !target
    ? ""
    : target.kind === "project"
      ? (projects.find((p) => p.id === target.id)?.name ?? "")
      : (snapshot.items.find((i) => i.id === target.id)?.title ?? "");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!api || !target || !prompt.trim() || !harness) return;
    const r = await run.go(
      async () => {
        if (domain.source === "next" && projectId) {
          await nextApi.itemAction({ type: "setLastStartConfig", projectId, config: { harness, model: model || null, reasoning, modelOptions, worktree }, operationId: crypto.randomUUID() });
        }
        return preset && target.kind === "project"
          ? api.startSideChat({ projectId: target.id, plannerChatId: preset.plannerChatId, prompt: prompt.trim(), harness, model: model || null })
          : api.startChat({ target, prompt: prompt.trim(), config: { harness, model: model || null, reasoning, modelOptions }, worktree });
      },
      "Started.",
    );
    if (r.ok) {
      if (domain.source !== "next") saveConfig(target, snapshot.items, { harness, model: model || null, reasoning, modelOptions, worktree });
      startChat.close();
      tabs.open(`chat:${r.value.chatId}`);
    }
  };
  return (
    <div className="mn-dialog-back" onMouseDown={(e) => e.target === e.currentTarget && startChat.close()}>
      <div className="mn-dialog" role="dialog" aria-modal="true" aria-label={preset ? "New chat on this plan" : target?.kind === "project" ? "Start planning" : "Start a chat"} data-testid="start-chat">
        <form onSubmit={submit}>
          <h3>{preset ? "New chat on this plan" : target?.kind === "project" ? "Start planning" : "Start a chat"}{name ? ` on ${name}` : ""}</h3>
          {preset && (
            <p className="mut" data-testid="side-chat-note">
              Separate plan chat
            </p>
          )}
          {!initial && (
            <label>
              Project
              <select
                data-testid="start-project"
                value={target?.id ?? ""}
                onChange={(e) => setTarget({ kind: "project", id: e.target.value })}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {target?.kind === "project" && !preset ? "What should the plan cover?" : "What should it do?"}
            <textarea ref={area} rows={4} data-testid="start-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          <div className="mn-dialog-row">
            {!preset && target?.kind === "project" && <p className="mut">Used for steps that don't choose their own agent</p>}
            <label>
              Agent
              <select data-testid="start-harness" value={harness} onChange={(e) => setHarness(e.target.value)}>
                {harnesses.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Model
              <select data-testid="start-model" value={model} onChange={(e) => pickModel(e.target.value)}>
                {(models ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            {chosen && chosen.reasoningLevels.length > 0 && (
              <label>
                Reasoning
                <select data-testid="start-reasoning" value={reasoning ?? ""} onChange={(e) => setReasoning(e.target.value)}>
                  {chosen.reasoningLevels.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="mn-dialog-row">
            {(chosen?.options ?? []).map((o) => (
              <label key={o.id}>
                {o.label}
                <select
                  data-testid={`start-option-${o.id}`}
                  value={modelOptions[o.id] ?? o.defaultChoice}
                  onChange={(e) => setModelOptions({ ...modelOptions, [o.id]: e.target.value })}
                >
                  {o.choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <label>
              Works in
              <select data-testid="start-worktree" value={worktree} onChange={(e) => setWorktree(e.target.value as "new" | "shared")}>
                <option value="new">Its own worktree</option>
                <option value="shared">The shared checkout</option>
              </select>
            </label>
          </div>
          {workflowState === "unattached" && <div role="status">Workflow required <button type="button" onClick={() => setChoosingWorkflow(true)}>Use workflow</button></div>}
          {domain.source === "next" && projectId && !folderPath && <><p role="status">Project folder required</p><ProjectFolder projectId={projectId} initialPath={existingFolder} onSaved={setFolderPath} /></>}
          {workflowState === "error" && <p role="alert">Workflow unavailable</p>}
          {choosingWorkflow && projectId && <UseWorkflow projectId={projectId} onAttached={() => { setWorkflowState("attached"); setChoosingWorkflow(false); }} />}
          <div className="mn-dialog-foot">
            {!api ? (
              <ActionUnavailable />
            ) : (
              <button
                className="btn primary"
                data-testid="start-submit"
                disabled={workflowState !== "attached" || (domain.source === "next" && !folderPath) || !prompt.trim() || !target || (!harness || !models) || run.run.t === "sending"}
              >
                Start chat
              </button>
            )}
            <button type="button" className="btn" data-testid="start-cancel" onClick={() => startChat.close()}>
              Cancel
            </button>
            <RunLine run={run.run} sending="Starting…" testid="start-status" />
          </div>
        </form>
      </div>
    </div>
  );
}
