import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";
import { SessionSupervisor } from "../dist/session-supervisor.js";

await test("a rejected fresh task preserves the existing model context and session branch", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-fresh-task-rejected-"));
  const agentDir = join(root, "agent");
  const workspacePath = join(root, "workspace");
  await mkdir(agentDir);
  await mkdir(workspacePath);
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [] }));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });
  const runtimes: AgentSessionRuntime[] = [];
  const supervisor = new SessionSupervisor({
    agentDir,
    catalogFilePath: join(root, "catalogs.json"),
    createAgentSessionRuntimeImpl: async (options) => {
      const runtime = await createAgentSessionRuntimeWithNpmFallback(options);
      runtimes.push(runtime);
      return runtime;
    },
  });
  const workspace = await supervisor.registerWorkspace(workspacePath);
  const { ref } = await supervisor.createSession(workspace);
  t.after(() => supervisor.closeSession(ref));
  const { session } = runtimes[0]!;
  const original = session.sessionManager.appendMessage({
    role: "user",
    content: "Existing task context",
    timestamp: Date.now() - 1000,
  });
  session.refreshContext();
  const before = [...session.messages];
  await assert.rejects(
    supervisor.sendUserMessage(ref, {
      text: "New approved task",
      attachments: [],
      freshContext: true,
    }),
  );
  assert.equal(session.sessionManager.getLeafId(), original);
  assert.deepEqual(session.messages, before);
});
