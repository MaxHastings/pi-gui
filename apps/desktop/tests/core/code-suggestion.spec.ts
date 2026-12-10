import { readFile, writeFile } from "node:fs/promises";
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

test("offers scoped suggestions from nearby code and the project goal", async ({}, info) => {
  const small = {
    scope: "small",
    title: "Spot full table scans",
    description: "Compare query plans before and after indexing the filter columns.",
  };
  const medium = {
    scope: "medium",
    title: "Return recent accounts first",
    description: "Sort and paginate recent active accounts in the search query.",
  };
  const big = {
    scope: "big",
    title: "Search accounts by activity",
    description: "Start by adding an activity filter to the account search interface.",
  };
  const historyPrompt = "Help support teams find active accounts quickly.";
  const historyReply = "Keep search fast while preserving the existing filters.";
  const threadTitle = "Improve account search";
  let finishReply = () => {};
  const finishAfter = new Promise<void>((resolve) => {
    finishReply = resolve;
  });
  let pythonResponses = 0;
  const server = await startScriptedOpenAiServer(({ messages }) => {
    const content = messages.at(-1)?.content;
    if (content === historyPrompt) return { text: historyReply };
    if (typeof content !== "string" || !content.startsWith('{"anchor":')) return { text: "Test" };
    if (content.includes('"path":"main.py"')) {
      pythonResponses += 1;
      if (pythonResponses <= 2)
        return { text: pythonResponses === 1 ? "invalid response" : "null" };
      return { text: JSON.stringify([small]) };
    }
    return { text: JSON.stringify([big, small, medium]), finishAfter };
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
    const pythonCode = "enabled = True";
    await writeFile(
      join(workspace, "main.py"),
      `${pythonCode}\nmode = "demo"\nprivate_flag = True`,
    );
    const agentsPath = join(workspace, "AGENTS.md");
    const originalInstructions = [
      "# Project instructions",
      "",
      "Repository-only example:",
      "",
      "```markdown",
      "## Product direction",
      "",
      "Example heading in a fenced block.",
      "```",
      "",
    ].join("\n");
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
    await expect(card.getByText(small.title)).toBeVisible();
    await expect(card.getByText(small.description)).toBeVisible();
    const scopePicker = card.getByRole("group", { name: "Suggestion size" });
    await expect(scopePicker.getByRole("button")).toHaveText(["Small", "Medium", "Big"]);
    await scopePicker.getByRole("button", { name: "Big" }).click();
    await expect(card.getByText(big.title)).toBeVisible();
    await scopePicker.getByRole("button", { name: "Medium" }).click();
    await expect(card.getByText(medium.title)).toBeVisible();
    await expect(card.getByText(medium.description)).toBeVisible();
    const request = server.requests.at(conversationRequests);
    expect(request?.messages.at(-1)?.content).toContain(query);
    expect(request?.messages.map(({ role }) => role)).toEqual(["developer", "user"]);
    expect(request?.messages.at(-1)?.content).not.toContain("unrelated_table");
    expect(request?.messages.at(-1)?.content).not.toContain("projectGoal");
    expect(request?.thinkingEnabled).toBe(true);
    expect(request?.reasoningEffort).toBe("low");
    expect(request?.messages.at(-1)?.content).not.toContain("Keep this draft.");
    const instructions = request?.messages.find(({ role }) => role === "developer")?.content;
    expect(instructions).toContain("Return only a JSON array");
    expect(instructions).toContain("Lead each title with what someone can see, do, or verify");
    expect(instructions).toContain("Omit any scope the excerpt doesn't support");
    expect(request?.toolNames).toEqual([]);
    await page.screenshot({ path: info.outputPath("suggestion.png") });

    await card.getByRole("button", { name: "Add to draft" }).click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(
      `Keep this draft.\n\nExplore this suggestion at queries.sql:1.\n\n${medium.title}\n${medium.description}`,
    );
    await expect(page.locator(".timeline-item--user")).toHaveCount(1);
    await expect(page.locator(".timeline-item--assistant")).toHaveCount(1);
    expect(server.requests).toHaveLength(conversationRequests + 1);

    await tree.getByRole("button", { name: "main.py", exact: true }).click();
    const hoverPython = () => line.hover({ position: { x: 26, y: 6 } });
    await hoverPython();
    const agentsFile = tree.getByRole("button", { name: "AGENTS.md", exact: true });
    await expect(agentsFile).toHaveCount(0);
    await card.getByRole("button", { name: "Add project goal" }).click();
    const dialog = page.getByRole("dialog", { name: "Project goal" });
    const editor = dialog.getByRole("textbox", { name: "Project goal" });
    const initialGoal = "Help support teams work through account requests faster.";
    const projectGoal = "Help support teams find active accounts and resolve requests quickly.";
    const outsideEdit = "\n## Other rules\n\nKeep operations documented.\n";
    await editor.fill(initialGoal);
    await dialog.getByRole("button", { name: "Save goal" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => readFile(agentsPath, "utf8"))
      .toBe(`## Product direction\n\n${initialGoal}\n`);
    await expect(agentsFile).toBeVisible();

    await hoverPython();
    await card.getByRole("button", { name: "Using project goal" }).click();
    await expect(editor).toHaveValue(initialGoal);
    const externallyEdited = `${originalInstructions}\n## Product direction\n\n${initialGoal}\n${outsideEdit}`;
    await writeFile(agentsPath, externallyEdited);
    await editor.fill(projectGoal);
    await dialog.getByRole("button", { name: "Save goal" }).click();
    await expect(dialog.getByRole("alert")).toContainText("AGENTS.md changed");
    expect(await readFile(agentsPath, "utf8")).toBe(externallyEdited);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await hoverPython();
    await card.getByRole("button", { name: "Using project goal" }).click();
    await expect(editor).toHaveValue(initialGoal);
    await editor.fill(projectGoal);
    await dialog.getByRole("button", { name: "Save goal" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => readFile(agentsPath, "utf8"))
      .toBe(`${originalInstructions}\n## Product direction\n\n${projectGoal}\n${outsideEdit}`);

    await hoverPython();
    await getSuggestion.click();
    await expect(card.getByRole("status")).toHaveText("Couldn’t get a suggestion. Try again.");
    await getSuggestion.click();
    await expect(card.getByRole("status")).toHaveText("No suggestion for this code.");
    await expect(card.getByRole("button", { name: "Add to draft" })).toHaveCount(0);
    await getSuggestion.click();
    await expect(card.getByRole("button", { name: "Add to draft" })).toBeVisible();
    await expect(scopePicker).toHaveCount(0);
    const pythonRequest = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(pythonRequest).toContain(pythonCode);
    expect(pythonRequest).toContain(JSON.stringify({ projectGoal }).slice(1, -1));
    expect(pythonRequest).not.toContain("Repository-only example");
    expect(pythonRequest).not.toContain("Keep operations documented");

    const preview = page.getByTestId("file-workbench-preview");
    await preview.evaluate((source) => {
      const first = source.querySelector('[data-line="1"]');
      const second = source.querySelector('[data-line="2"]');
      if (!first || !second) throw new Error("Expected two source lines.");
      const firstText = document.createTreeWalker(first, NodeFilter.SHOW_TEXT).nextNode();
      const secondText = document.createTreeWalker(second, NodeFilter.SHOW_TEXT).nextNode();
      if (!firstText || !secondText) throw new Error("Expected selectable code.");
      const range = document.createRange();
      range.setStart(firstText, 0);
      range.setEnd(secondText, 4);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });

    const toolbar = page.getByTestId("file-editor").locator(".file-editor__actions");
    await toolbar.getByRole("button", { name: "Get suggestion" }).click();
    const closeSuggestion = card.getByRole("button", { name: "Close suggestion" });
    await expect(closeSuggestion).toBeFocused();
    await expect(card.getByRole("button", { name: "Add to draft" })).toBeVisible();
    const selectionRequest = server.requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(selectionRequest).toContain(JSON.stringify(`${pythonCode}\nmode`));
    await card.getByText("Context used", { exact: true }).click();
    const context = card.locator(".file-reference-card__context");
    await expect(context.locator("pre")).toHaveText(`${pythonCode}\nmode`);
    await expect(context).toContainText(projectGoal);
    await closeSuggestion.click();

    const thirdLine = preview.locator('[data-line="3"]');
    await thirdLine.click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+K" : "Control+Shift+K");
    await expect(closeSuggestion).toBeFocused();
    await expect(card.getByRole("button", { name: "Add to draft" })).toBeVisible();
    const shortcutRequest = server.requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(shortcutRequest).toContain('"anchor":{"path":"main.py","line":3');
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
  } finally {
    finishReply();
    try {
      await app?.close();
    } finally {
      await server.close();
    }
  }
});
