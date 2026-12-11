import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { suggestionAgentTools } from "../../electron/platform/files/suggestion-agent-tools";

test("submissions accept outcomes without a classification and reject malformed plans", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pi-gui-suggestion-tools-"));
  const ideas = await suggestionAgentTools(workspace, "ideas");
  const submit = ideas.tools.find(({ name }) => name === "submit_suggestions");
  if (!submit) throw new Error("Missing suggestion submission tool");
  await submit.execute(
    "id",
    {
      suggestions: [{ title: "Protect it", description: "Keep it working." }],
    },
    undefined,
    undefined,
    {} as never,
  );
  expect(ideas.submission()).toContain("Protect it");

  const planning = await suggestionAgentTools(workspace, "plan");
  const plan = planning.tools.find(({ name }) => name === "submit_plan");
  if (!plan) throw new Error("Missing plan submission tool");
  await expect(
    plan.execute(
      "id",
      { state: "ready", step: { outcome: "Incomplete" } },
      undefined,
      undefined,
      {} as never,
    ),
  ).rejects.toThrow();
  expect(planning.submission()).toBeUndefined();
});
