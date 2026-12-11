import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { posix } from "node:path";
import { listWorkspaceFiles } from "./app-store-files";
import { isolatedGitEnvironment } from "./git-environment";
import { resolveExistingWorkspacePath } from "./workspace-paths";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 24_000;
const MAX_FILE_BYTES = 1024 * 1024;

/** Fixed, read-only repository operations for the suggestion agent. */
export class SuggestionRepository {
  constructor(private readonly workspace: string) {}

  async head(): Promise<string | undefined> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-c", "core.fsmonitor=false", "rev-parse", "--verify", "HEAD"],
        {
          cwd: this.workspace,
          env: isolatedGitEnvironment(),
          timeout: 5000,
          maxBuffer: 1024,
          windowsHide: true,
        },
      );
      const commit = stdout.trim();
      return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ? commit : undefined;
    } catch {
      return undefined;
    }
  }

  async files(): Promise<string[]> {
    return (await listWorkspaceFiles(this.workspace, { force: true, maxFiles: 5000 })).slice(
      0,
      5000,
    );
  }

  async read(path: string, startLine = 1, endLine?: number, revision?: string): Promise<string> {
    if (revision) {
      if (
        !/^[a-f0-9]{7,64}$/i.test(revision) ||
        path.startsWith("/") ||
        path.includes("\\") ||
        posix.normalize(path).startsWith("../") ||
        path.includes("\0")
      ) {
        throw new Error("Invalid committed file or revision");
      }
      const { stdout } = await execFileAsync(
        "git",
        ["-c", "core.fsmonitor=false", "show", `${revision}:${path}`],
        {
          cwd: this.workspace,
          env: isolatedGitEnvironment({ GIT_PAGER: "cat" }),
          timeout: 5000,
          maxBuffer: MAX_FILE_BYTES,
          windowsHide: true,
        },
      );
      if (stdout.includes("\0")) throw new Error("Binary file");
      return selectLines(stdout, startLine, endLine, false);
    }
    const resolved = await resolveExistingWorkspacePath(this.workspace, path);
    if (!(await stat(resolved)).isFile()) throw new Error("Not a regular file");
    const handle = await open(
      resolved,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
    try {
      if (!(await handle.stat()).isFile()) throw new Error("Not a regular file");
      const limit = startLine === 1 && endLine === undefined ? 64 * 1024 : MAX_FILE_BYTES;
      const buffer = Buffer.alloc(limit + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (buffer.subarray(0, bytesRead).includes(0)) throw new Error("Binary file");
      const text = buffer.subarray(0, Math.min(bytesRead, limit)).toString("utf8");
      return selectLines(text, startLine, endLine, bytesRead > limit);
    } finally {
      await handle.close();
    }
  }

  async search(query: string, signal?: AbortSignal): Promise<string[]> {
    if (!query.trim() || query.length > 200)
      throw new Error("Enter a search string up to 200 characters");
    const matches: string[] = [];
    for (const path of await this.files()) {
      signal?.throwIfAborted();
      let text: string;
      try {
        text = await this.read(path);
      } catch {
        continue;
      }
      for (const [index, line] of text.split("\n").entries()) {
        if (line.includes(query)) matches.push(`${path}:${index + 1}: ${line.slice(0, 300)}`);
        if (matches.length >= 100) return matches;
      }
    }
    return matches;
  }

  async git(view: "status" | "diff" | "recent" | "commit", revision?: string): Promise<string> {
    if (view === "commit" && (!revision || !/^[a-f0-9]{7,40}$/i.test(revision))) {
      throw new Error("Provide a hexadecimal commit ID from recent commits");
    }
    const args =
      view === "status"
        ? ["status", "--short", "--untracked-files=normal"]
        : view === "diff"
          ? ["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", "."]
          : view === "recent"
            ? ["log", "-5", "--format=%h %s", "--name-only", "--", "."]
            : ["show", "--no-ext-diff", "--no-textconv", revision!, "--", "."];
    const { stdout } = await execFileAsync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: this.workspace,
      env: isolatedGitEnvironment({ GIT_PAGER: "cat" }),
      timeout: 5000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    return stdout.slice(0, MAX_OUTPUT) + (stdout.length > MAX_OUTPUT ? "\n… [truncated]" : "");
  }
}

function selectLines(
  text: string,
  startLine: number,
  endLine: number | undefined,
  incomplete: boolean,
) {
  if (
    !Number.isInteger(startLine) ||
    startLine < 1 ||
    (endLine !== undefined && (!Number.isInteger(endLine) || endLine < startLine))
  )
    throw new Error("Invalid line range");
  const selected = text
    .split("\n")
    .slice(startLine - 1, endLine)
    .join("\n");
  return (
    selected.slice(0, MAX_OUTPUT) +
    (incomplete || selected.length > MAX_OUTPUT ? "\n… [truncated]" : "")
  );
}
