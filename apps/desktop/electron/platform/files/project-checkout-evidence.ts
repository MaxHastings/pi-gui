import { execFile } from "node:child_process";
import { posix } from "node:path";
import { promisify } from "node:util";
import type { ProjectSuggestionContext } from "../../../contracts/code-suggestion";
import { parseGitStatusPorcelainV1Z } from "./app-store-diff";
import { readWorkspaceFile } from "./app-store-files";
import { isolatedGitEnvironment } from "./git-environment";

const git = promisify(execFile);
const SOURCE_FILE =
  /\.(?:c|cc|cpp|cs|go|h|hpp|html|java|js|jsx|kt|lua|php|py|rb|rs|sql|svelte|swift|ts|tsx|vue|zig)$/i;
const ENTRY_NAMES = [
  "main.rs",
  "main.go",
  "main.py",
  "main.js",
  "main.ts",
  "main.tsx",
  "App.tsx",
  "App.jsx",
  "index.ts",
  "index.js",
  "index.html",
  "app.py",
  "server.ts",
  "server.js",
];
const BEHAVIOR_LINE =
  /::(?:Key[A-Z]|KeyboardInput|CursorMoved|MouseMotion|MouseInput)|addEventListener\s*\(|\b(?:router|app)\.(?:get|post|use)\s*\(|\b(?:onKeyDown|onClick|onPointerMove)\s*=/;
const ENTRY_LINE =
  /\b(?:fn|def|func|function)\s+(?:main|init|update|render|handle_\w+|start)\b|\.(?:run|listen|mount|render)\s*\(/;

type EvidenceFile = ProjectSuggestionContext["files"][number];

export function projectTextExcerpt(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, Math.floor(limit / 2))}\n…\n${trimmed.slice(-Math.floor(limit / 2) + 3)}`;
}

function sourceExcerpt(content: string, limit: number): string {
  if (content.trim().length <= limit) return content.trim();
  const lines = content.split("\n");
  const matchingLines = (pattern: RegExp, count: number) =>
    lines
      .flatMap((line, index) => (pattern.test(line) ? [`${index + 1}: ${line.trim()}`] : []))
      .slice(0, count)
      .join("\n");
  const behavior = matchingLines(BEHAVIOR_LINE, 12);
  const entry = matchingLines(ENTRY_LINE, 6);
  if (!behavior || !entry) return projectTextExcerpt(behavior || entry || content, limit);
  const behaviorLimit = Math.floor(limit * 0.7);
  return `${projectTextExcerpt(entry, limit - behaviorLimit - 3)}\n…\n${projectTextExcerpt(behavior, behaviorLimit)}`;
}

async function projectGitText(cwd: string, args: readonly string[]): Promise<string | undefined> {
  return git("git", args, {
    cwd,
    env: isolatedGitEnvironment(),
    timeout: 2_000,
    maxBuffer: 256 * 1024,
    windowsHide: true,
  }).then(
    ({ stdout }) => stdout,
    () => undefined,
  );
}

async function workingTreeExcerpt(workspacePath: string, path: string, content: string) {
  if (content.trim().length <= 1400) return content.trim();
  const diff = await projectGitText(workspacePath, [
    "--literal-pathspecs",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--unified=0",
    "HEAD",
    "--",
    path,
  ]);
  const lines = content.split("\n");
  const focused: string[] = [];
  for (const hunk of (diff ?? "").matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/gm)) {
    const first = Number(hunk[1]);
    if (first < 1 || first > lines.length) continue;
    focused.push(
      lines
        .slice(first - 1, first + 2)
        .map((line, offset) => `${first + offset}: ${line}`)
        .join("\n"),
    );
    if (focused.length === 4) break;
  }
  if (!focused.length) return sourceExcerpt(content, 1400);
  return `${sourceExcerpt(content, 1000)}\n…\n${projectTextExcerpt(focused.join("\n…\n"), 390)}`;
}

type CheckoutEvidence = Pick<ProjectSuggestionContext, "files" | "changedFiles" | "checkoutHead">;
const checkoutReads = new Map<string, Promise<CheckoutEvidence>>();

export function readProjectCheckoutEvidence(workspacePath: string): Promise<CheckoutEvidence> {
  const existing = checkoutReads.get(workspacePath);
  if (existing) return existing;
  const read = scanCheckout(workspacePath);
  checkoutReads.set(workspacePath, read);
  const clear = () => {
    checkoutReads.delete(workspacePath);
  };
  read.then(clear, clear);
  return read;
}

async function scanCheckout(workspacePath: string): Promise<CheckoutEvidence> {
  const [status, prefix, trackedEntries, latestCommit, head] = await Promise.all([
    projectGitText(workspacePath, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--",
      ".",
    ]),
    projectGitText(workspacePath, ["rev-parse", "--show-prefix"]),
    projectGitText(workspacePath, [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...ENTRY_NAMES.map((name) => `:(glob)**/${name}`),
    ]),
    projectGitText(workspacePath, ["log", "-1", "--format=", "--name-only", "-z", "--", "."]),
    projectGitText(workspacePath, ["rev-parse", "--verify", "HEAD"]),
  ]);
  const workspacePrefix = prefix?.replace(/\r?\n$/, "") ?? "";
  const relative = (path: string) =>
    path.startsWith(workspacePrefix) ? path.slice(workspacePrefix.length) : "";
  const changedFiles = (status === undefined ? [] : parseGitStatusPorcelainV1Z(status))
    .map(({ path, status }) => ({ path: relative(path), status }))
    .filter(({ path }) => SOURCE_FILE.test(path));
  const currentPaths = changedFiles
    .filter(({ status }) => status !== "deleted")
    .map(({ path }) => path);
  const entryCandidates = trackedEntries?.split("\0").filter(Boolean) ?? [
    "src/main.rs",
    "src/main.ts",
    "src/App.tsx",
    "src/index.ts",
    "main.go",
    "main.py",
    "app.py",
    "index.js",
  ];
  const entryRank = (path: string) =>
    (currentPaths.some((changed) => posix.dirname(changed) === posix.dirname(path)) ? 0 : 100) +
    (posix.basename(path).startsWith("main.") ? 0 : 20) +
    path.split("/").length;
  const entryPaths = [...new Set(entryCandidates)]
    .filter(
      (path) =>
        !changedFiles.some((changed) => changed.path === path && changed.status === "deleted"),
    )
    .sort((left, right) => entryRank(left) - entryRank(right) || left.localeCompare(right))
    .slice(0, trackedEntries === undefined ? 8 : 2);
  const nextToEntry = (path: string) =>
    entryPaths.some((entry) => posix.dirname(entry) === posix.dirname(path));
  const rankedChanges = [...currentPaths]
    .sort((left, right) => {
      return (
        Number(nextToEntry(right)) - Number(nextToEntry(left)) ||
        entryRank(left) - entryRank(right) ||
        left.localeCompare(right)
      );
    })
    .filter((path) => !entryPaths.includes(path));
  const newPaths = changedFiles
    .filter(
      ({ path, status }) =>
        (status === "added" || status === "untracked") && !entryPaths.includes(path),
    )
    .map(({ path }) => path);
  const changedPaths = [
    ...new Set([
      ...rankedChanges.filter(nextToEntry).slice(0, 2),
      ...newPaths.slice(0, 2),
      ...rankedChanges,
    ]),
  ].slice(0, 4);
  const paths = new Map<string, EvidenceFile["source"]>();
  for (const path of entryPaths)
    paths.set(path, currentPaths.includes(path) ? "working-tree" : "entry-point");
  for (const path of changedPaths) paths.set(path, "working-tree");
  for (const path of (latestCommit ?? "")
    .split("\0")
    .map(relative)
    .filter((path) => SOURCE_FILE.test(path))
    .slice(0, 2)) {
    if (!paths.has(path))
      paths.set(path, currentPaths.includes(path) ? "working-tree" : "recent-commit");
  }
  paths.set("README.md", "documentation");
  const files = await Promise.all(
    [...paths].map(async ([path, source]) => {
      const preview = await readWorkspaceFile(workspacePath, path).catch(() => undefined);
      if (!preview || preview.binary || !preview.content.trim()) return undefined;
      const excerpt =
        source === "documentation"
          ? projectTextExcerpt(preview.content, 650)
          : source === "working-tree"
            ? await workingTreeExcerpt(workspacePath, path, preview.content)
            : sourceExcerpt(preview.content, 800);
      return { path, excerpt, source };
    }),
  );
  return {
    ...(head?.trim() ? { checkoutHead: head.trim() } : {}),
    ...(changedFiles.length ? { changedFiles: changedFiles.slice(0, 12) } : {}),
    files: files.filter((file) => file !== undefined).slice(0, 9),
  };
}
