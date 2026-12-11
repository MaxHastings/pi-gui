import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  selectSession,
  waitForTimelineLayout,
} from "../helpers/electron-app";
import { seedScriptedProvider, startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("shows decoded file contents while a write is streamed, after it runs, and after restart", async ({}, info) => {
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("write-tool-preview");
  const agentDir = join(profile, "agent");
  const path = "world.rs";
  const destination = join(workspace, path);
  const first = 'pub const FIRST: &str = "line one";\n';
  const second = 'pub const SECOND: &str = "line two";\n';
  const longFile = first.repeat(40);
  let resumeWrite!: () => void;
  const continueAfter = new Promise<void>((resolve) => {
    resumeWrite = resolve;
  });
  let resumeCancelledWrite!: () => void;
  const cancelledWrite = new Promise<void>((resolve) => {
    resumeCancelledWrite = resolve;
  });
  const server = await startScriptedOpenAiServer(({ messages }) => {
    if (messages.at(-1)?.role === "tool") return { text: "The file operation is complete." };
    const prompt = messages.filter(({ role }) => role === "user").at(-1)?.content;
    if (prompt === "Edit the second line.") {
      return {
        tool: "edit",
        args: {
          path,
          edits: [{ oldText: second, newText: second.replace("line two", "updated") }],
        },
      };
    }
    if (prompt === "Write a long file.")
      return { tool: "write", args: { path: "large.rs", content: longFile } };
    const cancelled = prompt === "Cancel this write.";
    const outputPath = cancelled ? "cancelled.rs" : path;
    const args = { path: outputPath, content: first + second };
    const firstChunkLength = JSON.stringify({ path: outputPath, content: first }).length - 2;
    return {
      tool: "write",
      args,
      argumentStream: {
        firstChunkLength,
        continueAfter: cancelled ? cancelledWrite : continueAfter,
      },
    };
  });
  await seedScriptedProvider(agentDir, server.baseUrl);
  const launch = () =>
    launchDesktop(profile, { agentDir, initialWorkspaces: [workspace], testMode: "background" });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Writing a file");
    const send = async (prompt: string) => {
      await page.getByTestId("composer").fill(prompt);
      await page.getByTestId("send").click();
    };
    await send("Write a Rust file.");
    const row = page.locator(".timeline-tool").filter({ hasText: /world\.rs/ });
    const contents = row.getByTestId("timeline-tool-write");
    const lines = contents.locator(".diff-line--added .diff-line__content");
    await expect(row).toContainText("Preparing to write world.rs");
    await expect(lines).toHaveText([first.trimEnd()]);
    await expect(readFile(destination, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    resumeWrite();
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Wrote world.rs");
    await expect(lines).toHaveText([first.trimEnd(), second.trimEnd()]);
    await expect(row.getByRole("button", { name: "Copy file contents" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop run" })).toHaveCount(0);
    expect(await readFile(destination, "utf8")).toBe(first + second);
    await page.screenshot({ path: info.outputPath("written-file.png") });

    await send("Edit the second line.");
    const diff = page.getByTestId("timeline-tool-diff");
    await expect(diff.locator(".diff-line--removed")).toContainText("line two");
    await expect(diff.locator(".diff-line--added")).toContainText("updated");
    await expect(page.getByRole("button", { name: "Stop run" })).toHaveCount(0);

    await send("Write a long file.");
    const large = page.locator(".timeline-tool").filter({ hasText: "Wrote large.rs" });
    const toggle = large.locator(".timeline-tool__header");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(large.getByTestId("timeline-tool-write")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Stop run" })).toHaveCount(0);
    await waitForTimelineLayout(page);
    await toggle.click();
    await expect(large.locator(".diff-line--added")).toHaveCount(40);
    await waitForTimelineLayout(page);
    await toggle.click();
    await expect(large.getByTestId("timeline-tool-write")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("compact-history.png") });
    await send("Cancel this write.");
    const cancelled = page.locator(".timeline-tool").filter({ hasText: "cancelled.rs" });
    await expect(cancelled.getByTestId("timeline-tool-write")).toContainText("line one");
    await page.getByRole("button", { name: "Stop run" }).click();
    await expect(cancelled).toHaveCount(0);
    resumeCancelledWrite();
    await expect(readFile(join(workspace, "cancelled.rs"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await selectSession(reopened, "Writing a file");
    await expect(
      reopened.getByTestId("timeline-tool-write").locator(".diff-line--added .diff-line__content"),
    ).toHaveText([first.trimEnd(), second.trimEnd()]);
  } finally {
    resumeWrite();
    resumeCancelledWrite();
    await app.close();
    await server.close();
  }
});
