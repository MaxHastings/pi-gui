import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { listWorkspaceFiles } from "./app-store-files";
import { isolatedGitEnvironment } from "./git-environment";
import { resolveExistingWorkspacePath } from "./workspace-paths";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 24_000;
const MAX_FILE_BYTES = 64 * 1024;

/** Fixed, read-only repository operations for the suggestion agent. */
export class SuggestionRepository {
  constructor(private readonly workspace: string) {}

  async files(): Promise<string[]> {
    return (await listWorkspaceFiles(this.workspace, { force: true, maxFiles: 5000 })).slice(
      0,
      5000,
    );
  }

  async read(path: string): Promise<string> {
    const resolved = await resolveExistingWorkspacePath(this.workspace, path);
    if (!(await stat(resolved)).isFile()) throw new Error("Not a regular file");
    const handle = await open(
      resolved,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
    try {
      if (!(await handle.stat()).isFile()) throw new Error("Not a regular file");
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (buffer.subarray(0, bytesRead).includes(0)) throw new Error("Binary file");
      const text = buffer.subarray(0, Math.min(bytesRead, MAX_FILE_BYTES)).toString("utf8");
      return text.slice(0, MAX_OUTPUT) + (bytesRead > MAX_OUTPUT ? "\n… [truncated]" : "");
    } finally {
      await handle.close();
    }
  }

  async search(query: string): Promise<string[]> {
    if (!query.trim() || query.length > 200)
      throw new Error("Enter a search string up to 200 characters");
    const matches: string[] = [];
    for (const path of await this.files()) {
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

  async git(view: "status" | "diff" | "recent"): Promise<string> {
    const args =
      view === "status"
        ? ["status", "--short", "--untracked-files=normal"]
        : view === "diff"
          ? ["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", "."]
          : ["log", "-5", "--format=%h %s", "--name-only", "--", "."];
    const { stdout } = await execFileAsync("git", args, {
      cwd: this.workspace,
      env: isolatedGitEnvironment({ GIT_PAGER: "cat" }),
      timeout: 5000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    return stdout.slice(0, MAX_OUTPUT) + (stdout.length > MAX_OUTPUT ? "\n… [truncated]" : "");
  }
}
