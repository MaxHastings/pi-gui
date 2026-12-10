import { app, systemPreferences, type WebContents } from "electron";
import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import type { DictationEvent } from "../../contracts/dictation";
import { desktopIpc } from "../../contracts/ipc";
import type { MainFrameHandler } from "../ipc/main-frame-ipc";
import { expectNonEmptyString, expectRecord } from "../ipc/request-validation";

const helperName = "pi-gui-dictation-helper";
const helperPath = () =>
  app.isPackaged
    ? path.join(path.dirname(process.execPath), helperName)
    : path.join(app.getAppPath(), "build", "native", helperName);

interface DictationSession {
  readonly id: string;
  readonly owner: WebContents;
  readonly dispose: () => void;
  child?: ChildProcessByStdio<Writable, Readable, null>;
  stopTimer?: ReturnType<typeof setTimeout>;
}

export function registerDictation(handle: MainFrameHandler): void {
  let active: DictationSession | undefined;
  let supported: Promise<boolean> | undefined;

  function available(): Promise<boolean> {
    if (process.platform !== "darwin" || Number(process.getSystemVersion().split(".")[0]) < 26)
      return Promise.resolve(false);
    supported ??= new Promise((resolve) => {
      execFile(helperPath(), ["--check"], { timeout: 3_000 }, (error) => resolve(!error));
    });
    return supported;
  }

  handle(desktopIpc.dictationAvailable, () => undefined, available);
  handle(
    desktopIpc.startDictation,
    (raw) => expectNonEmptyString(raw, "dictation id"),
    async (id, { contents }) => {
      if (active) {
        contents.send(desktopIpc.dictationEvent, {
          id,
          type: "error",
          message: "Dictation is already active in another composer.",
        } satisfies DictationEvent);
        return;
      }
      const cancel = () => stop(session);
      const cancelOnNavigation = ({ isMainFrame }: { isMainFrame: boolean }) => {
        if (isMainFrame) cancel();
      };
      const dispose = () => {
        contents.off("destroyed", cancel);
        contents.off("render-process-gone", cancel);
        contents.off("did-start-navigation", cancelOnNavigation);
      };
      const session: DictationSession = { id, owner: contents, dispose };
      active = session;
      contents.once("destroyed", cancel);
      contents.once("render-process-gone", cancel);
      contents.on("did-start-navigation", cancelOnNavigation);
      try {
        if (!(await available()))
          throw new Error("On-device dictation requires macOS 26 or later.");
        if (active !== session) return;
        if (!(await systemPreferences.askForMediaAccess("microphone")))
          throw new Error(
            "Allow microphone access in System Settings → Privacy & Security → Microphone.",
          );
        if (active !== session) return;

        const child = spawn(helperPath(), [], { stdio: ["pipe", "pipe", "ignore"] });
        session.child = child;
        const fail = (message: string) => {
          send(session, { id, type: "error", message });
          stop(session);
        };
        child.stdin.on("error", () => {});
        child.once("error", () => fail("Couldn’t start on-device dictation."));
        child.once("close", () => fail("On-device dictation ended unexpectedly."));
        const messages = createInterface({ input: child.stdout });
        messages.on("line", (line) => {
          const message = decodeEvent(id, line);
          if (!message) return;
          send(session, message);
          if (message.type === "done" || message.type === "error") stop(session);
        });
      } catch (error) {
        send(session, {
          id,
          type: "error",
          message: error instanceof Error ? error.message : "Couldn’t start dictation.",
        });
        stop(session);
      }
    },
  );
  handle(
    desktopIpc.endDictation,
    (raw) => {
      const value = expectRecord(raw, "end dictation");
      return { id: expectNonEmptyString(value.id, "dictation id"), keep: value.keep === true };
    },
    ({ id, keep }, { contents }) => {
      const session = active;
      if (session?.id !== id || session.owner !== contents) return;
      if (!keep || !session.child) {
        stop(session);
        return;
      }
      if (session.stopTimer) return;
      session.stopTimer = setTimeout(() => {
        send(session, {
          id,
          type: "error",
          keepDraft: true,
          message: "Dictation couldn’t finish. Review the draft before sending.",
        });
        stop(session);
      }, 5_000);
      session.child.stdin.end();
    },
  );

  function send(session: DictationSession, message: DictationEvent) {
    if (active === session && !session.owner.isDestroyed())
      session.owner.send(desktopIpc.dictationEvent, message);
  }

  function stop(session: DictationSession) {
    if (active !== session) return;
    active = undefined;
    clearTimeout(session.stopTimer);
    session.child?.kill();
    session.dispose();
  }
}

function decodeEvent(id: string, line: string): DictationEvent | undefined {
  try {
    const raw: unknown = JSON.parse(line);
    const event = expectRecord(raw, "dictation event");
    switch (event.type) {
      case "preparing":
      case "recording":
      case "done":
        return { id, type: event.type };
      case "text":
        if (typeof event.value === "string") return { id, type: "text", value: event.value };
        break;
      case "level":
        if (typeof event.value === "number" && Number.isFinite(event.value))
          return { id, type: "level", value: Math.max(0, Math.min(1, event.value)) };
        break;
      case "error":
        if (typeof event.message === "string") return { id, type: "error", message: event.message };
        break;
    }
  } catch {
    // A malformed helper line is not a transcription event.
  }
  return undefined;
}
