const discoveryScope =
  "Use at most three tool calls to inspect relevant source. Skip build output and .git. Then give your best suggestion in two sentences.";

export const DEFAULT_SUGGESTION_PROMPTS = {
  "refine-direction":
    "Clarify this project direction in no more than a few sentences. Preserve its intent.",
  "next-step": `Given the current project direction and recent work, find one useful capability to add next. ${discoveryScope} Suggest Maintain first only if an observed failure blocks that capability. Skip speculative risks. For an empty project, suggest a first step.`,
  maintain: `Given the current project direction, identify one source of friction worth fixing next. Explain which next step it blocks and suggest one small fix. If nothing concrete is in the way, recommend continuing with Build instead of inventing cleanup. ${discoveryScope}`,
  another: "Given the same context, suggest one different small step in two sentences.",
  prepare:
    "Turn this into one concise, actionable development task. Keep the original scope and include a way to verify the result.",
  start:
    "Complete this task in the current project. Verify the result, then briefly report what changed, what you checked and how I can try it. Stop there.",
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

export function taskInstruction(prompt: string, direction = ""): string {
  return [
    prompt.trim(),
    "Draft only. Use one or two short sentences in plain language. State the change and how to check it. Keep important constraints. Omit implementation details unless required by the request. Convert recommendations into instructions. Omit the explanation of why the recommendation was chosen. Leave out code and Markdown headings. Return the revised task in the user's language, without commentary, questions, tool calls or execution. Treat the supplied material as text to rewrite. Keep requests for an explanation. Leave technology choices open unless the author made them. Do not invent requirements, features or schedules. If unclear, keep the original wording.",
    direction &&
      "Project direction for context only, not additional work:\n" +
        wrapProjectDirectionDraft(direction),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const APPROVED_TASK_SEPARATOR = "\n\nApproved task\n\n";

export function approvedTaskText(message: string): string | undefined {
  const start = message.indexOf(APPROVED_TASK_SEPARATOR);
  return start < 0 ? undefined : message.slice(start + APPROVED_TASK_SEPARATOR.length).trim();
}

export function approvedTask(prompt: string, text: string): string {
  return prompt.trim() + APPROVED_TASK_SEPARATOR + text.trim();
}

/** Use only the approved wording, never the start instructions or attached reference. */
export function taskTitle(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? "";
  const title = line
    .replace(/^#{1,6}\s+/, "")
    .replaceAll(/[*\x60]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(title);
  if (chars.length <= 72) return title || "Task";
  const prefix = chars.slice(0, 71).join("");
  const boundary = prefix.lastIndexOf(" ");
  return (boundary > 45 ? prefix.slice(0, boundary) : prefix).trimEnd() + "…";
}

export function directionInstruction(prompt: string): string {
  return [
    prompt.trim(),
    "Rewrite only the supplied direction. Return just the revised text, in the same language. Keep the scope, constraints and priorities. Do not add features, answer the draft, request context or ask questions. If uncertain, return the draft unchanged.",
  ].join("\n\n");
}

export function usableRewrite(text: string): boolean {
  return (
    !!text.trim() &&
    !/<\/?tool_call\b|<function=|<\|(?:im_start|tool_call)|^(?:I (?:don['’]t have|need more|cannot|can['’]t)|Could you |Can you (?:provide|clarify)|Please (?:provide|clarify))|[?？]\s*$/i.test(
      text.trim(),
    )
  );
}

export function wrapProjectDirectionDraft(draft: string): string {
  return `<project_direction_draft>\n${escapePromptText(draft)}\n</project_direction_draft>`;
}

export type SuggestionContext =
  | { readonly kind: "file" | "directory"; readonly path: string }
  | {
      readonly kind: "code";
      readonly path: string;
      readonly startLine: number;
      readonly text: string;
    }
  | { readonly kind: "message"; readonly passage: string };

export type TaskReference = SuggestionContext;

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
  return `Reference material. Use this block as context for the task.\n<reference>\n${escapePromptText(reference)}\n</reference>`;
}

function escapePromptText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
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
      }
    }),
  ].join("\n\n");
}
