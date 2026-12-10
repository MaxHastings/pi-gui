import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  selectSidePanel,
  type DesktopHarness,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("drafts a suggestion from nearby code with low thinking", async ({}, info) => {
  const title = "Spot full table scans";
  const description = "Compare query plans before and after indexing the filter columns.";
  const historyPrompt = "Help support teams find active accounts quickly.";
  const historyReply = "Keep search fast while preserving the existing filters.";
  const threadTitle = "Improve account search";
  let finishReply = () => {};
  const finishAfter = new Promise<void>((resolve) => {
    finishReply = resolve;
  });
  let tsResponses = 0;
  const server = await startScriptedOpenAiServer(({ messages }) => {
    const content = messages.at(-1)?.content;
    if (content === historyPrompt) return { text: historyReply };
    if (typeof content !== "string" || !content.startsWith('{"anchor":')) return { text: "Test" };
    if (content.includes('"path":"main.ts"')) {
      tsResponses += 1;
      return { text: tsResponses === 1 ? "invalid response" : "null" };
    }
    return { text: JSON.stringify({ title, description }), finishAfter };
  });

  let app: DesktopHarness | undefined;
  try {
    const profile = await makeUserDataDir();
    const agentDir = join(profile, "agent");
    const workspace = await makeWorkspace("code-suggestion");
    const query = "SELECT id FROM users WHERE active AND created_at > $1;";
    await writeFile(
      join(workspace, "queries.sql"),
      `${query}\nSELECT id FROM audit_log;\n\n\n\nSELECT token FROM unrelated_table;`,
    );
    await writeFile(join(workspace, "main.ts"), "export const enabled = true;");
    await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "scripted",
        defaultModel: "scripted",
        defaultThinkingLevel: "high",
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
            models: [
              {
                id: "scripted",
                reasoning: true,
                compat: { thinkingFormat: "qwen", supportsReasoningEffort: true },
              },
            ],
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
    await createNamedThread(page, threadTitle);
    const composer = page.getByTestId("composer");
    await composer.fill(historyPrompt);
    await composer.press("Enter");
    await expect(page.locator(".timeline-item--assistant").getByText(historyReply)).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toHaveCount(0);
    const conversationRequests = server.requests.length;
    expect(server.requests.at(-1)?.reasoningEffort).toBe("high");
    await composer.fill("Keep this draft.");
    await selectSidePanel(page, "Files");
    const tree = page.getByTestId("file-workbench-tree");
    const line = page.getByTestId("file-workbench-preview").locator('[data-line="1"]');
    const card = page.getByRole("complementary", { name: "Code actions" });
    const getSuggestion = card.getByRole("button", { name: "Get suggestion" });

    await tree.getByRole("button", { name: "queries.sql", exact: true }).click();
    await line.hover({ position: { x: 26, y: 6 } });
    await expect(getSuggestion).toBeVisible();
    await expect(card.locator(".file-reference-card__source")).toHaveText(query);
    expect(server.requests).toHaveLength(conversationRequests);
    const rowBounds = await line.boundingBox();
    const buttonBounds = await getSuggestion.boundingBox();
    if (!rowBounds || !buttonBounds) throw new Error("Missing source row or suggestion button");

    // Moving through the next source row used to replace the open hover card.
    const buttonX = buttonBounds.x + buttonBounds.width / 2;
    const buttonY = buttonBounds.y + buttonBounds.height / 2;
    const startX = rowBounds.x + 26;
    const startY = rowBounds.y + 6;
    const crossingY = rowBounds.y + rowBounds.height + 2;
    const progress = (crossingY - startY) / (buttonY - startY);
    await page.mouse.move(startX + (buttonX - startX) * progress, crossingY, { steps: 8 });
    await expect(line).toHaveAttribute("data-reference-hover", "");
    await page.mouse.move(buttonX, buttonY, { steps: 8 });
    await page.mouse.down();
    await page.mouse.up();
    await expect(card.getByRole("button", { name: "Getting suggestion…" })).toBeDisabled();
    finishReply();
    await expect(card.getByText(title)).toBeVisible();
    await expect(card.getByText(description)).toBeVisible();
    const request = server.requests.at(conversationRequests);
    expect(request?.messages.at(-1)?.content).toContain(query);
    expect(request?.messages.map(({ role }) => role)).toEqual(["developer", "user"]);
    expect(request?.messages.at(-1)?.content).not.toContain("unrelated_table");
    expect(request?.thinkingEnabled).toBe(true);
    expect(request?.reasoningEffort).toBe("low");
    expect(request?.messages.at(-1)?.content).not.toContain("Keep this draft.");
    const instructions = request?.messages.find(({ role }) => role === "developer")?.content;
    expect(instructions).toContain("Return only JSON with title");
    expect(instructions).toContain("Lead the title with the outcome");
    expect(instructions).toContain("propose a smaller complete experiment or return null");
    expect(request?.toolNames).toEqual([]);
    await page.screenshot({ path: info.outputPath("suggestion.png") });

    await card.getByRole("button", { name: "Add to draft" }).click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(
      `Keep this draft.\n\nExplore this suggestion at queries.sql:1.\n\n${title}\n${description}`,
    );
    await expect(page.locator(".timeline-item--user")).toHaveCount(1);
    await expect(page.locator(".timeline-item--assistant")).toHaveCount(1);
    expect(server.requests).toHaveLength(conversationRequests + 1);

    await tree.getByRole("button", { name: "main.ts", exact: true }).click();
    await line.hover({ position: { x: 26, y: 6 } });
    await getSuggestion.click();
    await expect(card.getByRole("status")).toHaveText("Couldn’t get a suggestion. Try again.");
    await getSuggestion.click();
    await expect(card.getByRole("status")).toHaveText("No suggestion for this code.");
    await expect(card.getByRole("button", { name: "Add to draft" })).toHaveCount(0);
    expect(server.requests.at(-1)?.messages.at(-1)?.content).toContain("export const enabled");
  } finally {
    finishReply();
    try {
      await app?.close();
    } finally {
      await server.close();
    }
  }
});
