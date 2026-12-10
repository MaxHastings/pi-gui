import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("prefetches the next step and each visible branch without recording unseen choices", async () => {
  const ideas = ["Show recent photos", "Organize albums", "Search by camera"].map((title) => ({
    scope: "small",
    title,
    description: "Make the photo library easier to navigate.",
  }));
  const answers = ["Last day", "Last week", "Last month"];
  const question = "Which photos should appear first?";
  const reply = "The photo library is ready to browse.";
  const workPrompt = "Implement the photo import filter.";
  let finishWork = () => {};
  const finishWorkAfter = new Promise<void>((resolve) => {
    finishWork = resolve;
  });
  const server = await startScriptedOpenAiServer(({ messages }) => {
    const content = messages.at(-1)?.content;
    if (typeof content !== "string") return { text: reply };
    if (content === workPrompt)
      return { text: "Working on the import filter.", finishAfter: finishWorkAfter };
    if (content.startsWith('{"kind":"project"')) return { text: JSON.stringify(ideas) };
    if (content.startsWith('{"context":')) {
      const { suggestion, choices } = JSON.parse(content) as {
        suggestion: (typeof ideas)[number];
        choices: readonly { answer: string }[];
      };
      return {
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
  const workspace = await makeWorkspace("suggestion-prefetch");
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
    await composer.fill(workPrompt);
    await composer.press("Enter");
    await expect(page.getByTestId("timeline-working")).toBeVisible();
    await page.getByRole("button", { name: "Next step", exact: true }).click();
    await expect(pane.getByRole("button", { name: /Show recent photos/ })).toBeVisible();
    await pane.getByText("Context used", { exact: true }).click();
    await expect(pane.getByText("Work in progress", { exact: true })).toBeVisible();
    expect(projectRequests().at(-1)).toContain(`"inProgressRequest":"${workPrompt}"`);
    await expect(page.getByTestId("timeline-working")).toBeVisible();
  } finally {
    finishWork();
    try {
      await app.close();
    } finally {
      await server.close();
    }
  }
});
