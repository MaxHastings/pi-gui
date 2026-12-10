import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  openNewThread,
} from "../helpers/electron-app";

test.skip(process.platform !== "darwin", "On-device dictation uses macOS Speech.");

test("dictation shows speech and mic levels without sending a draft", async () => {
  const userDataDir = await makeUserDataDir();
  const workspace = await makeWorkspace("dictation");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    const fixture = await harness.electronApp.evaluate(({ systemPreferences }) => {
      if (Number(process.getSystemVersion().split(".")[0]) < 26) return false;
      // Replace only the permission decision and the native speech helper. The real
      // preload, IPC handlers and composer still run inside Electron.
      systemPreferences.askForMediaAccess = async () => true;
      const childProcess = process.getBuiltinModule("node:child_process")!;
      const spawn = childProcess.spawn;
      childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
        if (!args[0].endsWith("/pi-gui-dictation-helper"))
          return Reflect.apply(spawn, childProcess, args) as ReturnType<typeof spawn>;
        return spawn(
          process.execPath,
          [
            "-e",
            `
              const send = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
              send({type: "recording"});
              send({type: "text", value: "check the"});
              send({type: "level", value: 0.75});
              process.stdin.resume();
              process.stdin.once("end", () => {
                send({type: "text", value: "check the mesh file."});
                send({type: "done"});
              });
            `,
          ],
          { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "ignore"] },
        );
      }) as typeof spawn;
      return true;
    });
    test.skip(!fixture, "Apple Speech requires macOS 26 or later.");

    await openNewThread(window);
    const prompt = window.getByTestId("new-thread-composer");
    await expect(window.getByRole("button", { name: "Start dictation" })).toBeVisible();
    await prompt.fill("Please");
    await prompt.press("Meta+Shift+D");
    await expect(prompt).toHaveValue("Please check the");
    await expect(window.getByRole("status").filter({ hasText: "Listening" })).toBeVisible();
    await expect(window.locator(".composer-dictation__waveform span").last()).toHaveCSS(
      "height",
      "14.75px",
    );
    await expect(window.getByRole("button", { name: "Start thread" })).toBeDisabled();
    await window.getByRole("button", { name: "Stop dictation" }).click();
    await expect(prompt).toHaveValue("Please check the mesh file.");
    await expect(prompt).toBeEditable();

    await window.getByRole("button", { name: "Start dictation" }).click();
    await expect(prompt).toHaveValue("Please check the mesh file. check the");
    await window.getByRole("button", { name: "Cancel dictation" }).click();
    await expect(prompt).toHaveValue("Please check the mesh file.");

    await harness.electronApp.evaluate(({ systemPreferences }) => {
      systemPreferences.askForMediaAccess = async () => false;
    });
    await window.getByRole("button", { name: "Start dictation" }).click();
    await expect(
      window.getByRole("alert").filter({ hasText: "Allow microphone access" }),
    ).toBeVisible();
    await expect(prompt).toBeEditable();
    await expect(prompt).toHaveValue("Please check the mesh file.");
    await harness.electronApp.evaluate(({ systemPreferences }) => {
      systemPreferences.askForMediaAccess = async () => true;
    });

    await createNamedThread(window, "Dictation thread");
    const composer = window.getByTestId("composer");
    await composer.fill("Existing draft");
    await window.getByRole("button", { name: "Start dictation" }).click();
    await expect(composer).toHaveValue("Existing draft check the");
    await openNewThread(window);
    await expect(window.getByRole("button", { name: "Start dictation" })).toBeVisible();
    await window.getByRole("button", { name: /Dictation thread/ }).click();
    await expect(composer).toHaveValue("Existing draft");
  } finally {
    await harness.close();
  }
});
