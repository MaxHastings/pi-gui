import { execFile } from "node:child_process";
import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { SuggestionRepository } from "../../electron/platform/files/suggestion-repository";

test("suggestion repository reads checkout evidence without following paths outside it", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-suggestion-repository-"));
  const outside = await mkdtemp(join(tmpdir(), "pi-gui-suggestion-outside-"));
  const git = promisify(execFile);
  await git("git", ["init", "-q", root]);
  await writeFile(join(root, "sample.ts"), "export const marker = 1;\n");
  await writeFile(join(outside, "private.txt"), "outside marker");
  await symlink(join(outside, "private.txt"), join(root, "outside.txt"));
  const repository = new SuggestionRepository(root);

  expect(await repository.read("sample.ts")).toContain("marker");
  await expect(repository.read("../private.txt")).rejects.toThrow();
  await expect(repository.read("outside.txt")).rejects.toThrow();
  expect(await repository.search("marker")).toContain("sample.ts:1: export const marker = 1;");
  expect(await repository.git("status")).toContain("sample.ts");
});

test("reads bounded ranges from both the working tree and the committed baseline", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-suggestion-revisions-"));
  const git = promisify(execFile);
  await git("git", ["init", "-q", root]);
  await git("git", ["-C", root, "config", "user.name", "Test"]);
  await git("git", ["-C", root, "config", "user.email", "test@example.invalid"]);
  await writeFile(join(root, "sample.txt"), "first\ncommitted\nlast\n");
  await git("git", ["-C", root, "add", "sample.txt"]);
  await git("git", ["-C", root, "commit", "-qm", "baseline"]);
  const revision = (await git("git", ["-C", root, "rev-parse", "HEAD"])).stdout.trim();
  await writeFile(join(root, "sample.txt"), "first\nworking\nlast\n");
  const repository = new SuggestionRepository(root);
  expect(await repository.read("sample.txt", 2, 2)).toBe("working");
  expect(await repository.read("sample.txt", 2, 2, revision)).toBe("committed");
  await expect(repository.read("../sample.txt", 1, 1, revision)).rejects.toThrow();
});
