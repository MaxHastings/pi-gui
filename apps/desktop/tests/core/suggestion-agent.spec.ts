import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createNamedThread,
  getSelectedTranscript,
  openNewThreadSurface,
  launchDesktop,
  makeGitWorkspace,
  makeUserDataDir,
  seedAgentDir,
  selectSession,
  waitForTimelineLayout,
} from "../helpers/electron-app";
import {
  startScriptedOpenAiServer,
  type ScriptedChatRequest,
  type ScriptedReply,
} from "../helpers/scripted-openai-server";

function deferred() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const plan = {
  title: "Remember the last file",
  rationale: "Restore the project’s last open file.",
  steps: ["Save the current path when it changes.", "Restore the path on startup."],
  verification: "Reopen the app and check the restored file.",
};
const ready = (extra = {}): ScriptedReply => ({
  tool: "submit_proposal",
  args: { status: "ready", plan: { ...plan, ...extra } },
});
const submit = (args: Record<string, unknown>): ScriptedReply => ({
  tool: "submit_proposal",
  args,
});

async function setup(
  reply: (
    request: ScriptedChatRequest,
    signal: AbortSignal,
  ) => ScriptedReply | Promise<ScriptedReply>,
) {
  const server = await startScriptedOpenAiServer(reply);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeGitWorkspace("proposals");
  const file = join(workspace, "feature.ts");
  await writeFile(file, "export const feature = true;\n");
  await seedAgentDir(agentDir);
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "scripted",
      defaultModel: "scripted",
      defaultThinkingLevel: "off",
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
  const launch = () =>
    launchDesktop(profile, { agentDir, initialWorkspaces: [workspace], testMode: "background" });
  return { server, launch, file, workspace };
}

const cards = (page: Page, kind: "Build" | "Maintain") =>
  page.getByRole("article", { name: `${kind} proposal` });
const action = (page: Page, kind: "Build" | "Maintain") =>
  page.locator(".composer").getByRole("button", { name: kind, exact: true });
const isDiscovery = (request: ScriptedChatRequest) => request.toolNames.includes("submit_proposal");
const finishedSubmission = (request: ScriptedChatRequest) =>
  request.messages.at(-1)?.role === "tool" &&
  request.messages.at(-1)?.content.includes("Proposal accepted.");
const prompt = (request: ScriptedChatRequest) =>
  request.messages.filter(({ role }) => role === "user").at(-1)?.content ?? "";

test("New Thread saves one direction and opens Build and Maintain proposals before any message", async ({}, testInfo) => {
  const discovery = deferred();
  const directionText = "Give players a playable first night.";
  const { server, launch, workspace } = await setup(async (request) => {
    if (!isDiscovery(request))
      throw new Error("A proposal should start without a conversation turn.");
    await discovery.promise;
    return prompt(request).includes('"intent":"maintain"')
      ? ready({
          finding: { confidence: "hypothesis", evidence: ["Check the first-night objective."] },
        })
      : ready();
  });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await openNewThreadSurface(page);
    const direction = page.getByLabel("Project direction", { exact: true });
    await expect(direction).toHaveValue("");
    await expect(page.getByTestId("new-thread-composer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Build", exact: true })).toBeDisabled();
    await direction.fill(directionText);
    await page.screenshot({ path: testInfo.outputPath("new-thread-direction.png") });
    const timings: Record<string, number> = {};
    for (const kind of ["Build", "Maintain"] as const) {
      const startedAt = performance.now();
      await page.getByRole("button", { name: kind, exact: true }).click();
      const card = cards(page, kind);
      await expect(card).toBeVisible();
      timings[`${kind}Activity`] = Math.round(performance.now() - startedAt);
      if (kind === "Build") {
        await expect(card).toHaveAttribute("data-status", "discovering");
        discovery.open();
      }
      await expect(card).toHaveAttribute("data-status", "ready");
      timings[`${kind}Choices`] = Math.round(performance.now() - startedAt);
      for (const label of ["Start", "Suggest another", "Discuss"]) {
        await expect(card.getByRole("button", { name: label, exact: true })).toBeVisible();
      }
      const transcript = await getSelectedTranscript(page);
      expect(transcript?.transcript.filter(({ kind }) => kind === "message")).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`new-thread-${kind.toLowerCase()}.png`) });
      if (kind === "Build") {
        await page
          .locator(".sidebar")
          .getByRole("button", { name: "New thread", exact: true })
          .click();
        await expect(direction).toHaveValue(directionText);
        await expect(page.getByTestId("new-thread-composer")).toHaveCount(0);
      } else {
        await expect(card.getByText("Hypothesis", { exact: true })).toBeVisible();
      }
    }
    expect(await readFile(join(workspace, "AGENTS.md"), "utf8")).toBe(
      `## Product direction\n\n${directionText}\n`,
    );
    await page.locator(".sidebar").getByRole("button", { name: "New thread", exact: true }).click();
    await expect(direction).toHaveValue(directionText);
    await writeFile(
      join(workspace, "AGENTS.md"),
      "## Product direction\n\nMake exploration rewarding.\n",
    );
    await direction.fill("Make crafting faster.");
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("AGENTS.md changed");
    await expect(direction).toHaveValue("Make crafting faster.");
    await expect(cards(page, "Build")).toHaveCount(0);
    expect(server.requests).toHaveLength(2);
    expect(server.requests.every((request) => prompt(request).includes(directionText))).toBe(true);
    await writeFile(testInfo.outputPath("latency-ms.json"), JSON.stringify(timings, null, 2));
  } finally {
    discovery.open();
    await app.close();
    await server.close();
  }
});

