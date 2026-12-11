import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { SessionRef } from "@pi-gui/session-driver";
import { ProposalOwner } from "../../electron/proposals/proposal-owner";

test("starts once and restores an interrupted start or run without replaying approval", async () => {
  const path = await mkdtemp(join(tmpdir(), "pi-gui-proposal-owner-"));
  const target = { workspaceId: "project", sessionId: "thread" };
  const plan = {
    title: "Restore the open file",
    rationale: "Let the user resume work after restart.",
    steps: ["Remember the open file."],
    verification: "Restart the app.",
  };
  let release!: () => void;
  const validation = new Promise<void>((resolve) => {
    release = resolve;
  });
  let finish!: () => void;
  const run = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let validateCalls = 0;
  let sendCalls = 0;
  const dependencies = {
    discover: async () => ({
      state: { status: "ready" as const, plan },
      basis: { context: "digest", evidence: [] },
    }),
    canStart: () => undefined,
    revalidate: async () => {
      validateCalls += 1;
      await validation;
      return { sourceContext: "" };
    },
    createWorktree: async () => {
      throw new Error("Unexpected worktree request");
    },
    checkWorktreeEvidence: async () => true,
    send: async (
      _target: SessionRef,
      _text: string,
      observer: { onStarted: (id: string) => void },
    ) => {
      sendCalls += 1;
      observer.onStarted("linked-run");
      await run;
    },
  };

  const owner = new ProposalOwner(path, dependencies);
  await owner.act(target, { action: "discover", source: { kind: "project", intent: "next-step" } });
  const read = async (store: ProposalOwner) => (await store.list(target))[0]!;
  await expect.poll(async () => (await read(owner)).state.status).toBe("ready");
  const { id } = await read(owner);
  try {
    await Promise.all([
      owner.act(target, { action: "start", id }),
      owner.act(target, { action: "start", id }),
    ]);
    expect((await read(owner)).state.status).toBe("starting");
    expect(validateCalls).toBe(1);
    expect(sendCalls).toBe(0);

    const reopenStarting = new ProposalOwner(path, dependencies);
    expect((await read(reopenStarting)).state).toEqual({ status: "start-interrupted", plan });
    expect(sendCalls).toBe(0);
    release();

    await expect.poll(async () => (await read(owner)).state.status).toBe("running");
    const reopenRunning = new ProposalOwner(path, dependencies);
    expect((await read(reopenRunning)).state).toEqual({
      status: "work-interrupted",
      plan,
      runId: "linked-run",
    });
    expect(sendCalls).toBe(1);

    const failed = {
      type: "runFailed" as const,
      sessionRef: target,
      timestamp: new Date().toISOString(),
      error: { message: "Synthetic provider failure" },
    };
    await owner.handleSessionEvent({ ...failed, runId: "another-run" });
    await owner.handleSessionEvent({
      ...failed,
      runId: "linked-run",
      sessionRef: { ...target, sessionId: "other-thread" },
    });
    expect((await read(owner)).state.status).toBe("running");
    await owner.handleSessionEvent({ ...failed, runId: "linked-run" });
    expect((await read(owner)).state).toEqual({
      status: "work-failed",
      plan,
      runId: "linked-run",
      detail: "Synthetic provider failure",
    });
  } finally {
    release();
    finish();
  }
});
