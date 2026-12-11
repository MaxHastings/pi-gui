import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import {
  launchDesktop,
  makeGitWorkspace,
  makeUserDataDir,
  getSelectedTranscript,
  openNewThreadSurface,
  selectSession,
  waitForTimelineLayout,
} from "../helpers/electron-app";

test("times direction-first Build and Maintain choices with a real provider", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const source = process.env.PI_APP_REAL_AUTH_SOURCE_DIR;
  const provider = process.env.PI_GUI_PROVIDER;
  const model = process.env.PI_GUI_MODEL;
  if (process.env.PI_APP_REAL_AUTH !== "1" || !source || !provider || !model) {
    throw new Error("Real provider, model and auth source are required");
  }
  const workspace = await makeGitWorkspace("proposal-live");
  await writeFile(
    join(workspace, "AGENTS.md"),
    "# Product direction\n\nMake a local note-taking app.\n",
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
  await writeFile(
    join(workspace, "README.md"),
    "Known bug: getNote(1) returns the first note instead of the second note.\n",
  );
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
    const goal =
      "Make a local note-taking app where users can add a note and retrieve it by index.";
    await direction.fill(goal);
    await expect(page.getByTestId("new-thread-composer")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("direction-first.png") });
    const draft = page.getByTestId("composer");
    const stop = page.getByRole("button", { name: "Stop run" });

    const metrics: Record<string, number> = {};
    const finish = async (name: string, startedAt: number) => {
      metrics[name] = Math.round(performance.now() - startedAt);
      await writeFile(testInfo.outputPath("latency-ms.json"), JSON.stringify(metrics, null, 2));
    };
    const measure = async (name: string, click: Locator, card: Locator) => {
      const startedAt = performance.now();
      await click.click();
      await expect(card).toBeVisible();
      await finish(`${name}Activity`, startedAt);
      await expect(card).toHaveAttribute("data-status", /ready|question|failed|blocked|none/, {
        timeout: 35_000,
      });
      await finish(`${name}ChoicesOrResult`, startedAt);
      if ((await card.getAttribute("data-status")) === "question") {
        await waitForTimelineLayout(page);
        const answeredAt = performance.now();
        await card
          .getByRole("button")
          .filter({ hasNotText: /Discuss|Suggest another/ })
          .first()
          .click();
        await expect(card).toHaveAttribute("data-status", "ready", { timeout: 35_000 });
        await finish(`${name}AfterAnswer`, answeredAt);
      }
    };

    const cards = page.getByRole("article", { name: "Build proposal" });
    const build = cards.first();
    await measure("build", page.getByRole("button", { name: "Build", exact: true }), build);
    await expect(build).toHaveAttribute("data-status", "ready");
    expect(
      (await getSelectedTranscript(page))?.transcript.filter(({ kind }) => kind === "message"),
    ).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("live-proposal.png") });

    await draft.fill("Keep this draft.");
    await waitForTimelineLayout(page);
    const discussedAt = performance.now();
    await build.getByRole("button", { name: "Discuss" }).click();
    await expect(draft).toHaveValue(/^Keep this draft\.\n\nLet’s discuss this proposal/);
    await finish("discuss", discussedAt);
    await draft.fill("");

    await waitForTimelineLayout(page);
    await measure(
      "suggestAnother",
      build.getByRole("button", { name: "Suggest another" }),
      cards.nth(1),
    );
    await expect(cards.nth(1)).toHaveAttribute("data-status", /ready|none/);

    await openNewThreadSurface(page);
    await expect(direction).toHaveValue(goal);
    await expect(page.getByTestId("new-thread-composer")).toHaveCount(0);
    const maintain = page.getByRole("article", { name: "Maintain proposal" });
    await measure(
      "maintain",
      page.getByRole("button", { name: "Maintain", exact: true }),
      maintain,
    );
    const maintainResult = await maintain.getAttribute("data-status");
    await expect(maintain).toHaveAttribute("data-status", /ready|none/);
    if (maintainResult === "ready") {
      await expect(maintain.getByText(/^(Confirmed finding|Hypothesis)$/)).toBeVisible();
    }
    expect(
      (await getSelectedTranscript(page))?.transcript.filter(({ kind }) => kind === "message"),
    ).toEqual([]);
    await writeFile(
      testInfo.outputPath("discovery-results.json"),
      JSON.stringify({ build: "ready", maintain: maintainResult }),
    );
    await page.screenshot({ path: testInfo.outputPath("live-maintain.png") });

    await selectSession(page, "Build proposal");
    const pane = page.getByTestId("timeline-pane");
    await pane.press("Home");
    await expect(build.getByRole("button", { name: "Start", exact: true })).toBeVisible();
    await waitForTimelineLayout(page);
    const startedAt = performance.now();
    await build.getByRole("button", { name: "Start", exact: true }).click();
    await expect(stop).toBeVisible();
    await finish("startRun", startedAt);
    await expect(stop).toHaveCount(0, { timeout: 100_000 });
    await finish("runCompleted", startedAt);
    await pane.press("Home");
    await expect(build).toHaveAttribute("data-status", "completed");
    await expect(build.getByRole("button", { name: "Jump to run" })).toBeVisible();
  } finally {
    await app.close();
  }
});
