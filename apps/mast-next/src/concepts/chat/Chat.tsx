import { useState } from "react";
import { Icon } from "../../ui";
import type { DisplayCardData } from "../../acting/cardTypes";
import type { ToolStep } from "../../acting/ToolLog";
import { type CardRef } from "./cards";
import "./chat.css";

export interface Msg {
  id: number;
  who: "you" | "agent";
  text?: string;
  images?: { path: string; name: string }[];
  cards?: CardRef[];
  log?: string[];
  /** Live chats: engine display cards and tool steps with their output. */
  display?: DisplayCardData[];
  steps?: ToolStep[];
  /** The transcript entry's own id, and the error its turn ended with. */
  entryId?: string;
  error?: string;
  /** Your message, waiting for the agent's current turn to end. */
  queued?: boolean;
}
const C = (k: CardRef["k"], ref?: string): CardRef => ({ k, ref });
/** What the coordinator answers at each scripted step. Cards read live data from the world; prose is at most one line. */
export const SCRIPT: Record<string, Record<number, Omit<Msg, "id">[]>> = {
  morning: {
    1: [
      { who: "you", text: "status?" },
      {
        who: "agent",
        text: "Release 123 is ready to restart.",
        cards: [C("status")],
        log: ["display_status", "read release 123 job", "list_chats (6)"],
      },
    ],
    2: [{ who: "agent", cards: [C("deck", "release")], log: ["display_release"] }],
    3: [
      {
        who: "agent",
        text: "2 asks are waiting on you.",
        cards: [C("questions", "q-preview,q-merge-docs")],
        log: ["work_outline_read_subtree"],
      },
    ],
    4: [{ who: "agent", cards: [C("workers")], log: ["display_workers"] }],
    5: [{ who: "agent", cards: [C("metric", "disk")], log: ["display_system"] }],
    6: [{ who: "agent", cards: [C("report", "a-coord")], log: ["display_worker_report"] }],
  },
  pipeline: {
    1: [
      { who: "you", text: "Ship the Card display cards." },
      { who: "agent", text: "Planning first.", cards: [C("plan")], log: ["read_chat", "artifact_get_plan", "spawn plan agent"] },
    ],
    2: [{ who: "agent", cards: [C("questions", "q-plan")], log: ["work_outline_create_user_action_request"] }],
    3: [{ who: "agent", text: "Approved. Implementing." }],
    4: [{ who: "agent", cards: [C("workers"), C("metric", "run-tests")], log: ["cargo test -p mast-ui (running)", "display_tests"] }],
    5: [{ who: "agent", cards: [C("report", "a-impl")], log: ["display_worker_report"] }],
    6: [
      {
        who: "agent",
        text: "Ready for your review.",
        cards: [C("review", "q-review-1")],
        log: ["git diff", "work_outline_create_user_action_request"],
      },
    ],
    7: [{ who: "agent", text: "Changes requested (1 of 3). Back to implement." }],
    9: [{ who: "agent", text: "Fixed and re-tested.", cards: [C("compare")], log: ["edit tests_card.rs", "cargo test -p mast-ui"] }],
    10: [{ who: "agent", cards: [C("review", "q-review-2")] }],
    11: [{ who: "agent", text: "Releasing.", cards: [C("deck", "pipe")], log: ["display_release"] }],
    13: [{ who: "agent", cards: [C("metric", "soak")], log: ["display_job"] }],
    15: [{ who: "agent", text: "Release 123 is installed. Restart Mast to pick it up.", cards: [C("status")], log: ["display_status"] }],
  },
};
export const SLASH: { cmd: string; hint: string; cards: CardRef[] }[] = [
  { cmd: "/status", hint: "status card", cards: [C("status")] },
  { cmd: "/workers", hint: "agent list", cards: [C("workers")] },
  { cmd: "/asks", hint: "what needs you", cards: [C("questions", "q-preview,q-merge-docs")] },
  { cmd: "/disk", hint: "disk free", cards: [C("metric", "disk")] },
  { cmd: "/release", hint: "release deck", cards: [C("deck", "release")] },
  { cmd: "/walk", hint: "walk through the diff", cards: [] },
];

export const MicIcon = () => (
  <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);
export function Fold({ log }: { log: string[] }) {
  const [o, setO] = useState(false);
  return (
    <div className={`cx-fold${o ? " open" : ""}`} data-testid="log-fold">
      <button onClick={() => setO(!o)} aria-expanded={o}>
        <Icon n="chevron" />
        Log ({log.length} step{log.length > 1 ? "s" : ""})
      </button>
      {o && log.map((l, i) => <code key={i}>{l}</code>)}
    </div>
  );
}
