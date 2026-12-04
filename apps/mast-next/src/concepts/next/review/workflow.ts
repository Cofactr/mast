import type { Ask } from "../../../world";
import type { WfFile } from "../wf/schema";
import { modelOf } from "../proj/model";

export type ReviewReviewer = "human" | "agent" | "agent-then-human";
export type ReviewPosition = "before-pr" | "after-pr";

export function reviewWorkflow(ask: Ask, workflow?: WfFile): { reviewer: ReviewReviewer; position: ReviewPosition } {
  const fallback = { reviewer: "agent-then-human" as const, position: "after-pr" as const };
  if (!workflow || ask.cat !== "review") return fallback;
  const body = modelOf(workflow).body;
  const step = body.find((candidate) => candidate.id === ask.step);
  if (!step) return fallback;
  const type = step.node.reviewer?.type;
  const reviewer: ReviewReviewer = type === "human" || type === "agent" || type === "agent-then-human" ? type : fallback.reviewer;
  const position = body.slice(0, step.idx).some((candidate) => candidate.node.makes) ? "after-pr" : "before-pr";
  return { reviewer, position };
}
