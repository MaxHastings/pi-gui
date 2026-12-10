import { appendFile, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { SuggestionHistory } from "../../electron/platform/files/suggestion-history";

test("retains draft and queue provenance across restarts and interrupted writes", async () => {
  const profile = await mkdtemp(join(tmpdir(), "pi-gui-suggestion-history-"));
  const target = { workspaceId: "project", sessionId: "first" };
  const other = { workspaceId: "project", sessionId: "second" };
  const history = new SuggestionHistory(profile);
  await Promise.all([
    history.record(target, ["run"], { type: "drafted", text: "Suggested text" }),
    history.record(other, ["other"], { type: "drafted", text: "Another thread" }),
  ]);
  await history.record(target, ["run"], { type: "queued", messageId: "message", text: "Queued" });
  await history.record(target, ["run"], { type: "queue-failed", messageId: "message" });
  expect(await history.pendingDrafts(target)).toEqual(["run"]);
  expect(await history.queuedRuns(target, "message")).toEqual([]);

  await history.record(target, ["run"], { type: "queued", messageId: "retry", text: "Queued" });
  await history.record(target, ["run"], { type: "queued", messageId: "retry", text: "Edited" });
  const restarted = new SuggestionHistory(profile);
  expect(await restarted.pendingDrafts(target)).toEqual([]);
  expect(await restarted.pendingDrafts(other)).toEqual(["other"]);
  expect(await restarted.queuedRuns(target, "retry")).toEqual(["run"]);
  const discarded = restarted.clearDrafts(other);
  expect(await restarted.pendingDrafts(other)).toEqual([]);
  await discarded;

  const directory = join(profile, "suggestion-history");
  for (const file of await readdir(directory)) {
    await appendFile(join(directory, file), '{"interrupted":');
  }
  await restarted.record(target, ["run"], { type: "sent", route: "queue", text: "Edited" });
  const entries = await restarted.read(target);
  expect(entries.map(({ type }) => type)).toEqual([
    "drafted",
    "queued",
    "queue-failed",
    "queued",
    "queued",
    "sent",
  ]);
  expect(entries.at(-1)).toMatchObject({ type: "sent", text: "Edited" });
});
