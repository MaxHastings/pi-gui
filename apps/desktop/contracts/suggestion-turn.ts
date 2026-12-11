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
  | { readonly kind: "summary"; readonly freshContext?: true }
  | { readonly kind: "tool" | "activity" | "card" | "custom" | "pin" | "contextBoundary" };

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
  for (let index = transcript.length - 1; index >= 0; index--) {
    const item = transcript[index];
    if (separatesSuggestionContext(item)) return;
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
      promptIndex: index,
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

export function suggestionDiscoveryRequest(
  transcript: readonly SuggestionTranscriptItem[],
  promptIndex: number,
): string | undefined {
  for (let index = promptIndex; index >= 0; index--) {
    const item = transcript[index];
    if (separatesSuggestionContext(item)) return;
    if (item?.kind !== "message" || item.role !== "user") continue;
    if (
      item.messageTag === SUGGESTION_MESSAGE_TAGS["next-step"] ||
      item.messageTag === SUGGESTION_MESSAGE_TAGS.maintain
    ) {
      return item.text;
    }
    if (item.messageTag !== SUGGESTION_MESSAGE_TAGS.another) return;
  }
}
