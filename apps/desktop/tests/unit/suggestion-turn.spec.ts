import type { SessionTranscriptMessage } from "@pi-gui/session-driver";
import { expect, test } from "@playwright/test";
import {
  discoveryReference,
  retrySuggestionPrompt,
  isUntitledDiscovery,
  latestSuggestionTurn,
  SUGGESTION_MESSAGE_TAGS,
} from "../../contracts/suggestion-turn";

function message(role: "user" | "assistant", text: string): SessionTranscriptMessage {
  return { kind: "message", id: role, role, text, createdAt: "2026-01-01T00:00:00Z" };
}

test("printed tool calls offer retry while tagged turns with arbitrary wording remain actionable", () => {
  const prompt = {
    ...message("user", "A custom Build prompt"),
    messageTag: SUGGESTION_MESSAGE_TAGS["next-step"],
  };
  const rawReply = message("assistant", "  <tool_call>\n<function=read>\n</tool_call>");
  expect(latestSuggestionTurn([prompt, rawReply])?.retry).toBe(true);

  const reply = message("assistant", "Add a keyboard shortcut to reopen the last file.");
  const previousRequest = {
    ...message("user", "A custom follow-up"),
    messageTag: SUGGESTION_MESSAGE_TAGS.another,
  };
  expect(latestSuggestionTurn([previousRequest, reply])?.retry).toBe(false);
  expect(latestSuggestionTurn([message("user", prompt.text), reply])).toBeUndefined();
});

test("a suggestion before the latest fresh context is no longer actionable", () => {
  const earlier = {
    ...message("user", "Prior task"),
    messageTag: SUGGESTION_MESSAGE_TAGS.maintain,
  };
  const divider = { kind: "summary", freshContext: true } as const;
  const reply = message("assistant", "Add a file history.");
  expect(latestSuggestionTurn([earlier, reply, divider])).toBeUndefined();
});

test("only name discovery threads on their first task", () => {
  const build = {
    ...message("user", "Custom prompt"),
    messageTag: SUGGESTION_MESSAGE_TAGS["next-step"],
  };
  expect(isUntitledDiscovery("Build", [build])).toBe(true);
  expect(isUntitledDiscovery("Maintain", [build])).toBe(false);
  expect(isUntitledDiscovery("Build", [message("user", "Earlier chat"), build])).toBe(false);
  expect(isUntitledDiscovery("Build", [build, { ...build, messageTag: "pi-gui.task.start" }])).toBe(
    false,
  );
});

test("task scope follows alternatives and strips tool recovery instructions", () => {
  const root = {
    ...message(
      "user",
      "Project direction: Keep data local.\n\nCode excerpt in app.ts:4:\n    const data = [];",
    ),
    messageTag: SUGGESTION_MESSAGE_TAGS.maintain,
  };
  const malformed = message("assistant", "<tool_call>");
  const retry = { ...root, text: retrySuggestionPrompt(latestSuggestionTurn([root, malformed])!) };
  const follow = {
    ...message("user", "Another idea"),
    messageTag: SUGGESTION_MESSAGE_TAGS.another,
  };
  const divider = { kind: "contextBoundary" } as const;
  expect(discoveryReference([divider, retry, follow, follow])).toBe(
    "Original discovery request (context only)\n" + root.text,
  );
  expect(discoveryReference([root, divider, follow])).toBeUndefined();
  expect(discoveryReference([root, message("user", "Unrelated"), follow])).toBeUndefined();
  const long = discoveryReference([{ ...root, text: "x".repeat(17000) + root.text }])!;
  expect(long.length).toBeLessThanOrEqual(16000);
  expect(long).toContain("excerpt omitted");
  expect(long.endsWith(root.text)).toBe(true);
});
