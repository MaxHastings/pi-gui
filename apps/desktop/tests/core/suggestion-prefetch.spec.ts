import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeGitWorkspace,
  seedAgentDir,
  selectSession,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

const execFileAsync = promisify(execFile);

test("loads plans with the cards and prefetches only answers to opened questions", async () => {
  const ideas = ["Show recent photos", "Organize albums", "Search by camera"].map((title) => ({
    scope: "small",
    title,
    description: "Make the photo library easier to navigate.",
  }));
  const workerReply = "The separate album task is underway.";
  const queuedPrompt = "Publish the photo import notes.";
  const steering = "Keep the current album layout.";
  const answers = ["Last day", "Last week", "Last month"];
  const question = "Which photos should appear first?";
  const photoPlan = {
    state: "ready",
    step: {
      outcome: "Show photos from the last week",
      work: "Apply the chosen date filter.",
      verify: "Open the library and check the dates.",
    },
  };
  const readyIdeas = [
    { ...ideas[0]!, plan: { state: "question", question, options: answers } },
    { ...ideas[1]!, plan: photoPlan },
    { ...ideas[2]!, plan: { state: "ready", step: { outcome: "Incomplete model output" } } },
  ];
  const suggestionsWhileWorking = [
    { ...readyIdeas[0]!, availability: "try-now" },
    { ...readyIdeas[1]!, availability: "parallel" },
    { ...ideas[2]!, availability: "after" },
  ];
  const reply = "The photo library is ready to browse.";
  const recommendationReason = "One shared album loader would prevent filter drift.";
  const workPrompt = "Implement the photo import filter.";
  const childWorkPrompt = "Check the album names.";
  let finishWork = () => {};
  const finishWorkAfter = new Promise<void>((resolve) => {
    finishWork = resolve;
  });
  let finishChildWork = () => {};
  const finishChildWorkAfter = new Promise<void>((resolve) => {
    finishChildWork = resolve;
  });
  let releaseInitialIdeas = () => {};
  const initialIdeasReady = new Promise<void>((resolve) => {
    releaseInitialIdeas = resolve;
  });
  let firstIdeas = true;
  let finishPlan = () => {};
  const finishPlanAfter = new Promise<void>((resolve) => {
    finishPlan = resolve;
  });
  const server = await startScriptedOpenAiServer(({ messages }) => {
    const content = messages.at(-1)?.content;
    if (typeof content !== "string") return { text: reply };
    if (content === workPrompt)
      return { text: "Working on the import filter.", finishAfter: finishWorkAfter };
    if (content === childWorkPrompt)
      return { text: "Checking the album names.", finishAfter: finishChildWorkAfter };
    if (content.startsWith("Complete this independent task")) return { text: workerReply };
    if (content.startsWith('{"kind":"project"')) {
      const hold = firstIdeas;
      firstIdeas = false;
      return {
        finishAfter: hold ? initialIdeasReady : undefined,
        text: JSON.stringify(
          content.includes('"inProgressRequest"')
            ? suggestionsWhileWorking
            : {
                recommendation: { action: "clean", reason: recommendationReason },
                suggestions: readyIdeas,
              },
        ),
      };
    }
    if (content.startsWith('{"context":')) {
      const { suggestion, choices } = JSON.parse(content) as {
        suggestion: (typeof ideas)[number] & { availability?: string };
        choices: readonly { answer: string }[];
      };
      if (suggestion.availability === "parallel") return { text: JSON.stringify(photoPlan) };
      return {
        finishAfter: suggestion.availability === "after" ? finishPlanAfter : undefined,
        text: JSON.stringify(
          choices.length
            ? {
                state: "ready",
                step: {
                  outcome: `Show photos from the ${choices[0]!.answer.toLowerCase()}`,
                  work: "Apply the chosen date filter.",
                  verify: "Open the library and check the dates.",
                },
              }
            : {
                state: "question",
                question:
                  suggestion.title === ideas[0]!.title
                    ? question
                    : `How should we ${suggestion.title.toLowerCase()}?`,
                options: answers,
              },
        ),
      };
    }
    return { text: reply };
  });

  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeGitWorkspace("suggestion-prefetch");
  await writeFile(
    join(workspace, "main.ts"),
    "import { openAlbum } from './album';\nopenAlbum();\n",
  );
  const albumPath = join(workspace, "album.ts");
  await writeFile(albumPath, "export function openAlbum() { return 'placeholder'; }\n");
  await execFileAsync("git", ["-C", workspace, "add", "--", "main.ts", "album.ts"]);
  await execFileAsync("git", ["-C", workspace, "commit", "-m", "Add photo entry point"]);
  await seedAgentDir(agentDir);
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "scripted", defaultModel: "scripted" }),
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
  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Explore a photo library");
    const composer = page.getByTestId("composer");
    await composer.fill("Describe the current photo library.");
    await composer.press("Enter");
    await expect(
      page.locator(".timeline-item--assistant").getByText(reply, { exact: true }),
    ).toBeVisible();
    const content = () => server.requests.map((request) => request.messages.at(-1)?.content);
    const projectRequests = () =>
      content().filter(
        (value) => typeof value === "string" && value.startsWith('{"kind":"project"'),
      );
    const planRequests = () =>
      content().filter((value) => typeof value === "string" && value.startsWith('{"context":'));
    await expect.poll(() => projectRequests().length).toBe(1);
    const workflowPrimary = page.locator(".composer__guidance .button--primary");
    await expect(workflowPrimary).toHaveCount(0);
    releaseInitialIdeas();
    const pane = page.getByRole("region", { name: "Suggestions" });
    await expect(pane).toBeHidden();
    expect(planRequests()).toHaveLength(0);
    const maintain = page.getByRole("button", { name: "Maintain", exact: true });
    await expect(maintain).toContainText("Recommended");
    await expect(workflowPrimary).toHaveText(/Maintain/);
    await expect(workflowPrimary).toHaveCount(1);
    await expect(maintain).toHaveAccessibleDescription(`Recommended. ${recommendationReason}`);
    await expect(
      page.locator(".composer__guidance").getByText("Recommended", { exact: true }),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await expect(pane.getByRole("button", { name: /Show recent photos/ })).toBeVisible();
    expect(projectRequests()).toHaveLength(1);
    await pane.getByRole("button", { name: /Show recent photos/ }).click();
    await expect(pane.getByRole("heading", { name: question })).toBeVisible();

    await expect.poll(() => planRequests().length).toBe(3);
    for (const answer of answers)
      expect(
        planRequests().some(
          (value) => typeof value === "string" && value.includes(`"answer":"${answer}"`),
        ),
      ).toBe(true);
    await pane.getByRole("button", { name: "Back to suggestions" }).click();
    await pane.getByText("Earlier work", { exact: true }).click();
    await pane.getByRole("button", { name: /Resume plan.*Show recent photos/ }).click();
    await expect(pane.getByRole("heading", { name: question })).toBeVisible();
    expect(planRequests()).toHaveLength(3);
    await pane.getByRole("button", { name: answers[1]!, exact: true }).click();
    await expect(
      pane.getByRole("heading", { name: "Show photos from the last week" }),
    ).toBeVisible();
    expect(planRequests()).toHaveLength(3);

    await pane.getByRole("button", { name: "Close suggestions" }).click();
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("button", { name: "Suggestion history" }).click();
    const history = page.getByRole("region", { name: "Suggestion history" });
    await expect(history.locator("details.suggestion-history__run")).toHaveCount(1);
    await expect(history).toContainText("Show photos from the last week");
    await expect(history.getByText("Plan included", { exact: true })).toHaveCount(2);
    await expect(history).not.toContainText("Show photos from the last month");

    await history.getByRole("button", { name: "Close history" }).click();
    await writeFile(
      albumPath,
      "export function openAlbum() { return 'working thumbnail grid'; }\n",
    );
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await pane
      .getByLabel("Suggested ideas")
      .getByRole("button", { name: /Search by camera/ })
      .click();
    await pane.getByRole("button", { name: answers[0]!, exact: true }).click();
    await expect(pane.getByRole("button", { name: "Build this step" })).toBeVisible();
    expect(projectRequests().at(-1)).toContain("working thumbnail grid");
    expect(projectRequests().at(-1)).not.toContain("return 'placeholder'");
    await composer.fill(workPrompt);
    await composer.press("Enter");
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    await expect(workflowPrimary).toHaveCount(0);
    await expect(
      page.locator(".timeline-item--assistant").getByText("Working on the import filter."),
    ).toBeVisible();
    await composer.fill(queuedPrompt);
    await composer.press("Enter");
    await expect(
      page.getByTestId("queued-composer-message").filter({ hasText: queuedPrompt }),
    ).toHaveCount(1);
    await expect(pane.getByRole("button", { name: "Save for later" })).toBeEnabled();
    await expect(pane.getByRole("button", { name: "Build this step" })).toHaveCount(0);
    await pane.getByRole("button", { name: "Back to suggestions" }).click();
    const refresh = pane.getByRole("button", { name: "Refresh suggestions" });
    await refresh.click();
    await expect(refresh).toHaveCount(0);
    await expect(
      pane.getByLabel("Suggested ideas").getByRole("button", { name: /Show recent photos/ }),
    ).toBeVisible();
    await pane.getByText("Context used", { exact: true }).click();
    await expect(pane.getByText("Work in progress", { exact: true })).toBeVisible();
    await expect(pane.getByText("Working tree · album.ts", { exact: true })).toBeVisible();
    expect(projectRequests().at(-1)).toContain("openAlbum();");
    expect(projectRequests().at(-1)).toContain(`"inProgressRequest":"${workPrompt}"`);
    expect(projectRequests().at(-1)).toContain(queuedPrompt);
    await expect(pane.getByText("Try now", { exact: true })).toBeVisible();
    await expect(pane.getByText("Can start now", { exact: true })).toBeVisible();
    await expect(pane.getByText("After this run", { exact: true })).toBeVisible();

    await pane
      .getByLabel("Suggested ideas")
      .getByRole("button", { name: /Search by camera/ })
      .click();
    const planning = pane.getByRole("status").filter({ hasText: "Planning the next step…" });
    await expect(planning.getByRole("heading", { name: "Planning the next step…" })).toBeVisible();
    await expect(planning.locator(".suggestions-pane__planning-spinner")).toBeVisible();
    await expect(pane.getByText(ideas[2]!.description, { exact: true })).toBeVisible();
    await pane.getByRole("button", { name: "Back to suggestions" }).click();
    await pane
      .getByLabel("Suggested ideas")
      .getByRole("button", { name: /Show recent photos/ })
      .click();
    await expect(pane.getByRole("heading", { name: question })).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    finishPlan();
    await pane.getByRole("button", { name: answers[0]!, exact: true }).click();
    await pane.getByRole("button", { name: "Works", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Playtest passed" })).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    await pane.getByRole("button", { name: "Close suggestions" }).click();

    await page.getByRole("button", { name: "Build", exact: true }).click();
    await pane
      .getByLabel("Suggested ideas")
      .getByRole("button", { name: /Search by camera/ })
      .click();
    await pane.getByRole("button", { name: answers[0]!, exact: true }).click();
    await page
      .getByTestId("queued-composer-message")
      .filter({ hasText: queuedPrompt })
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await pane.getByRole("button", { name: "Save for later", exact: true }).click();
    await expect(composer).toHaveValue(queuedPrompt);
    await pane.getByText("Earlier work", { exact: true }).click();
    await expect(
      pane.getByRole("button", { name: /Saved for later.*Search by camera/ }),
    ).toBeVisible();
    const cancelQueuedEdit = page.getByRole("button", { name: "Cancel", exact: true });
    await cancelQueuedEdit.click();
    await expect(cancelQueuedEdit).toBeHidden();

    await pane.getByRole("button", { name: /Organize albums/ }).click();
    await expect(
      pane.getByRole("button", { name: "Start in separate worktree", exact: true }),
    ).toBeVisible();
    await composer.fill(steering);
    await composer.press("Control+Enter");
    await expect(page.getByText(steering, { exact: true })).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Working on / })).toHaveCount(0);
    await pane.getByRole("button", { name: "Start in separate worktree", exact: true }).click();
    await expect(pane.getByRole("alert")).toContainText("active work changed");
    await pane.getByRole("button", { name: "Refresh plan", exact: true }).click();
    await expect(
      pane.getByRole("heading", { name: "Show photos from the last week" }),
    ).toBeVisible();
    expect(planRequests().at(-1)).toContain(`"steeringAmendments":["${steering}"]`);
    await composer.fill("Keep this unrelated draft.");
    await expect(composer).toHaveValue("Keep this unrelated draft.");
    await pane.getByRole("button", { name: "Start in separate worktree", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Separate task started" })).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    await expect(composer).toHaveValue("Keep this unrelated draft.");
    const worktrees = await execFileAsync("git", [
      "-C",
      workspace,
      "worktree",
      "list",
      "--porcelain",
    ]);
    expect(worktrees.stdout.match(/^worktree /gm)).toHaveLength(2);
    await pane.getByRole("button", { name: "Open task" }).click();
    await expect(page.locator(".timeline-item--assistant").getByText(workerReply)).toBeVisible();
    expect(
      content().filter(
        (value) => typeof value === "string" && value.startsWith("Complete this independent task"),
      ),
    ).toHaveLength(1);
    await expect(page.getByTestId("timeline-working")).toBeHidden();
    const paths = worktrees.stdout.split("\n").filter((line) => line.startsWith("worktree "));
    const selectedCheckout = paths[1]!.slice("worktree ".length);
    await writeFile(
      join(selectedCheckout, "photo-preview.ts"),
      "export const photoPreview = true;\n",
    );
    await execFileAsync("git", ["-C", selectedCheckout, "add", "photo-preview.ts"]);
    await execFileAsync("git", [
      "-C",
      selectedCheckout,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "-m",
      "Enable preview in the selected worktree",
    ]);
    const { stdout: selectedHead } = await execFileAsync("git", [
      "-C",
      selectedCheckout,
      "rev-parse",
      "HEAD",
    ]);
    await composer.fill(childWorkPrompt);
    await composer.press("Enter");
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await pane.getByRole("button", { name: /Organize albums/ }).click();
    await pane.getByRole("button", { name: "Start in separate worktree", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Separate task started" })).toBeVisible();
    const { stdout: nestedWorktrees } = await execFileAsync("git", [
      "-C",
      workspace,
      "worktree",
      "list",
      "--porcelain",
    ]);
    expect(nestedWorktrees.match(/^worktree /gm)).toHaveLength(3);
    expect(nestedWorktrees.match(new RegExp(`^HEAD ${selectedHead.trim()}$`, "gm"))).toHaveLength(
      2,
    );
    finishChildWork();
    finishWork();
    await selectSession(page, "Explore a photo library");
    await expect(page.getByTestId("timeline-working")).toBeHidden();
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await pane.getByText("Earlier work", { exact: true }).click();
    await pane.getByRole("button", { name: /Ready to start.*Search by camera/ }).click();
    await expect(
      pane.getByRole("heading", { name: "Show photos from the last day" }),
    ).toBeVisible();
    await pane.getByRole("button", { name: "Build this step", exact: true }).click();
    await expect(pane).toBeHidden();
    await expect(composer).toHaveValue("Keep this unrelated draft.");
    await expect
      .poll(() =>
        server.requests.some(
          ({ messages }) =>
            typeof messages.at(-1)?.content === "string" &&
            String(messages.at(-1)?.content).startsWith("Implement the agreed next step only.") &&
            String(messages.at(-1)?.content).includes("Show photos from the last day") &&
            !messages.some(({ content }) => content === workPrompt),
        ),
      )
      .toBe(true);
  } finally {
    releaseInitialIdeas();
    finishPlan();
    finishWork();
    finishChildWork();
    try {
      await app.close();
    } finally {
      await server.close();
    }
  }
});

test("records a playtest result while preserving the original build idea", async () => {
  const title = "Outline the focused photo";
  const step = {
    outcome: "Closing the photo preview restores keyboard focus.",
    work: "Open a preview from the photo grid, then press Escape.",
    verify: "The photo that opened the preview has keyboard focus.",
  };
  const repairReply = "Restored focus to the originating photo.";
  const buildStep = {
    outcome: "A visible outline identifies the focused photo.",
    work: "Add a focus outline to the focused photo card.",
    verify: "Tab through the grid and check which card has the outline.",
  };
  const activePrompt = "Work on album sorting.";
  let finishWork = () => {};
  const workFinished = new Promise<void>((resolve) => {
    finishWork = resolve;
  });
  const server = await startScriptedOpenAiServer(({ messages }) => {
    const content = messages.at(-1)?.content;
    if (typeof content !== "string") return { text: "The photo grid is ready." };
    if (content === activePrompt) return { text: "Sorting albums.", finishAfter: workFinished };
    if (content.startsWith("Repair the failed playtest.")) return { text: repairReply };
    if (content.startsWith('{"kind":"project"')) {
      return {
        text: JSON.stringify([{ title, description: step.outcome, availability: "try-now" }]),
      };
    }
    if (content.startsWith('{"context":'))
      return {
        text: JSON.stringify({
          state: "ready",
          step: content.includes('"requestedAction"') ? buildStep : step,
        }),
      };
    return { text: "The photo grid is ready." };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeGitWorkspace("failed-playtest");
  await seedAgentDir(agentDir);
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "scripted", defaultModel: "scripted" }),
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
  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Test photo preview focus");
    const composer = page.getByTestId("composer");
    const nextStep = page.getByRole("button", { name: "Build", exact: true });
    const pane = page.getByRole("region", { name: "Suggestions" });
    const repairRequests = () =>
      server.requests.filter(({ messages }) => {
        const last = messages.at(-1)?.content;
        return typeof last === "string" && last.startsWith("Repair the failed playtest.");
      });

    await nextStep.click();
    await expect(pane.getByText("Try now", { exact: true })).toBeVisible();
    await pane.getByRole("button", { name: new RegExp(title) }).click();
    await expect(
      pane.getByRole("button", { name: "Still broken · Fix it", exact: true }),
    ).toBeVisible();
    await pane.getByRole("button", { name: "Close suggestions" }).click();
    await composer.fill(activePrompt);
    await composer.press("Enter");
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    await composer.fill("Keep this draft.");
    await nextStep.click();
    await pane.getByText("Earlier work", { exact: true }).click();
    await pane.getByRole("button", { name: /Resume playtest.*Outline the focused photo/ }).click();
    await pane.getByRole("button", { name: "Still broken", exact: true }).click();
    await expect(pane.getByRole("status")).toContainText("Failure saved");
    await expect(pane.getByRole("button", { name: "Fix this" })).toBeDisabled();
    expect(repairRequests()).toHaveLength(0);

    await pane.getByRole("button", { name: "Close suggestions" }).click();
    finishWork();
    await expect(page.getByTestId("timeline-working")).toBeHidden();
    await nextStep.click();
    const savedCheck = pane.getByRole("button", {
      name: /Playtest still broken.*Outline the focused photo/,
    });
    await expect(pane.getByText("Earlier work", { exact: true })).toBeVisible();
    await expect(savedCheck).toBeHidden();
    await pane.getByText("Custom focus", { exact: true }).click();
    const focus = pane.getByRole("textbox", { name: "Focus suggestions" });
    await focus.fill("photo focus");
    await focus.press("Enter");
    const earlier = pane.locator("details").filter({ hasText: "Earlier work" });
    await expect(earlier).toBeVisible();
    await expect(savedCheck).toBeHidden();
    await earlier.getByText("Earlier work", { exact: true }).click();
    await savedCheck.click();
    await expect(pane.getByRole("heading", { name: step.outcome })).toBeVisible();
    await pane.getByRole("button", { name: "Fix this" }).click();
    await expect(page.locator(".timeline-item--assistant").getByText(repairReply)).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeHidden();
    await expect(composer).toHaveValue("Keep this draft.");
    expect(repairRequests()).toHaveLength(1);
    const repair = repairRequests()[0]!;
    expect(repair.messages.at(-1)?.content).toContain(step.outcome);
    expect(repair.messages.at(-1)?.content).toContain(step.verify);
    expect(repair.messages.at(-1)?.content).toContain(
      "reported that the expected behavior still fails",
    );
    expect(repair.messages.some(({ content }) => content === activePrompt)).toBe(false);

    await nextStep.click();
    await pane.getByText("Earlier work", { exact: true }).click();
    await savedCheck.click();
    await pane.getByRole("button", { name: "Works", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Playtest passed" })).toBeVisible();
    await expect(pane.getByRole("button", { name: "Plan a build for this idea" })).toBeVisible();
    await pane.getByRole("button", { name: "Close suggestions" }).click();
    await nextStep.click();
    await expect(savedCheck).toHaveCount(0);
    await expect
      .poll(() =>
        server.requests.some(({ messages }) => {
          const text = messages.at(-1)?.content;
          return (
            typeof text === "string" &&
            text.startsWith('{"kind":"project"') &&
            text.includes('"result":"works"')
          );
        }),
      )
      .toBe(true);
    expect(repairRequests()).toHaveLength(1);
    const originalIdea = pane.getByRole("button", {
      name: /Plan a build.*Outline the focused photo/,
    });
    await pane.getByText("Earlier work", { exact: true }).click();
    await originalIdea.click();
    await expect(pane.getByRole("heading", { name: buildStep.outcome })).toBeVisible();
    await pane.getByRole("button", { name: "Build this step" }).click();
    await expect(pane).toBeHidden();
    await expect
      .poll(() =>
        server.requests.some(({ messages }) => {
          const text = messages.at(-1)?.content;
          return (
            typeof text === "string" &&
            text.startsWith("Implement the agreed next step only.") &&
            text.includes(buildStep.outcome)
          );
        }),
      )
      .toBe(true);
    await nextStep.click();
    await expect(originalIdea).toHaveCount(0);
  } finally {
    finishWork();
    try {
      await app.close();
    } finally {
      await server.close();
    }
  }
});
