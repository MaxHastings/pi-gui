import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeGitWorkspace,
  makeUserDataDir,
} from "../helpers/electron-app";

test("real provider explores the checkout and plans a suggestion", async () => {
  test.setTimeout(180_000);
  const source = process.env.PI_APP_REAL_AUTH_SOURCE_DIR;
  const provider = process.env.PI_GUI_PROVIDER;
  const model = process.env.PI_GUI_MODEL;
  if (process.env.PI_APP_REAL_AUTH !== "1" || !source || !provider || !model) {
    throw new Error("Real provider, model and auth source are required");
  }
  const workspace = await makeGitWorkspace("suggestion-live");
  await writeFile(
    join(workspace, "AGENTS.md"),
    "## Product direction\n\nMake a small note-taking app.\n",
  );
  await writeFile(join(workspace, "app.ts"), "export const notes: string[] = [];\n");
  const profile = await makeUserDataDir();
  const app = await launchDesktop(profile, {
    realAuthSourceDir: source,
    enabledModels: [`${provider}/${model}`],
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Suggestion live proof");
    await page.getByRole("button", { name: "Build", exact: true }).click();
    const pane = page.getByRole("region", { name: "Suggestions" });
    const cards = pane.getByLabel("Suggested ideas").locator(".suggestions-pane__choice");
    await expect(cards.first()).toBeVisible({ timeout: 100_000 });
    await cards.first().click();
    await expect(pane.getByRole("region", { name: "Plan this suggestion" })).toBeVisible();
    const workflow = pane.getByRole("region", { name: "Plan this suggestion" });
    const ready = pane.getByRole("button", {
      name: /Build this step|Investigate this issue|Do this cleanup/,
    });
    for (let index = 0; index < 2; index += 1) {
      const options = workflow.locator(".suggestions-pane__choice");
      await expect
        .poll(async () => (await options.count()) > 0 || (await ready.isVisible()), {
          timeout: 100_000,
        })
        .toBeTruthy();
      if (await ready.isVisible()) break;
      await options.first().click();
      await expect
        .poll(async () => (await options.count()) === 0, { timeout: 100_000 })
        .toBeTruthy();
    }
    await expect(ready).toBeVisible({ timeout: 100_000 });
  } finally {
    await app.close();
  }
});