test("Build shows a plan in the transcript and links the work, preserving the composer and restart history", async ({}, testInfo) => {
  const finishWork = deferred();
  const { server, launch } = await setup((request) => {
    if (finishedSubmission(request))
      return { text: "Unexpected extra model turn", finishAfter: finishWork.promise };
    if (isDiscovery(request)) {
      if (request.messages.at(-1)?.role === "tool") return ready();
      return { tool: "repository_read", args: { path: "feature.ts" } };
    }
    if (prompt(request).includes("Implement this approved proposal.")) {
      return { text: "File restoration is implemented.", finishAfter: finishWork.promise };
    }
    return { text: "Working title" };
  });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await createNamedThread(page, "Proposal work");
    await action(page, "Build").click();
    let card = cards(page, "Build");
    await expect(card.getByRole("heading", { name: plan.title })).toBeVisible();
    expect(server.requests.some(finishedSubmission)).toBe(false);
    await expect(card.getByText(plan.steps[0]!)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("build-ready.png") });

    const composer = page.getByTestId("composer");
    await composer.fill("Keep this draft.");
    await waitForTimelineLayout(page);
    await card.getByRole("button", { name: "Discuss" }).click();
    await expect(composer).toHaveValue(/^Keep this draft\.\n\nLet’s discuss this proposal/);
    await expect(composer).toBeFocused();
    await composer.fill("Keep this draft.");

    await card.getByRole("button", { name: "Start", exact: true }).click();
    await expect(card).toHaveAttribute("data-status", "running");
    await expect(composer).toHaveValue("Keep this draft.");
    await expect(
      page.locator(".timeline-item--assistant").getByText("File restoration is implemented."),
    ).toBeVisible();
    finishWork.open();
    await expect(card).toHaveAttribute("data-status", "completed");
    await expect(card.getByRole("button", { name: "Jump to run" })).toBeVisible();
    await card.getByRole("button", { name: "Jump to run" }).click();
    expect(
      server.requests.some(
        (request) => !isDiscovery(request) && prompt(request).includes(plan.verification),
      ),
    ).toBeTruthy();

    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await selectSession(page, "Proposal work");
    card = cards(page, "Build");
    await expect(card).toHaveAttribute("data-status", "completed");
    await expect(card.getByRole("button", { name: "Jump to run" })).toBeVisible();
    await expect(page.getByTestId("composer")).toHaveValue("Keep this draft.");
    await page.screenshot({ path: testInfo.outputPath("build-restarted.png") });
  } finally {
    finishWork.open();
    await app.close();
    await server.close();
  }
});

test("Maintain follows a question into a confirmed finding and refuses stale evidence", async ({}, testInfo) => {
  const { server, launch, file } = await setup((request) => {
    if (!isDiscovery(request)) return { text: "Working title" };
    if (prompt(request).includes('"excludedTitles":["Remember the last file"]'))
      return submit({ status: "none" });
    if (!prompt(request).includes('"answer":"Add a check"')) {
      return submit({
        status: "question",
        question: "How should file loading recover?",
        options: ["Add a check", "Show an error"],
      });
    }
    if (request.messages.at(-1)?.role !== "tool")
      return { tool: "repository_read", args: { path: "feature.ts" } };
    return ready({
      finding: { confidence: "confirmed", evidence: ["feature.ts:1 hardcodes the flag."] },
    });
  });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Maintain evidence");
    await action(page, "Maintain").click();
    const card = cards(page, "Maintain").first();
    await expect(card).toHaveAttribute("data-status", "question");
    await waitForTimelineLayout(page);
    await card.getByRole("button", { name: "Add a check" }).click();
    await expect(card.getByText("Confirmed finding")).toBeVisible();
    await expect(card.getByText("feature.ts:1 hardcodes the flag.")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("maintain-evidence.png") });

    await writeFile(file, "export const feature = false;\n");
    await waitForTimelineLayout(page);
    await card.getByRole("button", { name: "Start", exact: true }).click();
    await expect(card).toHaveAttribute("data-status", "stale");
    expect(
      server.requests.some((request) =>
        prompt(request).includes("Implement this approved proposal."),
      ),
    ).toBeFalsy();

    await card.getByRole("button", { name: "Suggest another" }).click();
    await expect(cards(page, "Maintain").last()).toHaveAttribute("data-status", "none");
    await expect(card).toHaveAttribute("data-status", "stale");
  } finally {
    await app.close();
    await server.close();
  }
});

