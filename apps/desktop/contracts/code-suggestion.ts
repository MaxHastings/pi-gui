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
  readonly preview?: string;
}

export const MAINTENANCE_TOPICS = ["Structure", "Reliability", "Performance"] as const;

export const MAX_SUGGESTION_FOCUS_LENGTH = 80;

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
  readonly intent: "next-step" | "continue" | "pivot" | "investigate" | "cleanup" | "maintain";
  readonly focus?: string;
  readonly location?: SuggestionLocation;
  readonly passage?: MessageSuggestionSource;
}

export type SuggestionSource =
  CodeSuggestionRequest | MessageSuggestionSource | ProjectSuggestionSource;

export function isMessageSuggestionSource(
  source: SuggestionSource,
): source is MessageSuggestionSource {
  return "kind" in source && source.kind === "message";
}

export function isProjectSuggestionSource(
  source: SuggestionSource,
): source is ProjectSuggestionSource {
  return "kind" in source && source.kind === "project";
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
  readonly playtestResults?: readonly {
    readonly title: string;
    readonly outcome: string;
    readonly result: "works" | "still-broken";
  }[];
  readonly lastRunOutcome?: "completed" | "stopped" | "failed" | "incomplete";
  readonly inProgressRequest?: string;
  readonly steeringAmendments?: readonly string[];
  readonly checkoutHead?: string;
  readonly workRevision?: string;
  readonly queuedRequests?: readonly string[];
  readonly savedSteps?: readonly string[];
  readonly changedFiles?: readonly { readonly path: string; readonly status: string }[];
  readonly files: readonly {
    readonly path: string;
    readonly excerpt: string;
    readonly source?: "working-tree" | "entry-point" | "recent-commit" | "documentation";
  }[];
}

export type SuggestionContext =
  CodeSuggestionContext | MessageSuggestionContext | ProjectSuggestionContext;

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

export const SUGGESTION_AVAILABILITIES = ["try-now", "parallel", "after"] as const;
export type SuggestionAvailability = (typeof SUGGESTION_AVAILABILITIES)[number];

export interface CodeSuggestion {
  readonly availability?: SuggestionAvailability;
  readonly title: string;
  readonly description: string;
}

export interface SuggestionCard extends CodeSuggestion {
  readonly maintenance?: "repair" | "prevent";
  readonly plan?: Exclude<CodeSuggestionPlanResult, { state: "unavailable" }>;
}

export interface ProjectWorkflowRecommendation {
  readonly action: "build" | "fix" | "clean";
  readonly reason: string;
}

export type CodeSuggestionResult = (
  | { readonly state: "suggestion"; readonly suggestions: readonly SuggestionCard[] }
  | { readonly state: "none" }
  | { readonly state: "unavailable"; readonly message: string }
) & {
  readonly context?: SuggestionContext;
  readonly workflowRecommendation?: ProjectWorkflowRecommendation;
};

export type GetCodeSuggestion = (
  request: Omit<CodeSuggestionRequest, "workspaceId">,
) => Promise<CodeSuggestionResult>;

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

export interface SuggestionChoice {
  readonly question: string;
  readonly answer: string;
}

export interface CodeSuggestionPlanRequest {
  readonly sessionId: string;
  readonly source: SuggestionSource;
  readonly suggestion: CodeSuggestion;
  readonly choices: readonly SuggestionChoice[];
  readonly smallerThan?: SuggestionBuildStep;
  readonly largerThan?: SuggestionBuildStep;
  readonly continuePlaytestId?: string;
}

export interface ParallelSuggestionBasis {
  readonly commit: string;
  readonly workRevision: string;
}

export const MAX_SUGGESTION_PLAN_TEXT_LENGTH = 16_384;

export function readSuggestionText(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_SUGGESTION_PLAN_TEXT_LENGTH) return "";
  return value.trim();
}

