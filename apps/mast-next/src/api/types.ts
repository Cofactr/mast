export type Status = "working" | "waiting" | "idle" | "done";
export interface Step {
  id: string;
  name: string;
  gate?: boolean;
}
export interface Workflow {
  id: string;
  name: string;
  steps: Step[];
}
export interface Project {
  id: string;
  name: string;
  description: string;
  workflow: Workflow;
  itemIds: string[];
}
export interface Item {
  id: string;
  projectId: string;
  title: string;
  stepId: string;
  status: Status;
  chatId?: string;
  link: string;
  linearUrl?: string;
  prUrl?: string;
}
export type EvidenceKind = "mock" | "plan" | "sheet" | "diff" | "tests" | "pr" | "ci" | "release";
export interface Evidence {
  id: string;
  kind: EvidenceKind;
  title: string;
  body: string;
}
export interface Decision {
  id: string;
  itemId: string;
  kind: string;
  title: string;
  description: string;
  evidence: Evidence[];
}
export interface TranscriptEntry {
  id: string;
  author: string;
  text: string;
  time: string;
}
export interface Chat {
  id: string;
  itemId: string;
  title: string;
  status: Status;
  entries: TranscriptEntry[];
}
export interface Vitals {
  working: number;
  waiting: number;
  idle: number;
  accounts: { name: string; usage: number; history: number[] }[];
  diskFreeGb: number;
  cpuPercent: number;
  memoryGb: number;
}
export interface Snapshot {
  projects: Project[];
  items: Item[];
  decisions: Decision[];
  chats: Chat[];
  vitals: Vitals;
}
export interface MastApi {
  readSnapshot(): Promise<Snapshot>;
  subscribe(callback: (snapshot: Snapshot) => void): () => void;
}
