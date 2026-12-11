import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeGitWorkspace,
  seedAgentDir,
  selectSidePanel,
  type DesktopHarness,
  waitForTimelineLayout,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

function passageChoice(page: Page, label = "Build") {
  return page
    .locator("[data-message-workflow-menu]")
    .getByRole("button", { name: label, exact: true });
}

test("uses the main pane to suggest and plan while keeping the source visible", async ({}, info) => {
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
  const cameraPassage = "**Camera tuning**: Reframe the stone slab so its edges are visible.";
  const cameraHeading = "Preview checks";
  const headingParagraph = "Look for the horizon before changing the camera distance.";
  const replyWithOptions = [
    historyReply,
    `## ${cameraHeading}`,
    headingParagraph,
    `1. ${cameraPassage}\n2. **Lighting**: See queries.sql:2 before changing the shader.`,
  ].join("\n\n");
  const cameraIdea = {
    scope: "small",
    title: "Frame the slab clearly",
    description: "Move the camera back so all four edges are visible.",
  };
  const projectIdeas = [
    {
      ...small,
      title: "Find one recent account",
      description: "Try one real lookup and show the most recent account.",
    },
    {
      ...medium,
      title: "Resolve a request from search",
      description: "Open an account and resolve a support request without re-entering its ID.",
    },
  ];
  const similarProjectIdeas = [
    {
      ...small,
      title: "See the last active date",
      description: "Show when each matching account was last active.",
    },
    {
      ...small,
      title: "Show only this week’s accounts",
      description: "Add a shortcut to see accounts active this week.",
    },
    {
      ...small,
      title: "Sort accounts by last activity",
      description: "Put the most recently active accounts first.",
    },
  ];
  const alternativeProject = {
    ...small,
    title: "Keep an account visible on refresh",
    description: "Return to the same account after the app reloads.",
  };
  const alternativeMessage = {
    ...small,
    title: "Make the slab easier to inspect",
    description: "Expose a view that shows the slab from above.",
  };
  const symptomIdeas = [
    {
      ...small,
      title: "Check a missing account",
      description: "See whether an account appears when the activity filter is cleared.",
    },
    {
      ...small,
      title: "Check slow search results",
      description: "Time one search and see where it waits.",
    },
  ];
  const projectQuestion = "Which search result should support be able to open?";
  const projectAnswer = "Open the most recent account.";
  const projectStep = {
    outcome: "Support can open an account from search",
    work: "Open the selected account in the existing account view.",
    verify: "Search for one account and open its details.",
  };
  const cleanupStep = {
    outcome: "Search filters keep their existing behavior",
    work: "Consolidate the duplicated filter predicate.",
    verify: "Run the combined filter regression test.",
    assumption: "The existing search module owns the shared predicate.",
  };
  const expandedCleanupStep = {
    outcome: "Search and saved searches share the same filter policy",
    work: [
      "Move the shared filter policy into one search module. Keep the distinction between omitted filters and empty values, and let the module apply those rules before handing off to the existing query builder.",
      "Update account search to call the shared policy with its existing defaults. Keep pagination and ordering at the account entry point so that delegating the filtering rules does not change how users browse results.",
      "Update operator search to use the same policy. Keep operator-only visibility checks at the current authorization boundary and pass only the filter values that this path already uses.",
      "Update saved searches to delegate with their stored values. Preserve the saved format and existing handling of older records, so previously saved searches retain their current results after the refactor.",
      "Remove the three duplicated predicates after all callers delegate. Keep a focused test alongside the shared policy and retain the existing entry-point checks to cover the integration.",
    ].join("\n\n"),
    verify:
      "Run the existing account, operator, and saved-search regression suites. Check one case with omitted filters and one with empty values through every entry point. Reopen a saved search created before the refactor and confirm its results, ordering, and pagination are identical.",
  };
  let expansionAttempts = 0;
  const cleanupIdea = {
    title: "Protect how search filters stack",
    description: [
      "Share one predicate to keep the two search entry points in sync.",
      "Account search and operator search independently validate the same form values, so a change to an empty filter can accidentally change the results in one view. A shared policy lets both callers use the same rule while keeping authorization and pagination where they are today.",
    ].join("\n\n"),
    ...cleanupStep,
  };
  const structureIdea = {
    title: "Give account filters one module",
    description: "Move the shared predicate out of the two search entry points.",
    maintenance: "prevent",
    ...cleanupStep,
  };
  const savingIdea = {
    title: "Keep the last search after restart",
    description: "Save only the selected filter and restore it when search opens.",
  };
  const narrowProjectStep = {
    outcome: "See one account open from search",
    work: "Put account-opening logic in account_open.py and wire the first result to it.",
    verify: "Open the first result and check its account ID.",
  };
  const cameraQuestion = "What would you like to see in the preview?";
  const cameraAnswer = "Show all four edges of the slab.";
  const cameraStep = {
    outcome: "See the entire slab",
    work: "Adjust the camera distance while preserving its viewing angle.",
    verify: "Verify all four edges fit inside the window.",
  };
  let finishReply = () => {};
  const finishAfter = new Promise<void>((resolve) => {
    finishReply = resolve;
  });
  const firstQuestion = "What should the first step deliver?";
  const firstAnswer = "Let support filter accounts by last activity.";
  const otherAnswer = "Show each account’s last activity in search.";
  const secondQuestion = "Which time range should support start with?";
  const secondAnswer =
    "Show accounts active in the last seven days. This preset will be the starting point for support teams and will use the same account activity events that already power search, so older accounts appear only after someone changes the time range.";
  const step = {
    outcome: "Find accounts active this week",
    work: "Add a seven-day activity filter to account search.",
    verify: "Check that an older account is excluded and a recent one appears.",
    assumption: "Use the account query’s existing timezone.",
  };
  const buildReply = "I received the agreed next step in this thread.";
  const uncommittedFile = "fresh-task-note.txt";
  const uncommittedText = "Visible only in the existing checkout.";
  let finishBuild = () => {};
  const finishBuildAfter = new Promise<void>((resolve) => {
    finishBuild = resolve;
  });
  const prerequisite = "The chunk mesher is needed before the renderer can show chunk surfaces.";
  const chunkIdea = {
    scope: "big",
    title: "Show neighboring chunks",
    description: "Use the existing lookup API and display two adjacent chunks.",
  };
  let planFailures = 0;
  let pythonResponses = 0;
  let finishFreshIdeas = () => {};
  const finishFreshIdeasAfter = new Promise<void>((resolve) => {
    finishFreshIdeas = resolve;
  });
  let holdFirstFreshIdeas = true;
  let invalidFreshIdeas = 0;
  let finishSuggestionDraft = () => {};
  const finishSuggestionDraftAfter = new Promise<void>((resolve) => {
    finishSuggestionDraft = resolve;
  });
  let finishCleanup = () => {};
  const finishCleanupAfter = new Promise<void>((resolve) => {
    finishCleanup = resolve;
  });
  const server = await startScriptedOpenAiServer(({ messages }) => {
    const content = messages.at(-1)?.content;
    if (content === historyPrompt) return { text: replyWithOptions };
    if (typeof content === "string" && content.startsWith("Implement the agreed cleanup only.")) {
      return {
        text: "Verified the combined filters still behave as before.",
        finishAfter: finishCleanupAfter,
      };
    }
    if (typeof content === "string" && content.includes(uncommittedText)) {
      return { text: buildReply, finishAfter: finishBuildAfter };
    }
    if (typeof content === "string" && content.startsWith("Implement the agreed next step only.")) {
      if (content.includes(step.outcome)) return { tool: "read", args: { path: uncommittedFile } };
      return { text: buildReply, finishAfter: finishBuildAfter };
    }
    if (
      typeof content === "string" &&
      content.startsWith("Explore this next step for the current project.")
    ) {
      return { text: "Checking the selected step.", finishAfter: finishSuggestionDraftAfter };
    }
    if (
      typeof content === "string" &&
      content.startsWith('{"kind":"project"') &&
      !content.includes('"selectedCode"') &&
      !content.includes('"referencePassage"')
    ) {
      if (content.includes('"focus":"Structure"')) {
        return { text: JSON.stringify([structureIdea]) };
      }
      if (content.includes('"focus":"saving"')) {
        return { text: JSON.stringify([savingIdea]) };
      }
      if (content.includes('"intent":"maintain"')) {
        return {
          text: JSON.stringify([
            { ...symptomIdeas[0], maintenance: "repair" },
            { ...cleanupIdea, maintenance: "prevent" },
          ]),
        };
      }
      const fresh = content.includes("previousSuggestions") && !content.includes('"similarTo"');
      const hold = holdFirstFreshIdeas && fresh;
      if (hold) holdFirstFreshIdeas = false;
      else if (fresh && invalidFreshIdeas < 2) {
        invalidFreshIdeas += 1;
        return { text: "The suggestion list is not JSON." };
      }
      return {
        finishAfter: hold ? finishFreshIdeasAfter : undefined,
        text: JSON.stringify(
          content.includes('"investigate"')
            ? symptomIdeas
            : content.includes('"similarTo"')
              ? [projectIdeas[0], ...similarProjectIdeas, alternativeProject]
              : content.includes("previousSuggestions")
                ? [projectIdeas[0], alternativeProject]
                : [
                    { ...projectIdeas[0], plan: { state: "ready", step: projectStep } },
                    {
                      ...projectIdeas[1],
                      plan: {
                        state: "question",
                        question: projectQuestion,
                        options: [projectAnswer, "Open the account with an unresolved request."],
                      },
                    },
                  ],
        ),
      };
    }
    if (
      typeof content === "string" &&
      (content.startsWith('{"kind":"message"') ||
        (content.startsWith('{"kind":"project"') && content.includes('"referencePassage"')))
    ) {
      return {
        text: JSON.stringify(
          content.includes("previousSuggestions") ? [cameraIdea, alternativeMessage] : [cameraIdea],
        ),
      };
    }
    if (typeof content === "string" && content.startsWith('{"context":')) {
      if (content.includes('"largerThan"')) {
        expansionAttempts += 1;
        return {
          text:
            expansionAttempts === 1
              ? JSON.stringify({
                  state: "blocked",
                  prerequisite: "Find the saved search caller first.",
                })
              : [
                  "Here is the broader plan.",
                  "\x60\x60\x60json",
                  JSON.stringify([
                    {
                      step: {
                        ...expandedCleanupStep,
                        work: expandedCleanupStep.work.split("\n\n"),
                      },
                    },
                  ]),
                  "\x60\x60\x60",
                ].join("\n"),
        };
      }
      if (
        content.includes('"kind":"project"') &&
        !content.includes('"selectedCode"') &&
        !content.includes('"referencePassage"')
      ) {
        return {
          text: JSON.stringify(
            content.includes('"smallerThan"')
              ? { state: "ready", step: narrowProjectStep }
              : content.includes('"investigate"') || content.includes(projectAnswer)
                ? { state: "ready", step: projectStep }
                : {
                    state: "question",
                    question: projectQuestion,
                    options: [projectAnswer, "Open the account with an unresolved request."],
                  },
          ),
        };
      }
      if (content.includes("Camera tuning")) {
        return {
          text: JSON.stringify(
            content.includes(cameraAnswer)
              ? { state: "ready", step: cameraStep }
              : {
                  state: "question",
                  question: cameraQuestion,
                  options: [cameraAnswer, "See the front edge up close."],
                },
          ),
        };
      }
      if (
        content.includes('"selectedCode":{"anchor":{"path":"chunk.rs"') ||
        content.includes(otherAnswer)
      ) {
        return { text: JSON.stringify({ state: "blocked", prerequisite }) };
      }
      if (content.includes(secondAnswer) || content.includes(small.title)) {
        return { text: JSON.stringify({ state: "ready", step }) };
      }
      if (content.includes(firstAnswer)) {
        planFailures += 1;
        if (planFailures <= 2 || planFailures === 4) return { text: "malformed response" };
        return {
          text: JSON.stringify({
            state: "question",
            question: secondQuestion,
            options: [secondAnswer, secondAnswer, "Show accounts active in the last thirty days."],
          }),
        };
      }
      return {
        text: JSON.stringify({
          state: "question",
          question: firstQuestion,
          options: [firstAnswer, otherAnswer, "Show a weekly activity count."],
        }),
      };
    }
    if (typeof content !== "string" || !content.includes('"selectedCode"')) return { text: "Test" };
    if (content.includes('"selectedCode":{"anchor":{"path":"chunk.rs"')) {
      return {
        text: JSON.stringify([
          content.includes("pub fn get(") && content.includes("pub fn set(")
            ? chunkIdea
            : { ...chunkIdea, title: "Add block indexing" },
        ]),
      };
    }
    if (content.includes('"selectedCode":{"anchor":{"path":"main.py"')) {
      pythonResponses += 1;
      if (pythonResponses <= 3) return { text: pythonResponses <= 2 ? "invalid response" : "null" };
      return { text: JSON.stringify([small]) };
    }
    return { text: JSON.stringify([small, medium, big]), finishAfter };
  });

  let app: DesktopHarness | undefined;
  try {
    const profile = await makeUserDataDir();
    const agentDir = join(profile, "agent");
    const workspace = await makeGitWorkspace("code-suggestion");
    await writeFile(join(workspace, uncommittedFile), uncommittedText);
    const query = "SELECT id FROM users WHERE active AND created_at > $1;";
    const queryPath = join(workspace, "queries.sql");
    const queryFile = `${query}\nSELECT id FROM audit_log;\n${"-- other statements\n".repeat(210)}SELECT token FROM unrelated_table;`;
    await writeFile(queryPath, queryFile);
    await writeFile(
      join(workspace, "chunk.rs"),
      [
        "//! Chunk storage is CPU-only until a mesher is added.",
        "pub struct Chunk { blocks: Vec<u16> }",
        "impl Chunk {",
        ...Array.from({ length: 28 }, (_, index) => `    // Chunk storage detail ${index}`),
        "    pub fn get(&self, index: usize) -> Option<&u16> { self.blocks.get(index) }",
        "    pub fn set(&mut self, index: usize, block: u16) { self.blocks[index] = block; }",
        "}",
      ].join("\n"),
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
      envOverrides: { PI_APP_TEST_DISABLE_SUGGESTION_PREFETCH: "1" },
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
    const getSuggestion = card.getByRole("button", { name: "Build", exact: true });
    const suggestions = page.getByRole("region", { name: "Suggestions", exact: true });
    const ideas = suggestions.getByLabel("Suggested ideas");
    const backToThread = suggestions.getByRole("button", { name: "Close suggestions" });
    const workflow = suggestions.getByRole("region", { name: "Plan this suggestion" });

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
    await getSuggestion.click();
    await expect(suggestions.getByRole("status")).toHaveText("Getting Build suggestions…");
    await expect(composer).toBeVisible();
    await expect(line).toBeInViewport();
    const suggestionsBounds = await suggestions.boundingBox();
    const codeBounds = await page.getByTestId("file-workbench-preview").boundingBox();
    if (!suggestionsBounds || !codeBounds) throw new Error("Both panes must be visible");
    expect(suggestionsBounds.x + suggestionsBounds.width).toBeLessThanOrEqual(codeBounds.x);
    finishReply();
    await expect(ideas.locator(".suggestions-pane__choice")).toHaveCount(3);
    for (const idea of [small, medium, big]) {
      await expect(ideas.getByRole("button", { name: new RegExp(idea.title) })).toContainText(
        idea.description,
      );
    }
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
    expect(instructions).toContain("ground every idea in that file or directory");
    expect(request?.toolNames).toEqual([]);
    await expect(ideas.getByText("Recommended", { exact: true })).toHaveCount(1);
    await expect(ideas.locator(".suggestions-pane__choice").first()).toContainText("Recommended");
    await page.screenshot({ path: info.outputPath("suggestion.png") });

    await ideas.getByRole("button", { name: new RegExp(medium.title) }).click();
    await expect(workflow.getByRole("heading", { name: firstQuestion })).toBeVisible();
    await expect(workflow.getByText("Recommended", { exact: true })).toHaveCount(1);
    await expect(workflow.getByRole("button", { name: firstAnswer })).toContainText("Recommended");
    await workflow.getByText("More options", { exact: true }).click();
    await workflow.getByRole("button", { name: "Discuss this idea in chat" }).click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(
      `Keep this draft.\n\nExplore this suggestion at queries.sql:1.\n\n${medium.title}\n${medium.description}\nOpen planning question: ${firstQuestion}\n- ${firstAnswer}\n- ${otherAnswer}\n- Show a weekly activity count.`,
    );
    await expect(page.locator(".timeline-item--user")).toHaveCount(1);
    await expect(page.locator(".timeline-item--assistant")).toHaveCount(1);
    expect(server.requests).toHaveLength(conversationRequests + 2);

    await tree.getByRole("button", { name: "main.py", exact: true }).click();
    const hoverPython = () => line.hover({ position: { x: 26, y: 6 } });
    await hoverPython();
    const agentsFile = tree.getByRole("button", { name: "AGENTS.md", exact: true });
    await expect(agentsFile).toHaveCount(0);
    const goalRow = page.locator(".thread-goal");
    await goalRow.getByRole("button", { name: "Set goal", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Goal" });
    const editor = dialog.getByRole("textbox", { name: "Goal" });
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
    await expect(goalRow).toContainText(initialGoal);
    await goalRow.getByRole("button", { name: "Collapse goal" }).click();
    await expect(goalRow.locator(".thread-goal__text")).toHaveCount(0);
    await expect(goalRow.getByRole("button", { name: "Edit goal" })).toBeVisible();
    await goalRow.getByRole("button", { name: "Expand goal" }).click();
    await expect(goalRow).toContainText(initialGoal);

    await goalRow.getByRole("button", { name: "Edit goal" }).click();
    await expect(editor).toHaveValue(initialGoal);
    const externallyEdited = `${originalInstructions}\n## Product direction\n\n${initialGoal}\n${outsideEdit}`;
    await writeFile(agentsPath, externallyEdited);
    await editor.fill(projectGoal);
    await dialog.getByRole("button", { name: "Save goal" }).click();
    await expect(dialog.getByRole("alert")).toContainText("AGENTS.md changed");
    expect(await readFile(agentsPath, "utf8")).toBe(externallyEdited);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await goalRow.getByRole("button", { name: "Edit goal" }).click();
    await expect(editor).toHaveValue(initialGoal);
    await editor.fill(projectGoal);
    await dialog.getByRole("button", { name: "Save goal" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => readFile(agentsPath, "utf8"))
      .toBe(`${originalInstructions}\n## Product direction\n\n${projectGoal}\n${outsideEdit}`);
    await expect(goalRow).toContainText(projectGoal);

    await hoverPython();
    await line.click({ position: { x: 26, y: 6 } });
    await page.getByRole("button", { name: "Build from this code" }).click();
    const retrySuggestions = suggestions.getByRole("button", { name: "Retry" });
    await expect(suggestions.getByRole("alert")).toContainText(
      "The model returned suggestions the app couldn’t read.",
    );
    await retrySuggestions.click();
    await expect(suggestions.getByRole("status")).toHaveText(
      "No next step was supported by the available project context.",
    );
    await expect(ideas.locator(".suggestions-pane__choice")).toHaveCount(0);
    await retrySuggestions.click();
    await expect(ideas.locator(".suggestions-pane__choice")).toHaveCount(1);
    const pythonRequest = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(pythonRequest).toContain(pythonCode);
    expect(pythonRequest).toContain(JSON.stringify({ projectGoal }).slice(1, -1));
    expect(pythonRequest).not.toContain("Repository-only example");
    expect(pythonRequest).not.toContain("Keep operations documented");

    await ideas.getByRole("button", { name: new RegExp(small.title) }).click();
    await expect(workflow.getByRole("heading", { name: step.outcome })).toBeFocused();
    await expect(workflow.locator(".suggestions-pane__choice")).toHaveCount(0);
    await expect(page.locator(".timeline-item--user")).toHaveCount(1);
    await backToThread.click();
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
    await toolbar.getByRole("button", { name: "Build from this code" }).click();
    await expect(ideas.locator(".suggestions-pane__choice")).toHaveCount(1);
    const selectionRequest = server.requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(selectionRequest).toContain(JSON.stringify(`${pythonCode}\nmode`));
    await suggestions.getByText("Context used", { exact: true }).click();
    const context = suggestions.locator(".suggestions-pane__context");
    await expect(context.getByText(`${pythonCode}\nmode`, { exact: true })).toBeVisible();
    await expect(context.getByText(/private_flag/)).toBeVisible();
    await expect(context).toContainText(projectGoal);
    await backToThread.click();

    const thirdLine = preview.locator('[data-line="3"]');
    await thirdLine.click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+K" : "Control+Shift+K");
    await expect(card.getByRole("button", { name: "Maintain", exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Build", exact: true }).click();
    await expect(ideas.locator(".suggestions-pane__choice")).toHaveCount(1);
    const shortcutRequest = server.requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(shortcutRequest).toContain('"anchor":{"path":"main.py","line":3');
    await page.keyboard.press("Escape");
    await expect(suggestions).toHaveCount(0);

    await tree.getByRole("button", { name: "chunk.rs", exact: true }).click();
    const chunkLine = preview.locator('[data-line="3"]');
    await chunkLine.click();
    await toolbar.getByRole("button", { name: "Build from this code" }).click();
    await ideas.getByRole("button", { name: new RegExp(chunkIdea.title) }).click();
    await expect(
      workflow.getByRole("heading", { name: "This step needs a prerequisite" }),
    ).toBeFocused();
    await expect(workflow).toContainText(prerequisite);
    await expect(workflow.getByRole("button", { name: "Build this step" })).toHaveCount(0);
    expect(server.requests.at(-1)?.messages.at(-1)?.content).toContain("pub fn set(");
    await backToThread.click();

    await tree.getByRole("button", { name: "queries.sql", exact: true }).click();
    await line.hover({ position: { x: 26, y: 6 } });
    await line.click({ position: { x: 26, y: 6 } });
    await page.getByRole("button", { name: "Build from this code" }).click();
    await expect(ideas.locator(".suggestions-pane__choice")).toHaveCount(3);
    await page.keyboard.press("3");
    await expect(workflow.getByRole("heading", { name: firstQuestion })).toBeFocused();
    await expect(workflow.locator(".suggestions-pane__choice")).toHaveCount(3);
    await expect(workflow.getByText("Choose an answer to continue.")).toBeVisible();
    await expect(page.locator(".timeline-item--user")).toHaveCount(1);
    await expect(composer).toBeVisible();
    await expect(line).toBeInViewport();
    await page.screenshot({ path: info.outputPath("suggestion-question.png") });
    await page.keyboard.press("1");
    await expect(workflow.getByRole("alert")).toContainText(
      "The model returned a plan the app couldn’t read",
    );
    expect(planFailures).toBe(2);
    expect(
      server.requests.at(-1)?.messages.find(({ role }) => role === "developer")?.content,
    ).toContain("Your previous response could not be read as a valid plan.");
    await workflow.getByRole("button", { name: "Retry" }).click();
    await expect(workflow.getByRole("heading", { name: secondQuestion })).toBeFocused();
    await expect(workflow.getByRole("heading", { name: firstQuestion })).toHaveCount(0);
    await expect(workflow.locator(".suggestions-pane__choice")).toHaveCount(2);
    await page.keyboard.press("3");
    await expect(workflow.getByRole("heading", { name: secondQuestion })).toBeFocused();
    const optionDetails = workflow.locator("details").filter({ hasText: "Details for option 1" });
    await expect(optionDetails.locator("p")).toBeHidden();
    await optionDetails.locator("summary").click();
    await expect(optionDetails.locator("p")).toHaveText(secondAnswer);
    await workflow.getByRole("button", { name: secondAnswer }).click();
    await expect(workflow.getByRole("heading", { name: step.outcome })).toBeFocused();
    await expect(workflow).toContainText(step.verify);
    await expect(page.locator(".timeline-item--user")).toHaveCount(1);
    const planningRequest = server.requests.at(-1);
    expect(planningRequest?.toolNames).toEqual([]);
    const planningInstructions = planningRequest?.messages.find(
      ({ role }) => role === "developer",
    )?.content;
    expect(planningInstructions).toContain("keep deferred work out of the current plan");
    expect(planningInstructions).toContain("a different immediate action or observable result");
    expect(planningInstructions).toContain("Choose routine implementation details");
    expect(planningInstructions).toContain("materially changes observable behavior");
    const planningContent = planningRequest?.messages.at(-1)?.content;
    expect(planningContent).toContain(firstAnswer);
    expect(planningContent).toContain(secondAnswer);
    expect(planningContent).toContain(projectGoal);
    expect(planningContent).not.toContain(otherAnswer);
    expect(planningContent).not.toContain(historyReply);
    const choiceHistory = workflow.locator(".suggestions-pane__decisions");
    await expect(choiceHistory).toContainText(firstAnswer);
    await expect(choiceHistory).toContainText(secondAnswer);
    await choiceHistory.getByRole("button", { name: "Change answer 1" }).click();
    await workflow.getByRole("button", { name: otherAnswer }).click();
    await expect(
      workflow.getByRole("heading", { name: "This step needs a prerequisite" }),
    ).toBeFocused();
    expect(server.requests.at(-1)?.messages.at(-1)?.content).not.toContain(secondAnswer);
    await expect(choiceHistory).toContainText(otherAnswer);
    await expect(choiceHistory).not.toContainText(secondAnswer);
    await choiceHistory.getByRole("button", { name: "Change answer 1" }).click();
    await workflow.getByRole("button", { name: firstAnswer }).click();
    await expect(workflow.getByRole("heading", { name: secondQuestion })).toBeFocused();
    expect(planFailures).toBe(5);
    await workflow.getByRole("button", { name: secondAnswer }).click();
    await expect(workflow.getByRole("heading", { name: step.outcome })).toBeFocused();
    await page.screenshot({ path: info.outputPath("suggestion-ready.png") });
    await workflow.getByText("More options", { exact: true }).click();
    await workflow.getByRole("button", { name: "Discuss this idea in chat" }).click();
    await expect(composer).toHaveValue(new RegExp(step.verify.replaceAll(".", "\\.")));
    const keptDraft = await composer.inputValue();
    expect(keptDraft).toContain(step.assumption);
    expect(keptDraft).toContain(firstAnswer);
    expect(keptDraft).toContain(secondAnswer);

    await toolbar.getByRole("button", { name: "Build from this code" }).click();
    await ideas.getByRole("button", { name: new RegExp(big.title) }).click();
    await workflow.getByRole("button", { name: firstAnswer }).click();
    await workflow.getByRole("button", { name: secondAnswer }).click();
    await expect(workflow.getByRole("heading", { name: step.outcome })).toBeFocused();
    await writeFile(queryPath, `-- changed on disk\n${queryFile}`);
    await workflow.getByRole("button", { name: "Build this step" }).click();
    await expect(workflow.getByRole("alert")).toContainText("The file changed");
    await expect(choiceHistory).toContainText(secondAnswer);
    await expect(page.locator(".timeline-item--user")).toHaveCount(1);
    await writeFile(queryPath, queryFile);

    // At narrow macOS window sizes Files becomes a dock above the window edge, without covering decisions.
    await app.electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setBounds({ x: 40, y: 40, width: 640, height: 850 });
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(670);
    const drawerBackdrop = page.getByTestId("sidebar-drawer-backdrop");
    await expect(drawerBackdrop).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawerBackdrop).toHaveCount(0);
    await expect(line).toBeInViewport();
    const narrowSuggestions = await suggestions.boundingBox();
    const narrowCode = await preview.boundingBox();
    if (!narrowSuggestions || !narrowCode)
      throw new Error("Both panes must be visible on a narrow window");
    expect(narrowSuggestions.y + narrowSuggestions.height).toBeLessThanOrEqual(narrowCode.y);
    await workflow.getByRole("button", { name: "Build this step" }).click();
    await expect(suggestions).toHaveCount(0);
    await expect(composer).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    const activeWork = page.getByRole("button", {
      name: `Working on ${step.outcome}`,
      exact: true,
    });
    await expect(activeWork).toBeVisible();
    expect((await activeWork.boundingBox())?.height).toBeGreaterThanOrEqual(58);
    const buildRequest = page.locator(".timeline-item--user").filter({
      hasText: "Implement the agreed next step only.",
    });
    const timeline = page.getByTestId("timeline-pane");
    await timeline.evaluate((pane) => pane.scrollTo(0, 0));
    await expect.poll(() => timeline.evaluate((pane) => pane.scrollTop)).toBe(0);
    // The narrow Files dock overlays the right side of the thread.
    await activeWork.click({ position: { x: 24, y: 14 } });
    await expect.poll(() => timeline.evaluate((pane) => pane.scrollTop)).toBeGreaterThan(0);
    await expect(buildRequest).toBeInViewport();
    const olderPassage = page
      .locator(".timeline-item--assistant")
      .getByText("Camera tuning", { exact: true });
    await waitForTimelineLayout(page);
    await olderPassage.hover();
    await olderPassage
      .locator("xpath=ancestor-or-self::*[contains(@class, 'message-suggestion-passage')][1]")
      .getByRole("button", { name: "Build or Maintain this passage" })
      .click();
    await passageChoice(page).click();
    await expect(ideas.getByRole("button", { name: new RegExp(cameraIdea.title) })).toBeVisible();
    await backToThread.click();
    await expect(composer).toHaveValue(keptDraft);
    const queuedText = "The edited draft was queued before delivery.";
    await composer.fill(queuedText);
    await composer.press("Enter");
    await expect(page.getByTestId("queued-composer-message")).toContainText(queuedText);
    finishBuild();
    await expect(page.getByTestId("queued-composer-message")).toHaveCount(0);
    await expect(page.getByTestId("timeline-working")).toHaveCount(0);
    await expect(activeWork).toHaveCount(0);
    await expect(page.locator(".timeline-item--assistant").getByText(buildReply)).toBeVisible();
    await expect(page.locator(".timeline-item--user")).toHaveCount(3);
    await expect(page.getByTestId("transcript")).toContainText(queuedText);
    const buildRequestToProvider = server.requests
      .filter(({ messages }) =>
        String(messages.at(-1)?.content).startsWith("Implement the agreed next step only."),
      )
      .at(-1);
    const buildContent = buildRequestToProvider?.messages.at(-1)?.content;
    expect(buildRequestToProvider?.messages.filter(({ role }) => role === "user")).toHaveLength(1);
    expect(
      buildRequestToProvider?.messages.filter(({ role }) => role === "assistant"),
    ).toHaveLength(0);
    expect(
      server.requests.some(({ messages }) =>
        messages.some(({ role, content }) => role === "tool" && content.includes(uncommittedText)),
      ),
    ).toBe(true);
    expect(buildContent).toContain('Starting point: "queries.sql" at lines 1–1');
    expect(buildContent).toContain(secondAnswer);
    expect(buildContent).toContain(step.verify);
    expect(buildContent).not.toContain("Keep this draft.");
    const followUp = server.requests.find(
      ({ messages }) => messages.at(-1)?.content === queuedText,
    );
    expect(
      followUp?.messages.filter(({ role }) => role === "user").map(({ content }) => content),
    ).toEqual([buildContent, queuedText]);

    // Restore the side-by-side layout after testing the compact Files dock.
    await app.electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setBounds({ x: 40, y: 40, width: 1280, height: 850 });
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThan(980);
    const reply = page.locator(".timeline-item--assistant").filter({ hasText: historyReply });
    const cameraRow = reply.getByRole("listitem").filter({ hasText: "Camera tuning" });
    const cameraText = cameraRow.getByText("Camera tuning", { exact: true });
    const cameraAction = cameraRow.getByRole("button", { name: "Build or Maintain this passage" });
    await waitForTimelineLayout(page);
    await expect(cameraAction).toHaveCSS("opacity", "0");
    const requestCount = server.requests.length;
    await reply.getByTestId("workspace-file-link").filter({ hasText: "queries.sql:2" }).click();
    await expect(preview.locator('[data-testid="file-line-mark"][data-line="2"]')).toBeVisible();
    await waitForTimelineLayout(page);
    await cameraText.hover();
    await expect(cameraRow).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(cameraAction).toHaveCSS("opacity", "1");
    await page.screenshot({ path: info.outputPath("reply-passage-hover.png") });

    await cameraText.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await waitForTimelineLayout(page);
    const phrase = await cameraText.boundingBox();
    if (!phrase) throw new Error("The selectable reply phrase is missing");
    await page.mouse.move(phrase.x + 1, phrase.y + phrase.height / 2);
    await page.mouse.down();
    await page.mouse.move(phrase.x + phrase.width - 1, phrase.y + phrase.height / 2, {
      steps: 10,
    });
    await page.mouse.up();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("Camera tuning");
    expect(server.requests).toHaveLength(requestCount);
    await expect(suggestions).toHaveCount(0);
    await line.click();
    await expect.poll(() => page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true);
    await waitForTimelineLayout(page);
    await cameraText.click();
    await expect(suggestions).toHaveCount(0);
    await cameraText.click({ button: "right" });
    await expect(passageChoice(page, "Maintain")).toBeVisible();
    await passageChoice(page).click();
    await expect(suggestions).toContainText("Agent reply");
    await expect(ideas.getByRole("button", { name: new RegExp(cameraIdea.title) })).toBeVisible();
    const cameraSuggestionRequest = server.requests.at(-1);
    const cameraRequest = cameraSuggestionRequest?.messages.at(-1)?.content;
    expect(
      cameraSuggestionRequest?.messages.find(({ role }) => role === "developer")?.content,
    ).toBe(instructions);
    expect(cameraRequest).toContain(cameraPassage);
    expect(cameraRequest).not.toContain("Lighting");
    expect(cameraRequest).not.toContain(historyReply);
    await suggestions.getByText("Context used", { exact: true }).click();
    await expect(suggestions.locator("pre").filter({ hasText: "Camera tuning" })).toContainText(
      cameraPassage,
    );
    await ideas.getByRole("button", { name: new RegExp(cameraIdea.title) }).click();
    await expect(workflow.getByRole("heading", { name: cameraQuestion })).toBeVisible();
    await workflow.getByRole("button", { name: cameraAnswer }).click();
    await expect(workflow.getByRole("heading", { name: cameraStep.outcome })).toBeFocused();
    await workflow.getByRole("button", { name: "Build this step" }).click();
    await expect(suggestions).toHaveCount(0);
    await expect(page.locator(".timeline-item--user")).toHaveCount(4);
    await expect
      .poll(() => server.requests.at(-1)?.messages.at(-1)?.content)
      .toContain("Implement the agreed next step only.");
    const cameraBuild = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(cameraBuild).toContain(cameraPassage);
    expect(cameraBuild).toContain(cameraAnswer);
    expect(cameraBuild).not.toContain("Lighting");
    await expect(page.getByTestId("timeline-working")).toHaveCount(0);

    const heading = reply.getByRole("heading", { name: cameraHeading });
    await heading.getByRole("button", { name: "Build or Maintain this passage" }).press("Enter");
    await passageChoice(page).click();
    await expect(ideas.getByRole("button", { name: new RegExp(cameraIdea.title) })).toBeVisible();
    const headingRequest = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(headingRequest).toContain(headingParagraph);
    expect(headingRequest).not.toContain("Camera tuning");
    await backToThread.click();

    const ownMessage = page
      .locator(".timeline-item--user")
      .getByText(historyPrompt, { exact: true });
    await waitForTimelineLayout(page);
    await ownMessage.hover();
    await ownMessage
      .locator("xpath=ancestor-or-self::*[contains(@class, 'message-suggestion-passage')][1]")
      .getByRole("button", { name: "Build or Maintain this passage" })
      .click();
    await passageChoice(page).click();
    await expect(suggestions).toContainText("Your message");
    await expect(ideas.getByRole("button", { name: new RegExp(cameraIdea.title) })).toBeVisible();
    expect(server.requests.at(-1)?.messages.at(-1)?.content).toContain(historyPrompt);
    await ideas.getByRole("button", { name: new RegExp(cameraIdea.title) }).click();
    await expect(workflow.getByRole("heading", { name: firstQuestion })).toBeFocused();
    await workflow.getByText("More options", { exact: true }).click();
    await workflow.getByRole("button", { name: "Discuss this idea in chat" }).click();
    await expect(composer).toHaveValue(/from my earlier message/);
    const draftText = "Edited before sending. Keep the history linked.";
    await composer.fill(draftText);
    await composer.press("Enter");
    await expect
      .poll(() => server.requests.some(({ messages }) => messages.at(-1)?.content === draftText))
      .toBe(true);
    await expect(page.getByTestId("timeline-working")).toHaveCount(0);
    await waitForTimelineLayout(page);
    const latestActivity = page.getByTestId("timeline-jump");
    if (await latestActivity.isVisible()) await latestActivity.click();
    await expect(
      page.locator(".timeline-item--user").getByText(draftText, { exact: true }),
    ).toBeVisible();
    await app.close();
    app = await launchDesktop(profile, {
      agentDir,
      initialWorkspaces: [workspace],
      scrubProviderEnv: true,
      testMode: "background",
      envOverrides: { PI_APP_TEST_DISABLE_SUGGESTION_PREFETCH: "1" },
    });
    const restarted = await app.firstWindow();
    await expect(restarted.getByText(threadTitle, { exact: true })).toBeVisible();
    await restarted.getByRole("button", { name: "Thread actions" }).click();
    await restarted.getByRole("button", { name: "Suggestion history" }).click();
    const history = restarted.getByRole("region", { name: "Suggestion history" });
    await expect(history.getByRole("heading", { name: "Suggestion history" })).toBeFocused();
    const runs = history.locator("details.suggestion-history__run");
    const ownRun = runs
      .filter({ hasText: draftText })
      .filter({ hasText: "Explore this suggestion from my earlier message." });
    await expect(ownRun).toContainText("Added to draft");
    await expect(ownRun).toContainText("Sent to agent");
    await expect(ownRun.locator("pre").last()).toHaveText(draftText);
    await expect(ownRun).toContainText("Show each account’s last activity in search.");
    const revisedRun = history
      .locator("details.suggestion-history__run")
      .filter({ hasText: "Changed answer" });
    await revisedRun.locator("summary").first().click();
    await expect(revisedRun.getByText("Changed answer", { exact: true })).toHaveCount(2);
    await expect(revisedRun.getByText("Queued", { exact: true })).toBeVisible();
    await expect(revisedRun.getByText("Sent to agent", { exact: true })).toBeVisible();
    await expect(revisedRun.locator("pre").last()).toHaveText(queuedText);
    await expect(revisedRun).toContainText(otherAnswer);
    await expect(revisedRun).toContainText(small.title);
    await expect(revisedRun).toContainText(medium.title);
    await expect(
      history.locator("details.suggestion-history__run").filter({
        hasText: "Reference passage from your earlier reply",
      }),
    ).toContainText("Sent to agent");
    await restarted.screenshot({ path: info.outputPath("suggestion-history.png") });

    await history.getByRole("button", { name: "Close history" }).click();
    const nextStep = restarted
      .locator(".composer")
      .getByRole("button", { name: "Build", exact: true });
    const draftBounds = await restarted.getByTestId("composer").boundingBox();
    const nextStepBounds = await nextStep.boundingBox();
    expect(nextStepBounds!.height).toBeGreaterThanOrEqual(48);
    expect(nextStepBounds!.width).toBeGreaterThanOrEqual(148);
    expect(nextStepBounds!.y + nextStepBounds!.height).toBeLessThanOrEqual(draftBounds!.y);
    const goalBounds = await restarted.locator(".thread-goal").boundingBox();
    expect(goalBounds!.height).toBeGreaterThanOrEqual(52);
    const projectPane = restarted.getByRole("region", { name: "Suggestions", exact: true });
    const projectChoices = projectPane.getByLabel("Suggested ideas");
    await nextStep.click();
    await expect(
      projectPane.getByRole("heading", { name: "What should you be able to do next?" }),
    ).toBeFocused();
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(2);
    const projectRequest = server.requests.at(-1);
    expect(projectRequest?.toolNames).toEqual([]);
    expect(projectRequest?.messages.find(({ role }) => role === "developer")?.content).toContain(
      "put it in a focused module",
    );
    expect(projectRequest?.messages.at(-1)?.content).toContain(projectGoal);
    expect(projectRequest?.messages.at(-1)?.content).toContain(draftText);
    expect(projectRequest?.messages.at(-1)?.content).not.toContain(historyReply);
    await projectPane.getByText("Context used", { exact: true }).click();
    await expect(projectPane).toContainText("Recent request");
    await expect(projectPane).toContainText(draftText);
    await expect(projectPane).toContainText("main.py");
    await expect(projectPane).not.toContainText("README.md");
    await restarted.screenshot({ path: info.outputPath("project-next-step.png") });

    const projectDraft = restarted.getByTestId("composer");
    await expect(projectDraft).toBeVisible();
    await expect(restarted.locator(".thread-goal")).toContainText(projectGoal);
    const mainTranscript = restarted.getByTestId("transcript");
    await expect(mainTranscript).toBeVisible();
    const threadBounds = await mainTranscript.boundingBox();
    const paneBounds = await projectPane.boundingBox();
    expect(threadBounds!.x).toBeLessThan(paneBounds!.x);

    const requestsBeforeCard = server.requests.length;
    await projectChoices.getByRole("button", { name: new RegExp(projectIdeas[0]!.title) }).click();
    await expect(projectPane.getByRole("button", { name: "Build this step" })).toBeVisible();
    expect(server.requests).toHaveLength(requestsBeforeCard);
    await expect(projectPane.getByRole("button", { name: "More like this" })).toBeHidden();
    await projectPane.getByText("More options", { exact: true }).click();
    await projectPane.getByRole("button", { name: "More like this" }).click();
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(3);
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(similarProjectIdeas[0]!.title) }),
    ).toBeVisible();
    const focusedRequest = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(focusedRequest).toContain('"similarTo"');
    expect(focusedRequest).toContain(projectIdeas[0]!.title);
    expect(focusedRequest).toContain(projectGoal);
    expect(
      server.requests.at(-1)?.messages.find(({ role }) => role === "developer")?.content,
    ).toContain("Return up to three distinct alternatives");
    await restarted.screenshot({ path: info.outputPath("more-like-this.png") });
    await projectPane.getByRole("button", { name: "Get more suggestions" }).click();
    await expect(projectPane.getByRole("status")).toHaveText("Getting Build suggestions…");
    await expect.poll(() => holdFirstFreshIdeas).toBe(false);
    await projectPane.getByRole("button", { name: "Previous suggestions" }).click();
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(3);
    finishFreshIdeas();
    await projectPane.getByRole("button", { name: "Get more suggestions" }).click();
    await expect(projectPane.getByRole("alert")).toHaveText(
      "The model returned suggestions the app couldn’t read.",
    );
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(3);
    expect(invalidFreshIdeas).toBe(2);
    const correctionInstructions = server.requests
      .at(-1)
      ?.messages.find(({ role }) => role === "developer")?.content;
    expect(correctionInstructions).toContain("The previous response could not be read.");
    await projectPane.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(alternativeProject.title) }),
    ).toBeVisible();
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(projectIdeas[0]!.title) }),
    ).toHaveCount(0);
    const freshRequest = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(freshRequest).toContain(projectIdeas[0]!.title);
    expect(freshRequest).not.toContain('"similarTo"');
    await projectPane.getByRole("button", { name: "Previous suggestions" }).click();
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(3);

    await projectPane.getByRole("button", { name: "Explore other directions" }).click();
    await expect(
      projectPane.getByRole("heading", { name: "What else should we work on?" }),
    ).toBeVisible();
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(2);
    expect(server.requests.at(-1)?.messages.at(-1)?.content).toContain('"intent":"pivot"');

    const requestCountBeforeReturn = server.requests.length;
    await projectPane.getByRole("button", { name: "Back to next steps", exact: true }).click();
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(3);
    expect(server.requests).toHaveLength(requestCountBeforeReturn);

    await restarted.getByTestId("timeline-pane").evaluate((pane) => pane.scrollTo(0, 0));
    const olderCamera = restarted
      .locator(".timeline-item--assistant")
      .getByText("Camera tuning", { exact: true });
    await waitForTimelineLayout(restarted);
    const olderCameraAction = olderCamera
      .locator("xpath=ancestor-or-self::*[contains(@class, 'message-suggestion-passage')][1]")
      .getByRole("button", { name: "Build or Maintain this passage" });
    await expect(olderCamera).toBeVisible();
    await olderCameraAction.press("Enter");
    await passageChoice(restarted).click();
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(cameraIdea.title) }),
    ).toBeVisible();
    await projectPane.getByRole("button", { name: "Get more suggestions" }).click();
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(alternativeMessage.title) }),
    ).toBeVisible();
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(cameraIdea.title) }),
    ).toHaveCount(0);
    await nextStep.click();
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(2);

    const issueButton = restarted.getByRole("button", { name: "Maintain", exact: true });
    await expect(issueButton).toBeVisible();
    await expect(projectPane.getByRole("button", { name: "Maintain" })).toHaveCount(0);
    await issueButton.click();
    await expect(projectPane.getByRole("heading", { name: "What needs attention?" })).toBeFocused();
    await expect(projectChoices.locator(".suggestions-pane__choice")).toHaveCount(2);
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(symptomIdeas[0]!.title) }),
    ).toBeVisible();
    await projectChoices.getByRole("button", { name: new RegExp(symptomIdeas[0]!.title) }).click();
    await expect(projectPane.getByRole("button", { name: "Investigate this issue" })).toBeVisible();
    const diagnosticInstructions = server.requests
      .at(-1)
      ?.messages.find(({ role }) => role === "developer")?.content;
    expect(diagnosticInstructions).toContain("confirm the selected symptom");
    expect(diagnosticInstructions).not.toContain("put it in a focused module");
    await projectPane.getByRole("button", { name: "Close suggestions" }).click();

    await projectDraft.fill("Keep my draft while the next step runs.");
    await nextStep.click();
    await projectChoices.getByRole("button", { name: new RegExp(projectIdeas[1]!.title) }).click();
    await expect(projectPane.getByRole("heading", { name: projectQuestion })).toBeFocused();
    await projectPane.getByRole("button", { name: projectAnswer }).click();
    await expect(projectPane.getByRole("heading", { name: projectStep.outcome })).toBeFocused();
    await expect(projectPane.getByRole("button", { name: "Make it smaller" })).toBeHidden();
    await expect(projectPane.getByRole("button", { name: "Expand scope" })).toHaveCount(0);
    await projectPane.getByText("More options", { exact: true }).click();
    await projectPane.getByRole("button", { name: "Make it smaller" }).click();
    await expect(
      projectPane.getByRole("heading", { name: narrowProjectStep.outcome }),
    ).toBeFocused();
    const scopeRequest = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(scopeRequest).toContain(projectStep.work);
    expect(scopeRequest).toContain(projectAnswer);
    expect(
      server.requests.at(-1)?.messages.find(({ role }) => role === "developer")?.content,
    ).toContain("name the responsibility and its integration");
    await projectPane.getByRole("button", { name: "Close suggestions" }).click();
    await nextStep.click();
    await projectPane.getByText("Earlier work", { exact: true }).click();
    await projectPane
      .getByRole("button", { name: new RegExp(`Resume plan.*${projectIdeas[1]!.title}`) })
      .click();
    await expect(
      projectPane.getByRole("heading", { name: narrowProjectStep.outcome }),
    ).toBeFocused();
    await expect(projectPane.locator(".suggestions-pane__decisions")).toContainText(projectAnswer);
    await projectPane.getByRole("button", { name: "Build this step" }).click();
    await expect(projectPane).toHaveCount(0);
    await expect(projectDraft).toHaveValue("Keep my draft while the next step runs.");
    const projectBuild = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(projectBuild).toContain(projectGoal);
    expect(projectBuild).toContain(
      [
        `Outcome: ${narrowProjectStep.outcome}`,
        `Scope: ${narrowProjectStep.work}`,
        `Verify: ${narrowProjectStep.verify}`,
        "Earlier choices (context only). Follow the approved scope if any choice goes further.",
        `- ${projectQuestion} ${projectAnswer}`,
      ].join("\n"),
    );
    expect(projectBuild).not.toContain(projectStep.work);
    expect(projectBuild).toContain("put it in a focused module");
    await expect(restarted.getByTestId("timeline-working")).toHaveCount(0);
    await restarted.getByRole("button", { name: "Thread actions" }).click();
    await restarted.getByRole("button", { name: "Suggestion history" }).click();
    await expect(history.locator("details.suggestion-history__run").first()).toContainText(
      "Sent to agent",
    );
    await history.getByRole("button", { name: "Close history" }).click();
    await projectDraft.fill("");
    await nextStep.click();
    const draftedIdea = projectIdeas[0]!;
    await projectChoices.getByRole("button", { name: new RegExp(draftedIdea.title) }).click();
    await projectPane.getByText("More options", { exact: true }).click();
    await projectPane.getByRole("button", { name: "Discuss this idea in chat" }).click();
    await expect(projectDraft).toHaveValue(new RegExp(draftedIdea.title));
    await projectDraft.press("Enter");
    await expect(
      restarted.getByRole("button", { name: `Working on ${draftedIdea.title}`, exact: true }),
    ).toBeVisible();
    finishSuggestionDraft();
    await expect(restarted.getByTestId("timeline-working")).toHaveCount(0);

    const maintain = restarted.getByRole("button", { name: "Maintain", exact: true });
    await projectDraft.fill("Keep this unrelated draft.");
    await maintain.click();
    await expect(projectPane.getByRole("heading", { name: "What needs attention?" })).toBeVisible();
    await expect(projectChoices.getByText("Repair", { exact: true })).toBeVisible();
    await expect(projectChoices.getByText("Prevent", { exact: true })).toBeVisible();
    const topics = projectPane.getByRole("group", { name: "Focus topics" });
    await expect(topics.getByRole("button")).toHaveCount(4);
    await expect(projectPane.getByRole("button", { name: "Back to next steps" })).toHaveCount(0);
    await expect(projectPane.getByRole("textbox", { name: "Focus suggestions" })).toBeHidden();
    await expect(topics.getByRole("button", { name: "Reliability", exact: true })).toBeVisible();
    await expect(topics.getByRole("button", { name: "Performance", exact: true })).toBeVisible();
    await expect(topics.getByRole("button", { name: "Any topic", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await topics.getByRole("button", { name: "Structure", exact: true }).click();
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(structureIdea.title) }),
    ).toBeVisible();
    await expect(topics.getByRole("button", { name: "Structure", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(server.requests.at(-1)?.messages.at(-1)?.content).toContain('"focus":"Structure"');
    expect(
      server.requests.at(-1)?.messages.find(({ role }) => role === "developer")?.content,
    ).toContain("Return at most one suggestion");
    const focusRequestCount = server.requests.length;
    await topics.getByRole("button", { name: "Any topic", exact: true }).click();
    await expect(projectChoices.getByText("Repair", { exact: true })).toBeVisible();
    expect(server.requests).toHaveLength(focusRequestCount);
    const cleanupCard = projectChoices.locator(".suggestions-pane__card").filter({
      hasText: cleanupIdea.title,
    });
    await expect(cleanupCard.locator("details p")).toBeHidden();
    await cleanupCard.locator("summary").click();
    await expect(cleanupCard.locator("details p")).toContainText(cleanupIdea.description);
    await cleanupCard.getByRole("button", { name: new RegExp(cleanupIdea.title) }).click();
    await expect(projectPane.getByRole("heading", { name: cleanupStep.outcome })).toBeVisible();
    await expect(projectPane.getByText(cleanupStep.verify, { exact: false })).toBeVisible();
    await expect(projectPane.getByText(cleanupStep.assumption, { exact: false })).toBeVisible();
    await expect(projectPane.getByText("Choose an answer to continue.")).toHaveCount(0);
    const planActions = projectPane.getByRole("region", { name: "Plan this suggestion" });
    await expect(planActions.getByRole("button")).toHaveText([
      "Do this cleanup",
      "Expand scope",
      "Discuss",
    ]);
    await expect(
      projectPane.locator("header").getByRole("button", { name: "Back to suggestions" }),
    ).toBeVisible();
    const expandScope = projectPane.getByRole("button", { name: "Expand scope" });
    await expect(expandScope).toBeVisible();
    await expandScope.click();
    await expect(projectPane.getByText("Find the saved search caller first.")).toBeVisible();
    await projectPane.getByRole("button", { name: "Use previous plan" }).click();
    await expect(projectPane.getByRole("heading", { name: cleanupStep.outcome })).toBeVisible();
    await expandScope.click();
    await expect(
      projectPane.getByRole("heading", { name: expandedCleanupStep.outcome }),
    ).toBeVisible();
    const scopeDetails = projectPane
      .locator("details")
      .filter({ hasText: "Scope and verification" });
    await expect(scopeDetails.locator("p").first()).toBeHidden();
    await scopeDetails.locator("summary").click();
    await expect(scopeDetails.locator("p").first()).toContainText(expandedCleanupStep.work);
    expect(server.requests.at(-1)?.messages.at(-1)?.content).toContain(cleanupStep.work);
    expect(expansionAttempts).toBe(2);
    expect(
      server.requests.some(({ messages }) =>
        messages.at(-1)?.content?.startsWith("Implement the agreed cleanup only."),
      ),
    ).toBe(false);
    await projectPane.getByRole("button", { name: "Do this cleanup" }).click();
    await expect
      .poll(() =>
        server.requests.some(({ messages }) =>
          messages.at(-1)?.content?.startsWith("Implement the agreed cleanup only."),
        ),
      )
      .toBe(true);
    await expect(projectDraft).toHaveValue("Keep this unrelated draft.");
    const cleanupBuild = server.requests.find(({ messages }) =>
      messages.at(-1)?.content?.startsWith("Implement the agreed cleanup only."),
    );
    expect(cleanupBuild?.messages.at(-1)?.content).toContain(expandedCleanupStep.work);
    expect(cleanupBuild?.messages.at(-1)?.content).toContain(
      "Keep existing behavior and complete the agreed maintenance outcome.",
    );
    expect(cleanupBuild?.messages.at(-1)?.content).toContain(
      "A coherent refactor may span several files.",
    );
    expect(cleanupBuild?.messages.at(-1)?.content).not.toContain("put it in a focused module");
    expect(cleanupBuild?.messages.filter(({ role }) => role === "user")).toHaveLength(1);
    const activeCleanup = restarted.getByRole("button", {
      name: `Working on ${expandedCleanupStep.outcome}`,
      exact: true,
    });
    await expect(activeCleanup).toBeVisible();
    finishCleanup();
    await expect(activeCleanup).toHaveCount(0);

    await nextStep.click();
    await projectPane.getByText("Custom focus", { exact: true }).click();
    const focusInput = projectPane.getByRole("textbox", { name: "Focus suggestions" });
    await focusInput.fill("saving");
    await focusInput.press("Enter");
    await expect(
      projectChoices.getByRole("button", { name: new RegExp(savingIdea.title) }),
    ).toBeVisible();
    const focusedBuildRequest = server.requests.at(-1)?.messages.at(-1)?.content;
    expect(focusedBuildRequest).toContain('"focus":"saving"');
    expect(focusedBuildRequest).toContain(projectGoal);
    await expect(projectDraft).toHaveValue("Keep this unrelated draft.");
  } finally {
    finishCleanup();
    finishReply();
    finishBuild();
    finishFreshIdeas();
    finishSuggestionDraft();
    try {
      await app?.close();
    } finally {
      await server.close();
    }
  }
});