export interface SuggestionBuildStep {
  readonly outcome: string;
  readonly work: string;
  readonly verify: string;
  readonly assumption?: string;
}

export function parseSuggestionBuildStep(value: unknown): SuggestionBuildStep | undefined {
  if (!value || typeof value !== "object") return undefined;
  const fields = value as Partial<Record<keyof SuggestionBuildStep, unknown>>;
  const outcome = readSuggestionText(fields.outcome);
  const work = readPlanProse(fields.work);
  const verify = readPlanProse(fields.verify);
  const assumption = readSuggestionText(fields.assumption);
  if (
    !outcome ||
    !work ||
    !verify ||
    outcome.length + work.length + verify.length + assumption.length >
      MAX_SUGGESTION_PLAN_TEXT_LENGTH
  ) {
    return undefined;
  }
  return { outcome, work, verify, ...(assumption ? { assumption } : {}) };
}

function readPlanProse(value: unknown): string {
  if (!Array.isArray(value)) return readSuggestionText(value);
  const paragraphs = value.map(readSuggestionText);
  return paragraphs.every(Boolean) ? paragraphs.join("\n\n") : "";
}

export type CodeSuggestionPlanResult =
  | { readonly state: "question"; readonly question: string; readonly options: readonly string[] }
  | {
      readonly state: "ready";
      readonly step: SuggestionBuildStep;
      readonly parallelBasis?: ParallelSuggestionBasis;
    }
  | { readonly state: "blocked"; readonly prerequisite: string }
  | { readonly state: "unavailable"; readonly message: string };

export interface BuildCodeSuggestionRequest extends CodeSuggestionPlanRequest {
  readonly step: SuggestionBuildStep;
  readonly repairPlaytestId?: string;
  readonly savedStepId?: string;
  readonly parallelBasis?: ParallelSuggestionBasis;
}

export function activeRequestIndex(
  messages: readonly {
    readonly kind: string;
    readonly role?: string;
    readonly text?: string;
    readonly steering?: true;
  }[],
): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    const text = message?.text?.trim();
    if (
      message?.kind === "message" &&
      message.role === "user" &&
      !message.steering &&
      text &&
      !/^continue[.!]?$/i.test(text)
    )
      return index;
  }
  return -1;
}

export const PLAYTEST_REPAIR_INTRO = "Repair the failed playtest.";
export const CLEANUP_BUILD_INTRO = "Implement the agreed cleanup only.";

export const SUGGESTION_DRAFT_INTRO = {
  project: "Explore this next step for the current project.",
  investigate: "Investigate this issue in the current project.",
  cleanup: "Explore this behavior-preserving cleanup for the current project.",
  message: "Explore this suggestion from ",
  file: "Explore this suggestion at ",
} as const;

export function suggestionDraftTitle(text: string): string | undefined {
  const [intro, ...lines] = text.trim().split(/\r?\n/);
  if (
    intro === SUGGESTION_DRAFT_INTRO.project ||
    intro === SUGGESTION_DRAFT_INTRO.investigate ||
    intro === SUGGESTION_DRAFT_INTRO.cleanup ||
    intro?.startsWith(SUGGESTION_DRAFT_INTRO.message) ||
    intro?.startsWith(SUGGESTION_DRAFT_INTRO.file)
  ) {
    return lines.find((line) => line.trim())?.trim();
  }
}

export function formatSuggestionStep(
  choices: readonly SuggestionChoice[],
  step?: SuggestionBuildStep,
): string[] {
  return [
    ...(step
      ? [
          `Outcome: ${step.outcome}`,
          `Scope: ${step.work}`,
          ...(step.assumption ? [`Assumption: ${step.assumption}`] : []),
          `Verify: ${step.verify}`,
        ]
      : []),
    ...(step && choices.length
      ? ["Earlier choices (context only). Follow the approved scope if any choice goes further."]
      : []),
    ...choices.map(({ question, answer }) => `- ${question} ${answer}`),
  ];
}
