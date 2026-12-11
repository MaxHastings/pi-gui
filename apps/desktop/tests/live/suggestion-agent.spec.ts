import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { DEFAULT_SUGGESTION_PROMPTS } from "../../contracts/suggestion-prompts";
import {
  launchDesktop,
  makeGitWorkspace,
  makeUserDataDir,
  openNewThreadSurface,
  waitForTimelineLayout,
} from "../helpers/electron-app";

test("shows real Build and Maintain conversation turns and inline actions", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const source = process.env.PI_APP_REAL_AUTH_SOURCE_DIR;
  const provider = process.env.PI_GUI_PROVIDER;
  const model = process.env.PI_GUI_MODEL;
  if (process.env.PI_APP_REAL_AUTH !== "1" || !source || !provider || !model) {
    throw new Error("Real provider, model and auth source are required");
  }
  const workspace = await makeGitWorkspace("inline-suggestion-live");
  await writeFile(
    join(workspace, "AGENTS.md"),
    [
      "# Product direction",
      "",
      "Make a local note-taking app in app.ts.",
      "For each recommendation, read app.ts once and suggest one concrete change based on it.",
      "Use app.ts as the sole source for recommendations.",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(workspace, "app.ts"),
    [
      'export const notes: string[] = ["first", "second"];',
      "/** Return the note at the requested index, or undefined if it is out of range. */",
      "export function getNote(index: number): string | undefined {",
      "  return notes[0];",
      "}",
      "",
    ].join("\n"),
  );
  await writeFile(join(workspace, "README.md"), "The note store is implemented in app.ts.\n");
  const profile = await makeUserDataDir();
  const app = await launchDesktop(profile, {
    realAuthSourceDir: source,
    enabledModels: [`${provider}/${model}`],
    initialWorkspaces: [workspace],
    envOverrides: { PI_APP_TEST_MODE: undefined },
  });
  try {
    await app.focusWindow();
    const page = await app.firstWindow();
    const doctor = await app.electronApp.evaluate(({ app, BrowserWindow }) => ({
      appPath: app.getAppPath(),
      pid: process.pid,
      profile: app.getPath("userData"),
      visible: Boolean(BrowserWindow.getAllWindows()[0]?.isVisible()),
      focused: Boolean(BrowserWindow.getAllWindows()[0]?.isFocused()),
      testMode: process.env.PI_APP_TEST_MODE ?? null,
      testHooks: "__PI_APP_TEST_HOOKS" in globalThis,
    }));
    await writeFile(testInfo.outputPath("doctor.json"), JSON.stringify(doctor, null, 2));
    expect(resolve(doctor.appPath)).toBe(resolve("apps/desktop"));
    expect(doctor).toMatchObject({
      profile,
      visible: true,
      focused: true,
      testMode: null,
      testHooks: false,
    });
    await openNewThreadSurface(page);
    const direction = page.getByLabel("Project direction", { exact: true });
    const goal = "Make a local note-taking app. Read only app.ts and suggest one concrete change.";
    await direction.fill(goal);
    await expect(page.getByTestId("new-thread-composer")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("direction-first.png") });
    const metrics: Record<string, number> = {};
    const users = page.locator(".timeline-item--user");
    const replies = page.locator(".timeline-item--assistant");
    const choices = page.getByRole("group", { name: "Suggestion actions" });
    const stop = page.getByRole("button", { name: "Stop run" });
    const file = join(workspace, "app.ts");
    const before = await readFile(file, "utf8");
    const measure = async (name: string, button: Locator, prompt: RegExp) => {
      const startedAt = performance.now();
      await button.click();
      await expect(users.last()).toContainText(prompt);
      metrics[`${name}Prompt`] = Math.round(performance.now() - startedAt);
      await writeFile(testInfo.outputPath("latency-ms.json"), JSON.stringify(metrics, null, 2));
      const another = choices.getByRole("button", { name: "Give me another" });
      await expect(another).toBeVisible({ timeout: 30_000 });
      await expect(stop).toHaveCount(0);
      metrics[`${name}Reply`] = Math.round(performance.now() - startedAt);
      await writeFile(testInfo.outputPath("latency-ms.json"), JSON.stringify(metrics, null, 2));
    };

    await measure(
      "build",
      page.getByRole("button", { name: "Build", exact: true }),
      /one useful capability to add next/,
    );
    await expect(choices.getByRole("button", { name: "Try this", exact: true })).toBeVisible();
    await expect(
      page
        .locator(".timeline-tool")
        .filter({ hasText: /read|grep/i })
        .first(),
    ).toBeVisible();
    expect(await readFile(file, "utf8")).toBe(before);
    await page.screenshot({ path: testInfo.outputPath("live-build-turn.png") });

    const draft = page.getByTestId("composer");
    await draft.fill("Keep this draft.");
    await waitForTimelineLayout(page);
    await measure(
      "another",
      choices.getByRole("button", { name: "Give me another" }),
      /suggest another direction/,
    );
    await expect(draft).toHaveValue("Keep this draft.");
    expect(await readFile(file, "utf8")).toBe(before);

    await openNewThreadSurface(page);
    await expect(direction).toHaveValue(goal);
    await measure(
      "maintain",
      page.getByRole("button", { name: "Maintain", exact: true }),
      /areas of friction/,
    );
    await expect(choices.getByRole("button", { name: "Try this", exact: true })).toBeVisible();
    await expect(
      page
        .locator(".timeline-tool")
        .filter({ hasText: /read|grep/i })
        .first(),
    ).toBeVisible();
    await expect(replies.last()).toContainText(/notes|index|getNote/i);
    await expect(replies.last()).toContainText(/getNote|app\.ts/);
    expect(await readFile(file, "utf8")).toBe(before);
    await page.screenshot({ path: testInfo.outputPath("live-maintain-turn.png") });

    await waitForTimelineLayout(page);
    await choices.getByRole("button", { name: "Try this", exact: true }).click();
    await expect(users.last()).toContainText(DEFAULT_SUGGESTION_PROMPTS.prepare);
    const startTask = choices.getByRole("button", { name: "Start task", exact: true });
    await expect(startTask).toBeEnabled({ timeout: 75_000 });
    await expect(replies.last()).not.toBeEmpty();
    expect(await readFile(file, "utf8")).toBe(before);
    await expect(choices.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath("live-task-confirmation.png") });
    await waitForTimelineLayout(page);
    const startingAt = performance.now();
    await startTask.click();
    await expect(users.last()).toContainText("Start by checking that it still makes sense.");
    metrics.startPrompt = Math.round(performance.now() - startingAt);
    await writeFile(testInfo.outputPath("latency-ms.json"), JSON.stringify(metrics, null, 2));
    await expect(page.getByTestId("turn-changes").last()).toBeVisible({ timeout: 75_000 });
    await expect(stop).toHaveCount(0, { timeout: 75_000 });
    metrics.startCompleted = Math.round(performance.now() - startingAt);
    await writeFile(testInfo.outputPath("latency-ms.json"), JSON.stringify(metrics, null, 2));
    await page.screenshot({ path: testInfo.outputPath("live-approved-work.png") });
  } finally {
    await app.close();
  }
});