test("discovery survives navigation, cancels only its request, and retries interrupted work after restart", async () => {
  const slowBuild = deferred();
  const slowMaintain = deferred();
  const buildRequested = deferred();
  const maintainRequested = deferred();
  const buildAborted = deferred();
  const interruptedRequested = deferred();
  let builds = 0;
  const { server, launch } = await setup(async (request, signal) => {
    if (!isDiscovery(request)) return { text: "Working title" };
    if (prompt(request).includes('"intent":"maintain"')) {
      maintainRequested.open();
      await slowMaintain.promise;
      return submit({
        status: "blocked",
        detail: "Connect the test account before checking sync.",
      });
    }
    builds += 1;
    if (builds === 1) {
      signal.addEventListener("abort", buildAborted.open, { once: true });
      buildRequested.open();
      await slowBuild.promise;
      return ready();
    }
    if (builds === 2) {
      interruptedRequested.open();
      return {
        text: "Waiting for reply",
        finishAfter: new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        ),
      };
    }
    return ready();
  });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await createNamedThread(page, "Other proposals");
    await createNamedThread(page, "Background proposals");
    await action(page, "Build").click();
    await buildRequested.promise;
    await action(page, "Maintain").click();
    await maintainRequested.promise;
    await expect(cards(page, "Maintain")).toHaveAttribute("data-status", "discovering");
    const build = cards(page, "Build");
    await waitForTimelineLayout(page);
    await build.getByRole("button", { name: "Cancel" }).click();
    await expect(build).toHaveAttribute("data-status", "cancelled");
    await buildAborted.promise;
    slowBuild.open();

    await selectSession(page, "Other proposals");
    await expect(cards(page, "Maintain")).toHaveCount(0);
    slowMaintain.open();
    await selectSession(page, "Background proposals");
    await expect(cards(page, "Maintain")).toHaveAttribute("data-status", "blocked");
    await expect(build).toHaveAttribute("data-status", "cancelled");

    await waitForTimelineLayout(page);
    await build.getByRole("button", { name: "Retry" }).click();
    await interruptedRequested.promise;
    await expect(build).toHaveAttribute("data-status", "discovering");
    await app.close();

    app = await launch();
    page = await app.firstWindow();
    await selectSession(page, "Background proposals");
    const restarted = cards(page, "Build");
    await expect(restarted).toHaveAttribute("data-status", "interrupted");
    await expect(cards(page, "Maintain")).toHaveAttribute("data-status", "blocked");
    await waitForTimelineLayout(page);
    await restarted.getByRole("button", { name: "Retry" }).click();
    await expect(restarted).toHaveAttribute("data-status", "ready");
  } finally {
    slowBuild.open();
    slowMaintain.open();
    await app.close();
    await server.close();
  }
});

