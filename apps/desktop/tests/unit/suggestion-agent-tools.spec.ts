import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  evidenceMatches,
  suggestionAgentTools,
} from "../../electron/platform/files/suggestion-agent-tools";
import { decodeProposalResult } from "../../electron/proposals/proposal-result";

test("Maintain requires a bounded plan and concrete evidence, or an explicit reason to pause", () => {
  const plan = {
    title: "Handle missing files",
    rationale: "A missing file can interrupt loading.",
    steps: ["Check if the configured file exists."],
    verification: "Open a missing file.",
  };
  expect(() => decodeProposalResult({ status: "ready", plan }, true)).toThrow(/missing evidence/);
  const finding = { confidence: "hypothesis", evidence: ["feature.ts:1 opens a configured path."] };
  expect(decodeProposalResult({ status: "ready", plan: { ...plan, finding } }, true)).toEqual({
    status: "ready",
    plan: { ...plan, finding },
  });
  expect(() =>
    decodeProposalResult(
      { status: "question", question: "Which file?", options: ["A", "a"] },
      false,
    ),
  ).toThrow(/distinct/);
  expect(
    decodeProposalResult({ status: "blocked", detail: "Set up a test account." }, true),
  ).toEqual({
    status: "blocked",
    detail: "Set up a test account.",
  });
});

test("repository evidence is checked against the exact observation used for the proposal", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pi-gui-proposal-tools-"));
  const file = join(workspace, "feature.ts");
  await writeFile(file, "export const feature = true;\n");
  const agent = await suggestionAgentTools(workspace, false);
  const read = agent.tools.find(({ name }) => name === "repository_read");
  if (!read) throw new Error("Missing repository read tool");
  await read.execute(
    "read",
    { path: "feature.ts", startLine: 1, endLine: 1 },
    undefined,
    undefined,
    {} as never,
  );
  const evidence = agent.evidence();
  expect(evidence).toHaveLength(1);
  const signal = new AbortController().signal;
  await expect(evidenceMatches(workspace, evidence, signal)).resolves.toBe(true);
  await writeFile(file, "export const feature = false;\n");
  await expect(evidenceMatches(workspace, evidence, signal)).resolves.toBe(false);
});
