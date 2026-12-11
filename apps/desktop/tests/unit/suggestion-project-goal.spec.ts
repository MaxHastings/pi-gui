import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  readSuggestionProjectGoal,
  saveSuggestionProjectGoal,
} from "../../electron/platform/files/suggestion-project-goal";

test("directions live in the profile and reject stale writes", async () => {
  const project = await mkdtemp(join(tmpdir(), "pi-direction-project-"));
  const profile = await mkdtemp(join(tmpdir(), "pi-direction-profile-"));
  const agents = join(project, "AGENTS.md");
  const original = "## Product direction\n\nOld direction.\n";
  await writeFile(agents, original);
  const initial = await readSuggestionProjectGoal(profile, project);
  expect(initial.text).toBe("");
  const saved = await saveSuggestionProjectGoal(
    profile,
    project,
    "New direction",
    initial.revision,
  );
  expect((await readSuggestionProjectGoal(profile, project)).text).toBe("New direction");
  await expect(
    saveSuggestionProjectGoal(profile, project, "Stale", initial.revision),
  ).rejects.toThrow("Project direction changed");
  expect((await readSuggestionProjectGoal(profile, project)).revision).toBe(saved.revision);
  expect(await readFile(agents, "utf8")).toBe(original);
});