test("message proposals use the selected passage, explain busy threads, and track Stop on the linked run", async () => {
  const finishBusy = deferred();
  const finishWork = deferred();
  const { server, launch } = await setup((request) => {
    if (isDiscovery(request)) {
      if (prompt(request).includes('"passage":"The editor loses its last path."'))
        return ready({
          finding: {
            confidence: "hypothesis",
            evidence: ["The conversation reports that the editor loses its path."],
          },
        });
      return ready();
    }
    const input = prompt(request);
    if (input.includes("Implement this approved proposal."))
      return { text: "Checking file restoration…", finishAfter: finishWork.promise };
    if (input === "Hold the thread")
      return { text: "One moment…", finishAfter: finishBusy.promise };
    return { text: "The editor loses its last path." };
  });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Message proposal");
    const composer = page.getByTestId("composer");
    await composer.fill("Describe the issue.");
    await page.getByTestId("send").click();
    const reply = page
      .locator(".timeline-item--assistant")
      .getByText("The editor loses its last path.");
    await expect(reply).toBeVisible();
    const stop = page.getByRole("button", { name: "Stop run", exact: true });
    await expect(stop).toHaveCount(0);

    await composer.fill("Hold the thread");
    await page.getByTestId("send").click();
    await expect(stop).toBeVisible();
    await action(page, "Build").click();
    const build = cards(page, "Build");
    await expect(build).toHaveAttribute("data-status", "ready");
    await expect(build.getByRole("button", { name: "Start", exact: true })).toBeDisabled();
    await expect(
      build.getByText("Start is available when the current run finishes."),
    ).toBeVisible();
    finishBusy.open();
    await expect(build.getByRole("button", { name: "Start", exact: true })).toBeEnabled();

    await waitForTimelineLayout(page);
    await reply.click({ button: "right" });
    await page
      .locator("[data-message-workflow-menu]")
      .getByRole("button", { name: "Maintain" })
      .click();
    const maintain = cards(page, "Maintain");
    await expect(maintain).toHaveAttribute("data-status", "ready");
    await expect(maintain.getByText("From conversation")).toBeVisible();
    await expect(maintain.getByText("Hypothesis", { exact: true })).toBeVisible();
    await waitForTimelineLayout(page);
    await maintain.getByRole("button", { name: "Start", exact: true }).click();
    await expect(maintain).toHaveAttribute("data-status", "running");
    await expect(
      page.locator(".timeline-item--assistant").getByText("Checking file restoration…"),
    ).toBeVisible();
    await stop.click();
    await expect(maintain).toHaveAttribute("data-status", "stopped");
    await expect(build).toHaveAttribute("data-status", "ready");
    expect(
      server.requests.some(
        (request) =>
          !isDiscovery(request) &&
          prompt(request).includes(
            "Selected conversation passage (reference only):\nThe editor loses its last path.",
          ),
      ),
    ).toBeTruthy();
  } finally {
    finishBusy.open();
    finishWork.open();
    await app.close();
    await server.close();
  }
});

test("discovery Retry recovers from malformed output and the linked run reports failure", async () => {
  let requests = 0;
  const { server, launch } = await setup((request) => {
    if (!isDiscovery(request)) return { error: "The scripted work run was rejected." };
    requests += 1;
    return requests === 1 ? { text: "I did not submit a proposal." } : ready();
  });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Discovery retry");
    await action(page, "Build").click();
    const build = cards(page, "Build");
    await expect(build).toHaveAttribute("data-status", "failed");
    await waitForTimelineLayout(page);
    await build.getByRole("button", { name: "Retry" }).click();
    await expect(build).toHaveAttribute("data-status", "ready");
    await waitForTimelineLayout(page);
    await build.getByRole("button", { name: "Start", exact: true }).click();
    await expect(build).toHaveAttribute("data-status", "work-failed");
    await expect(build.getByText(/scripted work run was rejected/)).toBeVisible();
    await expect(build.getByRole("button", { name: "Jump to run" })).toBeVisible();
  } finally {
    await app.close();
    await server.close();
  }
});

test("a separate worktree starts from the displayed commit and reports back to its proposal", async ({}, testInfo) => {
  const finish = deferred();
  const { server, launch, workspace } = await setup((request) => {
    if (isDiscovery(request)) {
      if (request.messages.at(-1)?.role === "tool") return ready();
      return { tool: "repository_read", args: { path: "feature.ts" } };
    }
    return { text: "The worktree file is ready.", finishAfter: finish.promise };
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: workspace, encoding: "utf8" });
  git("add", "feature.ts");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=pi@example.invalid",
    "commit",
    "-m",
    "Add feature file",
  );
  const commit = git("rev-parse", "HEAD").trim();
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Separate proposal");
    const composer = page.getByTestId("composer");
    await composer.fill("Original thread draft");
    await action(page, "Build").click();
    const card = cards(page, "Build");
    await expect(card).toHaveAttribute("data-status", "ready");
    await waitForTimelineLayout(page);
    await card.getByText("Separate worktree", { exact: true }).click();
    await expect(card.getByText(commit.slice(0, 12))).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("worktree-basis.png") });
    await waitForTimelineLayout(page);
    await card.getByRole("button", { name: "Start in separate worktree" }).click();
    await expect(card).toHaveAttribute("data-status", "running");
    await expect(composer).toHaveValue("Original thread draft");
    const worktrees = git("worktree", "list", "--porcelain").trim().split("\n\n");
    expect(worktrees).toHaveLength(2);
    expect(worktrees[1]).toContain(`HEAD ${commit}`);

    await card.getByRole("button", { name: "Open worktree thread" }).click();
    await expect(page.locator(".chat-header__title")).toHaveText(plan.title);
    await expect(
      page.locator(".timeline-item--assistant").getByText("The worktree file is ready."),
    ).toBeVisible();
    finish.open();
    await selectSession(page, "Separate proposal");
    await expect(card).toHaveAttribute("data-status", "completed");
    expect(
      server.requests.some((request) =>
        prompt(request).includes(`separate checkout created from ${commit}`),
      ),
    ).toBeTruthy();
  } finally {
    finish.open();
    await app.close();
    await server.close();
  }
});
