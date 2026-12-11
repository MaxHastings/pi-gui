import type { SessionSnapshot, SessionTranscriptMessage } from "@pi-gui/session-driver";
import type { ProjectSuggestionSource } from "./code-suggestion";
import type { SuggestionPromptAction } from "./suggestion-prompts";

export type SuggestionAction =
  | { readonly action: "discover"; readonly source: ProjectSuggestionSource }
  | { readonly action: "another" | "start"; readonly messageId: string };

export const SUGGESTION_MESSAGE_TAGS = {
  "next-step": "pi-gui.suggestion.build",
  maintain: "pi-gui.suggestion.maintain",
  another: "pi-gui.suggestion.another",
  start: "pi-gui.suggestion.try",
} as const satisfies Record<SuggestionPromptAction, string>;

type SuggestionTranscriptItem =
  | SessionTranscriptMessage
  | { readonly kind: "tool" | "summary" | "activity" | "card" | "custom" | "pin" };

export function latestSuggestionTurn(
  transcript: readonly SuggestionTranscriptItem[],
  outcome?: SessionSnapshot["lastRunOutcome"],
) {
  let reply: SessionTranscriptMessage | undefined;
  for (let index = transcript.length - 1; index >= 0; index--) {
    const item = transcript[index];
    if (!item || item.kind !== "message") continue;
    if (item.role === "assistant" && item.text.trim()) reply ??= item;
    if (item.role !== "user") continue;
    const tag = item.messageTag;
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
      retry:
        (outcome !== undefined && outcome !== "completed") ||
        !reply ||
        reply.incomplete === true ||
        reply.text.trimStart().startsWith("<tool_call>"),
    };
  }
}
