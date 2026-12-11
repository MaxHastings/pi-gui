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
] as const;
export type WorkflowIntent = (typeof WORKFLOW_ACTIONS)[number]["intent"];

export interface ProjectSuggestionSource {
  readonly kind: "project";
  readonly intent: WorkflowIntent;
  readonly location?: SuggestionLocation;
  readonly passage?: MessageSuggestionSource;
}

export interface MessageSuggestionContext {
  readonly kind: "message";
  readonly passage: string;
  readonly role?: "user" | "assistant";
  readonly projectGoal?: string;
  readonly truncated?: true;
}

export interface ProjectSuggestionContext extends ProjectSuggestionSource {
  readonly selectedCode?: CodeSuggestionContext;
  readonly referencePassage?: MessageSuggestionContext;
  readonly directoryFiles?: readonly string[];
  readonly projectGoal?: string;
  readonly recentRequest?: string;
  readonly recentReply?: string;
  readonly recentFeedback?: string;
  readonly lastRunOutcome?: "completed" | "stopped" | "failed" | "incomplete";
  readonly inProgressRequest?: string;
  readonly steeringAmendments?: readonly string[];
  readonly checkoutHead?: string;
  readonly cleanCheckoutCommit?: string;
  readonly queuedRequests?: readonly string[];
  readonly changedFiles?: readonly { readonly path: string; readonly status: string }[];
  readonly files: readonly {
    readonly path: string;
    readonly excerpt: string;
    readonly source?: "working-tree" | "entry-point" | "recent-commit" | "documentation";
  }[];
}

export interface CodeSuggestionExcerpt extends CodeLocation {
  readonly startLine: number;
  readonly text: string;
}

export interface CodeSuggestionContext {
  readonly anchor: CodeSuggestionExcerpt;
  readonly surroundingSource?: CodeSuggestionExcerpt;
  readonly relatedSource?: CodeSuggestionExcerpt;
  readonly fullFile?: true;
  readonly endLine: number;
  readonly projectGoal?: string;
  readonly symbol?: string;
  readonly truncated?: true;
}

export const MAX_PROJECT_GOAL_LENGTH = 400;

export interface SuggestionProjectGoal {
  readonly text: string;
  readonly revision: string;
}

export interface SaveSuggestionProjectGoal {
  readonly workspaceId: string;
  readonly text: string;
  readonly revision: string;
}