test("scopes Maintain and Build to folders, files and selected code", async ({}, info) => {
  const foldername = "render";
  const filename = "shader.wgsl";
  const filepath = `${foldername}/${filename}`;
  const snippet = "var color = 1.0;";
  const idea = {
    title: "Make color updates easier to review",
    description: "Give the color calculation one clear owner.",
    maintenance: "prevent",
    outcome: "The shader has one color calculation.",
    work: "Review the color calculation in the selected shader.",
    verify: "Run the existing shader checks.",
  };
  const server = await startScriptedOpenAiServer(() => ({ text: JSON.stringify([idea]) }));
  let app: DesktopHarness | undefined;
  try {
    const profile = await makeUserDataDir();
    const agentDir = join(profile, "agent");
    const workspace = await makeGitWorkspace("file-maintain");
    await mkdir(join(workspace, foldername));
    await writeFile(join(workspace, filepath), snippet);
    await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "scripted",
        defaultModel: "scripted",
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
      testMode: "background",
    });
    const page = await app.firstWindow();
    await createNamedThread(page, "Maintain the shader");
    await selectSidePanel(page, "Files");
    const file = page.getByTestId("file-workbench-tree").getByRole("button", { name: filename });
    const pane = page.getByRole("region", { name: "Suggestions" });
    const expectScopedIdeas = async (intent: string) => {
      await expect(
        pane.getByLabel("Suggested ideas").getByText(idea.title, { exact: true }),
      ).toBeVisible();
      const request = server.requests.at(-1)?.messages.at(-1)?.content;
      expect(request).toContain(`"intent":"${intent}"`);
      expect(request).toContain(filepath);
      expect(request).toContain(snippet);
      return request;
    };
    const close = () => pane.getByRole("button", { name: "Close suggestions" }).click();
    const folder = page
      .getByTestId("file-workbench-tree")
      .getByRole("button", { name: foldername, exact: true });
    await folder.click({ button: "right" });
    const maintainFile = page
      .getByTestId("file-explorer")
      .getByRole("button", { name: "Maintain", exact: true });
    const buildFile = page
      .getByTestId("file-explorer")
      .getByRole("button", { name: "Build", exact: true });
    await expect(buildFile).toBeFocused();
    await expect(maintainFile).toBeVisible();
    await buildFile.click();
    expect(await expectScopedIdeas("next-step")).toContain(`"directoryFiles":["${filepath}"]`);
    await close();
    await folder.click({ button: "right" });
    await maintainFile.click();
    expect(await expectScopedIdeas("maintain")).toContain(`"directoryFiles":["${filepath}"]`);
    await expect(pane.getByText(`${foldername}/`, { exact: true })).toBeVisible();
    await close();

    await folder.click();
    const requestCount = server.requests.length;
    await file.click({ button: "right" });
    await page.keyboard.press("Escape");
    await expect(maintainFile).toBeHidden();
    expect(server.requests).toHaveLength(requestCount);
    await file.click({ button: "right" });
    await expect(buildFile).toBeVisible();
    await maintainFile.click();
    await expect(pane.getByRole("heading", { name: "What needs attention?" })).toBeVisible();
    await expect(pane.getByText(filepath, { exact: true })).toBeVisible();
    await expectScopedIdeas("maintain");
    await pane.getByRole("button", { name: "Structure", exact: true }).click();
    expect(await expectScopedIdeas("maintain")).toContain('"focus":"Structure"');
    await close();
    await page.getByRole("button", { name: "Maintain", exact: true }).click();
    await expect(pane.getByText(filepath, { exact: true })).toBeVisible();
    expect(await expectScopedIdeas("maintain")).toContain('"focus":"Structure"');
    await close();

    await file.click();
    const row = page.getByTestId("file-workbench-preview").locator('[data-line="1"]');
    await row.hover({ position: { x: 30, y: 6 } });
    const hover = page.getByRole("complementary", { name: "Code actions" });
    await expect(hover.getByRole("button", { name: "Maintain", exact: true })).toBeVisible();
    await hover.getByRole("button", { name: "Build", exact: true }).click();
    expect(await expectScopedIdeas("next-step")).toContain('"selectedCode"');
    await close();

    const bounds = await row.boundingBox();
    if (!bounds) throw new Error("Missing source line");
    await page.mouse.move(bounds.x + 15, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 95, bounds.y + bounds.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(hover.getByRole("button", { name: "Build", exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("selected-code-actions.png") });
    await hover.getByRole("button", { name: "Maintain", exact: true }).click();
    expect(await expectScopedIdeas("maintain")).toMatch(
      /"selection":\{"startColumn":\d+,"endColumn":\d+\}/,
    );
    await expect(pane.getByText(`${filepath}:1`, { exact: true })).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeHidden();
  } finally {
    try {
      await app?.close();
    } finally {
      await server.close();
    }
  }
});
