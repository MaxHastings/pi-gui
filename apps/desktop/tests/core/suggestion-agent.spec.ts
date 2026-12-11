import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeGitWorkspace,
  makeUserDataDir,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("explores the checkout, submits suggestions, and plans a selected card", async () => {
  const server = await startScriptedOpenAiServer(({ messages, toolNames }) => {
    const last = messages.at(-1);
    if (toolNames.includes("submit_suggestions")) {
      if (last?.content.includes("Suggestions accepted")) return { text: "Done." };
      if (last?.role === "tool") {
        const maintain = messages.some(({ content }) => content.includes('"intent":"maintain"'));
        return {
          tool: "submit_suggestions",
          args: {
            suggestions: [
              {
                title: maintain ? "Protect file loading" : "Open recent files",
                description: "Improve the project workflow.",
              },
            ],
          },
        };
      }
      return { tool: "repository_git", args: { view: "status" } };
    }
    if (toolNames.includes("submit_plan")) {
      if (last?.content.includes("Plan accepted")) return { text: "Done." };
      return {
        tool: "submit_plan",
        args: {
          state: "ready",
          step: {
            outcome: "Open recent files",
            work: "Add a recent files action.",
            verify: "Open a recent file.",
          },
        },
      };
    }
    return { text: "Project ready." };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeGitWorkspace("suggestion-agent");
  await writeFile(join(workspace, "feature.ts"), "export const feature = true;\n");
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
    await createNamedThread(page, "Suggestion agent");
    await page.getByRole("button", { name: "Build", exact: true }).click();
    const pane = page.getByRole("region", { name: "Suggestions" });
    await expect(pane.getByRole("button", { name: /Open recent files/ })).toBeVisible();
    expect(server.requests.some(({ toolNames }) => toolNames.includes("submit_plan"))).toBeFalsy();
    const initial = server.requests.find(({ toolNames }) =>
      toolNames.includes("submit_suggestions"),
    );
    expect(initial?.messages.find(({ role }) => role === "user")?.content).not.toContain(
      "export const feature",
    );
    await pane.getByRole("button", { name: /Open recent files/ }).click();
    await expect(pane.getByText("Add a recent files action.")).toBeVisible();
    await expect(pane.getByRole("button", { name: "Start in separate worktree" })).toBeVisible();
    await pane.getByText("Record an observation").click();
    await pane.getByRole("button", { name: "Inconclusive" }).click();
    await expect(
      pane.getByRole("status").getByText("Observation saved: inconclusive."),
    ).toBeVisible();
    await pane.getByRole("button", { name: "Start in separate worktree" }).click();
    await expect(pane.getByRole("heading", { name: "Separate task started" })).toBeVisible();
    await pane.getByRole("button", { name: "Stay here" }).click();
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await pane.getByRole("button", { name: /Open recent files/ }).click();
    await expect(pane.getByText("Add a recent files action.")).toBeVisible();
    expect(
      server.requests.some(({ toolNames }) => toolNames.includes("repository_git")),
    ).toBeTruthy();
    expect(server.requests.some(({ toolNames }) => toolNames.includes("submit_plan"))).toBeTruthy();
    await pane.getByRole("button", { name: "Build this step" }).click();
    await expect(
      page.locator(".timeline-item--assistant").getByText("Project ready."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Maintain", exact: true }).click();
    await expect(pane.getByRole("button", { name: /Protect file loading/ })).toBeVisible();
  } finally {
    await app.close();
    await server.close();
  }
});
