import { expect, test } from "@playwright/test";
import { join } from "node:path";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedNamedTextSessionFixture,
  selectSession,
  waitForSelectedSessionReady,
} from "../helpers/electron-app";

test("copies the full text of each user message and assistant reply", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("message-copy");
  const userText = "Explain **mesh.rs**.\n\nInclude both examples.";
  const assistantText =
    "## Examples\n\nFirst, use this:\n\n```rust\nlet x = 1;\n```\n\nThen read the file.";
  const fixture = await seedNamedTextSessionFixture(agentDir, workspace, {
    title: "Message copy fixtures",
    userText,
    assistantText,
  });
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await selectSession(window, fixture.title);
    await waitForSelectedSessionReady(window, fixture);
    type ClipboardFixture = typeof globalThis & { copied: string[]; clipboardDenied: boolean };
    await window.evaluate(() => {
      const state = globalThis as ClipboardFixture;
      state.copied = [];
      navigator.clipboard.writeText = (text) => {
        if (state.clipboardDenied) return Promise.reject(new Error("Clipboard denied"));
        state.copied.push(text);
        return Promise.resolve();
      };
    });

    const userMessage = window.locator(".timeline-item--user");
    const assistantMessage = window.locator(".timeline-item--assistant");
    const userCopy = userMessage.getByRole("button", { name: "Copy message" });
    await userCopy.focus();
    await expect(userMessage.locator(".timeline-item__actions")).toHaveCSS("opacity", "1");
    await userCopy.press("Enter");
    await expect(userMessage.getByRole("status")).toHaveText("Copied");

    await assistantMessage.hover();
    await expect(assistantMessage.getByRole("button", { name: /Fork conversation/ })).toBeVisible();
    const assistantCopy = assistantMessage.getByRole("button", { name: "Copy message" });
    await assistantCopy.click();
    await expect(assistantMessage.getByRole("status")).toHaveText("Copied");
    await expect
      .poll(() => window.evaluate(() => (globalThis as ClipboardFixture).copied))
      .toEqual([userText, assistantText]);

    await window.evaluate(() => {
      (globalThis as ClipboardFixture).clipboardDenied = true;
    });
    await userCopy.click();
    await expect(userMessage.getByRole("status")).toHaveText("Couldn’t copy");
  } finally {
    await harness.close();
  }
});
