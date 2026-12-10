import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createNamedThread,
  getSelectedTranscript,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  openNewThread,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test.skip(process.platform !== "darwin", "On-device dictation uses macOS Speech.");

test("dictation shortcuts keep the draft or send the final text exactly once", async () => {
  const userDataDir = await makeUserDataDir();
  const workspace = await makeWorkspace("dictation");
  const agentDir = join(userDataDir, "agent");
  const server = await startScriptedOpenAiServer(() => ({ text: "Received." }));
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "scripted",
      defaultModel: "scripted",
      enabledModels: ["scripted/scripted"],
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
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    const sentText = async () => {
      const selected = await getSelectedTranscript(window);
      return selected?.transcript.flatMap((entry) =>
        entry.kind === "message" && entry.role === "user" ? [entry.text] : [],
      );
    };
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
                if (process.env.PI_APP_DICTATION_SPEC_HOLD) {
                  setInterval(() => {}, 1000);
                  return;
                }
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
    await prompt.press("Meta+Shift+D");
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
    await prompt.press("Enter");
    await expect.poll(sentText).toEqual(["Please check the mesh file."]);

    await createNamedThread(window, "Dictation thread");
    const composer = window.getByTestId("composer");
    await composer.fill("Existing draft");
    await window.getByRole("button", { name: "Start dictation" }).click();
    await expect(composer).toHaveValue("Existing draft check the");
    await openNewThread(window);
    await expect(window.getByRole("button", { name: "Start dictation" })).toBeVisible();
    await window.getByRole("button", { name: /Dictation thread/ }).click();
    await expect(composer).toHaveValue("Existing draft");

    await composer.press("Meta+Shift+D");
    await expect(composer).toHaveValue("Existing draft check the");
    await composer.press("Meta+Enter");
    await expect.poll(sentText).toEqual(["Existing draft check the mesh file."]);

    await openNewThread(window);
    await prompt.fill("New thread");
    await prompt.press("Meta+Shift+D");
    await expect(prompt).toHaveValue("New thread check the");
    await prompt.press("Meta+Enter");
    await expect(composer).toBeVisible();
    await expect.poll(sentText).toEqual(["New thread check the mesh file."]);

    await harness.electronApp.evaluate(() => {
      process.env.PI_APP_DICTATION_SPEC_HOLD = "1";
    });
    await composer.fill("Unfinished");
    await composer.press("Meta+Shift+D");
    await expect(composer).toHaveValue("Unfinished check the");
    await composer.press("Meta+Enter");
    await expect(window.getByRole("alert").filter({ hasText: "Review the draft" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(composer).toHaveValue("Unfinished check the");
    await expect(composer).toBeEditable();
    await expect.poll(sentText).toEqual(["New thread check the mesh file."]);
  } finally {
    await harness.close();
    await server.close();
  }
});
