export interface CodeLocation {
  readonly path: string;
  readonly line: number;
}

export interface CodeSuggestionRequest extends CodeLocation {
  readonly workspaceId: string;
  readonly endLine: number;
  readonly codeLine: string;
  readonly symbol?: string;
  readonly selection?: { readonly startColumn: number; readonly endColumn: number };
}

export interface MessageSuggestionSource {
  readonly kind: "message";
  readonly messageId: string;
  readonly start: number;
  readonly end: number;
  readonly includeFollowing?: true;
}

export type SuggestionLocation =
  | (CodeSuggestionRequest & { readonly kind: "code" })
  | { readonly kind: "file" | "directory"; readonly workspaceId: string; readonly path: string };
export const WORKFLOW_ACTIONS = [
  { intent: "next-step", label: "Build" },
  { intent: "maintain", label: "Maintain" },
  { intent: "create-task", label: "Create task" },
] as const;
export type WorkflowIntent = (typeof WORKFLOW_ACTIONS)[number]["intent"];
export type DiscoveryIntent = Exclude<WorkflowIntent, "create-task">;

export interface ProjectTaskSource {
  /** Plain text shown in task review. Carries no path or checkout authority. */
  readonly quote?: { readonly kind: "selection" | "fix" | "discovery"; readonly text: string };
  readonly location?: SuggestionLocation;
  readonly passage?: MessageSuggestionSource;
}

export interface ProjectSuggestionSource extends ProjectTaskSource {
  readonly kind: "project";
  readonly intent: WorkflowIntent;
}

export const MAX_TASK_DRAFT_LENGTH = 16_000;
export const CREATED_TASK_TAG = "pi-gui.task.start";

export interface PrepareTaskDraftInput {
  readonly workspaceId: string;
  readonly sessionId?: string;
  readonly source?: ProjectTaskSource;
  readonly text?: string;
  readonly model?: { readonly provider: string; readonly modelId: string };
}

export interface MessageSuggestionContext {
  readonly kind: "message";
  readonly passage: string;
  readonly role?: "user" | "assistant";
  readonly projectGoal?: string;
  readonly truncated?: true;
}

export interface CodeSuggestionExcerpt extends CodeLocation {
  readonly startLine: number;
  readonly text: string;
}

export interface CodeSuggestionContext {
  readonly anchor: CodeSuggestionExcerpt;
  readonly surroundingSource?: CodeSuggestionExcerpt;
  readonly fullFile?: true;
  readonly endLine: number;
  readonly projectGoal?: string;
  readonly symbol?: string;
  readonly truncated?: true;
}

export interface SuggestionProjectGoal {
  readonly text: string;
  readonly revision: string;
}

export interface SaveSuggestionProjectGoal {
  readonly workspaceId: string;
  readonly text: string;
  readonly revision: string;
}
