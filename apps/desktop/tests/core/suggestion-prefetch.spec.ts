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
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

const execFileAsync = promisify(execFile);

test("prefetches the next step and each visible branch without recording unseen choices", async () => {
  const ideas = ["Show recent photos", "Organize albums", "Search by camera"].map((title) => ({
    scope: "small",
    title,
    description: "Make the photo library easier to navigate.",
  }));
  const suggestionsWhileWorking = [
    { ...ideas[0]!, availability: "try-now" },
    { ...ideas[1]!, availability: "parallel" },
    { ...ideas[2]!, availability: "after" },
  ];
  const workerReply = "The separate album task is underway.";
  const queuedPrompt = "Publish the photo import notes.";
  const answers = ["Last day", "Last week", "Last month"];
  const question = "Which photos should appear first?";
  const reply = "The photo library is ready to browse.";
  const workPrompt = "Implement the photo import filter.";
  let finishWork = () => {};
  const finishWorkAfter = new Promise<void>((resolve) => {
    finishWork = resolve;
  });
  let finishPlan = () => {};
  const finishPlanAfter = new Promise<void>((resolve) => {
    finishPlan = resolve;
  });
  const server = await startScriptedOpenAiServer(({ messages }) => {
    const content = messages.at(-1)?.content;
    if (typeof content !== "string") return { text: reply };
    if (content === workPrompt)
      return { text: "Working on the import filter.", finishAfter: finishWorkAfter };
    if (content.startsWith("Complete this independent task")) return { text: workerReply };
    if (content.startsWith('{"kind":"project"')) {
      return {
        text: JSON.stringify(
          content.includes('"inProgressRequest"') ? suggestionsWhileWorking : ideas,
        ),
      };
    }
    if (content.startsWith('{"context":')) {
      const { suggestion, choices } = JSON.parse(content) as {
        suggestion: (typeof ideas)[number] & { availability?: string };
        choices: readonly { answer: string }[];
      };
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
    await page.getByRole("button", { name: "Next step", exact: true }).click();
    const pane = page.getByRole("region", { name: "Suggestions" });
    await expect(pane.getByRole("button", { name: /Show recent photos/ })).toBeVisible();
    expect(projectRequests()).toHaveLength(1);

    await expect.poll(() => planRequests().length).toBe(3);
    for (const idea of ideas)
      expect(
        planRequests().some((value) => typeof value === "string" && value.includes(idea.title)),
      ).toBe(true);
    await pane.getByRole("button", { name: /Show recent photos/ }).click();
    await expect(pane.getByRole("heading", { name: question })).toBeVisible();

    await expect.poll(() => planRequests().length).toBe(6);
    for (const answer of answers)
      expect(
        planRequests().some(
          (value) => typeof value === "string" && value.includes(`"answer":"${answer}"`),
        ),
      ).toBe(true);
    await pane.getByRole("button", { name: "Back to suggestions" }).click();
    await pane.getByRole("button", { name: /Show recent photos/ }).click();
    await expect(pane.getByRole("heading", { name: question })).toBeVisible();
    expect(planRequests()).toHaveLength(6);
    await pane.getByRole("button", { name: answers[1]!, exact: true }).click();
    await expect(
      pane.getByRole("heading", { name: "Show photos from the last week" }),
    ).toBeVisible();
    expect(planRequests()).toHaveLength(6);

    await pane.getByRole("button", { name: "Close suggestions" }).click();
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("button", { name: "Suggestion history" }).click();
    const history = page.getByRole("region", { name: "Suggestion history" });
    await expect(history.locator("details.suggestion-history__run")).toHaveCount(1);
    await expect(history).toContainText("Show photos from the last week");
    await expect(history).not.toContainText("Show photos from the last month");

    await history.getByRole("button", { name: "Close history" }).click();
    await writeFile(
      albumPath,
      "export function openAlbum() { return 'working thumbnail grid'; }\n",
    );
    await page.getByRole("button", { name: "Next step", exact: true }).click();
    await pane.getByRole("button", { name: /Search by camera/ }).click();
    await pane.getByRole("button", { name: answers[0]!, exact: true }).click();
    await expect(pane.getByRole("button", { name: "Build this step" })).toBeVisible();
    expect(projectRequests().at(-1)).toContain("working thumbnail grid");
    expect(projectRequests().at(-1)).not.toContain("return 'placeholder'");
    await composer.fill(workPrompt);
    await composer.press("Enter");
    await expect(page.getByTestId("timeline-working")).toBeVisible();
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
    await pane.getByRole("button", { name: "Refresh suggestions" }).click();
    await expect(pane.getByRole("button", { name: /Show recent photos/ })).toBeVisible();
    await pane.getByText("Context used", { exact: true }).click();
    await expect(pane.getByText("Work in progress", { exact: true })).toBeVisible();
    await expect(pane.getByText("Working tree · album.ts", { exact: true })).toBeVisible();
    expect(projectRequests().at(-1)).toContain("openAlbum();");
    expect(projectRequests().at(-1)).toContain(`"inProgressRequest":"${workPrompt}"`);
    expect(projectRequests().at(-1)).toContain(queuedPrompt);
    await expect(pane.getByText("Try now", { exact: true })).toBeVisible();
    await expect(pane.getByText("Can start now", { exact: true })).toBeVisible();
    await expect(pane.getByText("After this run", { exact: true })).toBeVisible();

    await pane.getByRole("button", { name: /Search by camera/ }).click();
    await expect(pane.getByRole("status")).toHaveText("Planning the next step…");
    await expect(pane.getByText(ideas[2]!.description, { exact: true })).toBeVisible();
    await pane.getByRole("button", { name: "Back to suggestions" }).click();
    await pane.getByRole("button", { name: /Show recent photos/ }).click();
    await expect(pane.getByRole("heading", { name: question })).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    finishPlan();
    await pane.getByRole("button", { name: answers[0]!, exact: true }).click();
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByTestId("timeline-working")).toBeVisible();

    await page.getByRole("button", { name: "Next step", exact: true }).click();
    await pane.getByRole("button", { name: /Search by camera/ }).click();
    await pane.getByRole("button", { name: answers[0]!, exact: true }).click();
    await pane.getByRole("button", { name: "Save for later", exact: true }).click();
    await expect(composer).toHaveValue(/Search by camera/);

    await page.getByRole("button", { name: "Next step", exact: true }).click();
    await pane.getByRole("button", { name: /Organize albums/ }).click();
    await pane.getByRole("button", { name: answers[1]!, exact: true }).click();
    await pane.getByRole("button", { name: "Run separately", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Separate task started" })).toBeVisible();
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    await expect(composer).toHaveValue(/Search by camera/);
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
  } finally {
    finishPlan();
    finishWork();
    try {
      await app.close();
    } finally {
      await server.close();
    }
  }
});
