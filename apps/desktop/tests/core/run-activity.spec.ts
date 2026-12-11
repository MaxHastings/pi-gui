import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  startThreadFromSurface,
  type DesktopHarness,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("reports waiting, streaming and tool execution from Pi without ticking", async ({}, info) => {
  const prompt = "Stream the first reply.";
  const toolPrompt = "try now";
  let releaseFirstChunk!: () => void;
  let releaseFinish!: () => void;
  const firstChunk = new Promise<void>((resolve) => (releaseFirstChunk = resolve));
  const finish = new Promise<void>((resolve) => (releaseFinish = resolve));
  const server = await startScriptedOpenAiServer(async ({ messages }) => {
    const last = messages.at(-1);
    if (last?.role === "tool") return { text: "Scratch tool finished." };
    if (last?.content === toolPrompt) {
      return {
        tool: "bash",
        args: {
          command: "until test -f release-tool; do sleep 0.1; done; echo scratch-ok",
          timeout: 45,
        },
      };
    }
    if (last?.content !== prompt) return { text: "Run activity test" };
    await firstChunk;
    return { text: "First reply chunk", finishAfter: finish };
  });

  let app: DesktopHarness | undefined;
  try {
    const profile = await makeUserDataDir();
    const agentDir = join(profile, "agent");
    const workspace = await makeWorkspace("run-activity");
    await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "scripted",
        defaultModel: "scripted",
        enabledModels: ["scripted/scripted"],
      }),
    );
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          scripted: {
            baseUrl: server.baseUrl,
            api: "openai-completions",
            apiKey: "unused",
            models: [{ id: "scripted" }],
          },
        },
      }),
    );

    app = await launchDesktop(profile, {
      agentDir,
      initialWorkspaces: [workspace],
      scrubProviderEnv: true,
      testMode: "background",
    });
    const page = await app.firstWindow();
    const status = page.getByTestId("timeline-working");
    const header = page.locator(".chat-header__status");
    await startThreadFromSurface(page, { prompt });
    await expect
      .poll(() => server.requests.some(({ messages }) => messages.at(-1)?.content === prompt))
      .toBe(true);
    await expect(status).toHaveText("Waiting for first response…");
    await expect(page.getByRole("button", { name: /^Working on / })).toHaveCount(0);
    await expect(header).toHaveText("Waiting for first response…");
    await page.screenshot({ path: info.outputPath("waiting.png") });

    // Keep the provider pending past the old one-second status tick.
    await page.waitForTimeout(1_100);
    await expect(status).toHaveText("Waiting for first response…");
    await expect(header).toHaveText("Waiting for first response…");
    expect(
      await status
        .locator(".timeline-working__label")
        .evaluate((element) => element.getAnimations().length),
    ).toBe(0);

    releaseFirstChunk();
    await expect(status).toHaveText("Streaming response…");
    await expect(page.locator(".timeline-item--assistant").last()).toContainText(
      "First reply chunk",
    );
    await page.screenshot({ path: info.outputPath("streaming.png") });
    releaseFinish();
    await expect(status).toHaveCount(0);

    const composer = page.getByTestId("composer");
    await composer.fill(toolPrompt);
    await composer.press("Enter");
    await expect(status).toHaveText("Running bash…");
    await expect(page.locator(".timeline-item--user").getByText(toolPrompt)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Working on / })).toHaveCount(0);
    await expect(header).toHaveText("Running bash…");
    await page.screenshot({ path: info.outputPath("tool.png") });

    await writeFile(join(workspace, "release-tool"), "");
    await expect(page.locator(".timeline-item--assistant").last()).toContainText(
      "Scratch tool finished.",
    );
    await expect(status).toHaveCount(0);
  } finally {
    releaseFirstChunk();
    releaseFinish();
    try {
      await server.close();
    } finally {
      await app?.close();
    }
  }
});
