import type { SessionTranscriptMessage } from "@pi-gui/session-driver";
import { expect, test } from "@playwright/test";
import {
  anotherSuggestionPrompt,
  latestSuggestionTurn,
  suggestionPrompt,
} from "../../contracts/suggestion-turn";

function message(role: "user" | "assistant", text: string): SessionTranscriptMessage {
  return { kind: "message", id: role, role, text, createdAt: "2026-01-01T00:00:00Z" };
}

test("printed tool calls offer retry while plain replies from existing suggestion turns remain actionable", () => {
  const prompt = message("user", suggestionPrompt("next-step", []));
  const rawReply = message("assistant", "  <tool_call>\n<function=read>\n</tool_call>");
  expect(latestSuggestionTurn([prompt, rawReply])?.retry).toBe(true);

  const reply = message("assistant", "Add a keyboard shortcut to reopen the last file.");
  const previousRequest = message("user", anotherSuggestionPrompt.split("\n", 1)[0]!);
  expect(latestSuggestionTurn([previousRequest, reply])?.retry).toBe(false);
});
