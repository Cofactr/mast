import type { Ask } from "../../../world";
import type { WfFile } from "../wf/schema";
import { modelOf } from "../proj/model";
import { toDefinition } from "../../../workflow/adapter.ts";
import { reviewPosition } from "../../../workflow/index.ts";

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
  // the module decides; a review that sits on both sides of a PR step is treated as after it
  const position: ReviewPosition = reviewPosition(toDefinition(workflow), ask.step!) === "beforePr" ? "before-pr" : "after-pr";
  return { reviewer, position };
}
