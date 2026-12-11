export const DEFAULT_SUGGESTION_PROMPTS = {
  "refine-direction":
    "Clarify this project direction in no more than a few sentences. Preserve its intent.",
  "next-step":
    "Given the current project direction and recent work, find one useful capability to add next.",
  maintain:
    "Given the current project direction and recent work, look for areas of friction we should focus on reducing so that building towards the direction is smoother.",
  another: "Given the same context, suggest another direction we could take.",
  prepare:
    "Clean up the recommendation above into a concise, self-contained implementation task. Keep the intended change, its scope, any explicit constraints, and any requested checks. Remove conversational framing and repeated rationale. Return only the task.",
  start: "Let's work on this. Start by checking that it still makes sense.",
};

export type SuggestionPromptAction = keyof typeof DEFAULT_SUGGESTION_PROMPTS;
export type SuggestionPrompts = Readonly<Record<SuggestionPromptAction, string>>;
export type SuggestionPromptSettings = SuggestionPrompts & { readonly keepPriorContext: boolean };
export const DEFAULT_SUGGESTION_PROMPT_SETTINGS: SuggestionPromptSettings = {
  ...DEFAULT_SUGGESTION_PROMPTS,
  keepPriorContext: false,
};
export const SUGGESTION_PROMPT_ACTIONS = [
  "refine-direction",
  "next-step",
  "maintain",
  "another",
  "prepare",
  "start",
] as const;

export function parseSuggestionPrompts(value: unknown): SuggestionPromptSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected suggestion prompt settings.");
  }
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).some(
      (key) => key !== "keepPriorContext" && !Object.hasOwn(DEFAULT_SUGGESTION_PROMPTS, key),
    )
  ) {
    throw new Error("Unrecognized prompt settings.");
  }
  if (Object.hasOwn(record, "keepPriorContext") && typeof record.keepPriorContext !== "boolean") {
    throw new Error("Keep prior context must be on or off.");
  }
  const read = (key: SuggestionPromptAction) => {
    const text = record[key];
    if (!Object.hasOwn(record, key) || typeof text !== "string" || !text.trim()) {
      throw new Error("All prompts must contain text.");
    }
    return text.trim();
  };
  return {
    "refine-direction": Object.hasOwn(record, "refine-direction")
      ? read("refine-direction")
      : DEFAULT_SUGGESTION_PROMPTS["refine-direction"],
    "next-step": read("next-step"),
    maintain: read("maintain"),
    another: read("another"),
    prepare: Object.hasOwn(record, "prepare")
      ? read("prepare")
      : DEFAULT_SUGGESTION_PROMPTS.prepare,
    start: read("start"),
    keepPriorContext: record.keepPriorContext === true,
  };
}

export function assembleSuggestionCleanupMessage(recommendation: string, prompt: string): string {
  return `${recommendation}\n\n${prompt.trim()}`;
}

export type SuggestionContext =
  | { readonly kind: "file" | "directory"; readonly path: string }
  | {
      readonly kind: "code";
      readonly path: string;
      readonly startLine: number;
      readonly text: string;
    }
  | { readonly kind: "message"; readonly passage: string }
  | { readonly kind: "task"; readonly text: string };

export type TaskReference = Exclude<SuggestionContext, { kind: "task" }>;

export function describeTaskReference(reference: TaskReference): string {
  switch (reference.kind) {
    case "file":
      return `File: ${reference.path}`;
    case "directory":
      return `Folder: ${reference.path}`;
    case "code":
      return `${reference.path}:${reference.startLine}\n${reference.text}`;
    case "message":
      return reference.passage;
  }
}

export function wrapTaskReference(reference: string): string {
  const escaped = reference
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `Reference material. Use this block as context for the task.\n<reference>\n${escaped}\n</reference>`;
}

export function assembleSuggestionMessage(
  prompt: string,
  direction = "",
  context: readonly SuggestionContext[] = [],
): string {
  return [
    prompt.trim(),
    ...(direction ? [`Project direction: ${direction}`] : []),
    ...context.map((selected) => {
      switch (selected.kind) {
        case "file":
        case "directory":
          return `Focus on this ${selected.kind}: ${selected.path}`;
        case "code": {
          const indented = selected.text
            .split("\n")
            .map((line) => `    ${line}`)
            .join("\n");
          return `Code excerpt in ${selected.path}:${selected.startLine}:\n\n${indented}`;
        }
        case "message":
          return `Selected message passage:\n\n${selected.passage}`;
        case "task":
          return selected.text;
      }
    }),
  ].join("\n\n");
}
