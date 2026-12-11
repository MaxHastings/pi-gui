import type { SessionSnapshot, SessionTranscriptMessage } from "@pi-gui/session-driver";
import { CREATED_TASK_TAG, MAX_TASK_DRAFT_LENGTH } from "./code-suggestion";
import type {
  DiscoveryIntent,
  ProjectSuggestionSource,
  ProjectTaskSource,
} from "./code-suggestion";
import type { SuggestionPromptAction } from "./suggestion-prompts";

export type SuggestionAction =
  | {
      readonly action: "discover";
      readonly source: ProjectSuggestionSource & { readonly intent: DiscoveryIntent };
    }
  | { readonly action: "create-task"; readonly text: string; readonly source: ProjectTaskSource }
  | { readonly action: "another"; readonly messageId: string };

export const SUGGESTION_MESSAGE_TAGS = {
  "next-step": "pi-gui.suggestion.build",
  maintain: "pi-gui.suggestion.maintain",
  another: "pi-gui.suggestion.another",
  prepare: "pi-gui.suggestion.prepare",
  start: "pi-gui.suggestion.try",
} as const satisfies Record<Exclude<SuggestionPromptAction, "refine-direction">, string>;

type SuggestionTranscriptItem =
  | SessionTranscriptMessage
  | { readonly kind: "summary"; readonly freshContext?: true }
  | { readonly kind: "tool" | "activity" | "card" | "custom" | "pin" | "contextBoundary" };

/** A manual title alone is never enough evidence that this is a discovery thread. */
export function isUntitledDiscovery(
  title: "Build" | "Maintain",
  transcript: readonly SuggestionTranscriptItem[],
) {
  const expected = SUGGESTION_MESSAGE_TAGS[title === "Build" ? "next-step" : "maintain"];
  let started = false;
  for (const item of transcript) {
    if (item.kind !== "message" || item.role !== "user") continue;
    if (!started && item.messageTag !== expected) return false;
    if (item.messageTag === CREATED_TASK_TAG || item.messageTag === SUGGESTION_MESSAGE_TAGS.start)
      return false;
    started = true;
  }
  return started;
}

function separatesSuggestionContext(item: SuggestionTranscriptItem | undefined): boolean {
  return (
    item?.kind === "contextBoundary" || (item?.kind === "summary" && item.freshContext === true)
  );
}

export function latestSuggestionTurn(
  transcript: readonly SuggestionTranscriptItem[],
  outcome?: SessionSnapshot["lastRunOutcome"],
) {
  let reply: SessionTranscriptMessage | undefined;
  let preparedTask: SessionTranscriptMessage | undefined;
  let sawPreparation = false;
  let skipPreparationBoundary = false;
  for (let index = transcript.length - 1; index >= 0; index--) {
    const item = transcript[index];
    if (separatesSuggestionContext(item)) {
      if (!skipPreparationBoundary) return;
      skipPreparationBoundary = false;
    }
    if (!item || item.kind !== "message") continue;
    if (item.role === "assistant" && item.text.trim()) reply ??= item;
    if (item.role !== "user") continue;
    const tag = item.messageTag;
    if (tag === SUGGESTION_MESSAGE_TAGS.prepare) {
      if (!sawPreparation && outcome === "completed" && reply && isCompleteReply(reply)) {
        preparedTask = reply;
      }
      // A preparation always has its own boundary. Its source suggestion is immediately
      // before it, possibly with earlier attempts still visible in between.
      sawPreparation = true;
      skipPreparationBoundary = true;
      reply = undefined;
      continue;
    }
    if (
      tag !== SUGGESTION_MESSAGE_TAGS["next-step"] &&
      tag !== SUGGESTION_MESSAGE_TAGS.maintain &&
      tag !== SUGGESTION_MESSAGE_TAGS.another
    ) {
      return;
    }
    return {
      prompt: item,
      tag,
      reply,
      preparedTask,
      retry:
        (!sawPreparation && outcome !== undefined && outcome !== "completed") ||
        !isCompleteReply(reply),
    };
  }
}

/** Follow consecutive alternatives back to their scoped Build or Maintain request.
 * Never borrow context across a separate conversation or a fresh start. */
export function discoveryReference(transcript: readonly SuggestionTranscriptItem[]) {
  for (let i = transcript.length - 1; i >= 0; i--) {
    const item = transcript[i];
    if (separatesSuggestionContext(item)) return;
    if (item?.kind !== "message" || item.role !== "user") continue;
    if (item.messageTag === SUGGESTION_MESSAGE_TAGS.another) continue;
    if (
      item.messageTag !== SUGGESTION_MESSAGE_TAGS["next-step"] &&
      item.messageTag !== SUGGESTION_MESSAGE_TAGS.maintain
    )
      return;
    const request = item.text.endsWith("\n\n" + TOOL_CALL_GUIDANCE)
      ? item.text.slice(0, -TOOL_CALL_GUIDANCE.length - 2)
      : item.text;
    const text = "Original discovery request (context only)\n" + request;
    // Retain the selection at the end of unusually long custom prompts.
    if (text.length <= MAX_TASK_DRAFT_LENGTH) return text;
    const prefix = text.slice(0, 4000) + "\n… [excerpt omitted] …\n";
    return prefix + text.slice(prefix.length - MAX_TASK_DRAFT_LENGTH);
  }
}

export function printedToolCall(text: string): boolean {
  return /^\s*(?:<tool_call\b|<function=)/i.test(text);
}

const TOOL_CALL_GUIDANCE =
  "Call the tools listed for this turn by their exact names. If workspace_read is listed, call workspace_read with the relative file path. Return your recommendation in plain language. Do not print tool requests.";

export function retrySuggestionPrompt(turn: NonNullable<ReturnType<typeof latestSuggestionTurn>>) {
  const prompt = turn.prompt.text;
  return turn.reply && printedToolCall(turn.reply.text) && !prompt.endsWith(TOOL_CALL_GUIDANCE)
    ? prompt + "\n\n" + TOOL_CALL_GUIDANCE
    : prompt;
}

function isCompleteReply(reply: SessionTranscriptMessage | undefined): boolean {
  return Boolean(reply && !reply.incomplete && !printedToolCall(reply.text));
}
