import { execFile } from "node:child_process";
import { posix } from "node:path";
import { promisify } from "node:util";
import type {
  ProjectSuggestionContext,
  SuggestionLocation,
} from "../../../contracts/code-suggestion";
import { parseGitStatusPorcelainV1Z } from "./app-store-diff";
import { listWorkspaceFiles, readWorkspaceFile } from "./app-store-files";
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

const TEST_DECLARATION =
  /(?:^\s*#\[test\]\s*\n\s*(?:async\s+)?fn\s+(\w+)|^\s*(?:async\s+)?def\s+(test_\w+)|^\s*func\s+(Test\w+)|^\s*(?:test|it)\s*\(\s*["']([^"'\n]{1,100})["'])/gm;

const DECLARATION =
  /^\s*(?:export\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|func|function|def|struct|class|trait|interface|mod)\s+([\w$]+)/;
const DEPENDENCY_MANIFESTS = [
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "requirements.txt",
  "go.mod",
  "Gemfile",
  "composer.json",
];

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

async function workingTreeExcerpt(
  workspacePath: string,
  path: string,
  content: string,
  limit: number,
) {
  if (content.trim().length <= limit) return content.trim();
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
  if (!focused.length) return sourceExcerpt(content, limit);
  const diffBudget = Math.floor(limit * 0.4);
  return `${sourceExcerpt(content, limit - diffBudget - 3)}\n…\n${projectTextExcerpt(focused.join("\n…\n"), diffBudget)}`;
}

type CheckoutEvidence = Pick<
  ProjectSuggestionContext,
  "files" | "changedFiles" | "checkoutHead" | "directoryFiles"
>;
const checkoutReads = new Map<string, Promise<CheckoutEvidence>>();

export function readProjectCheckoutEvidence(
  workspacePath: string,
  focus = "",
  maintenanceTopic?: string,
  location?: SuggestionLocation,
): Promise<CheckoutEvidence> {
  const key = JSON.stringify([
    workspacePath,
    focus,
    maintenanceTopic,
    location?.kind,
    location?.path,
  ]);
  const existing = checkoutReads.get(key);
  if (existing) return existing;
  const read = scanCheckout(workspacePath, focus, maintenanceTopic?.toLowerCase(), location);
  checkoutReads.set(key, read);
  const clear = () => {
    checkoutReads.delete(key);
  };
  read.then(clear, clear);
  return read;
}

async function scanCheckout(
  workspacePath: string,
  focus: string,
  maintenanceTopic?: string,
  location?: SuggestionLocation,
): Promise<CheckoutEvidence> {
  const directory = location?.kind === "directory" ? location.path : undefined;
  const filePath = directory ? undefined : location?.path;
  const [status, prefix, trackedEntries, latestCommit, head, indexedFiles] = await Promise.all([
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
    directory ? listWorkspaceFiles(workspacePath).catch(() => []) : [],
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
    ...new Set([...rankedChanges.filter(nextToEntry), ...newPaths, ...rankedChanges]),
  ].slice(0, maintenanceTopic === "structure" ? 3 : 2);
  const recentPaths = (latestCommit ?? "")
    .split("\0")
    .map(relative)
    .filter(
      (path) =>
        SOURCE_FILE.test(path) &&
        !changedFiles.some((changed) => changed.path === path && changed.status === "deleted"),
    );
  const focusedPath =
    filePath ??
    (focus &&
      [...currentPaths, ...entryCandidates, ...recentPaths].find(
        (path) => focus.includes(path) || focus.includes(posix.basename(path)),
      ));
  const directoryFiles = directory
    ? indexedFiles.filter((path) => path.startsWith(`${directory}/`))
    : [];
  const directorySample = directoryFiles
    .map((path) => ({
      path,
      rank: (SOURCE_FILE.test(path) ? 0 : 10) + path.split("/").length,
    }))
    .sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path))
    .slice(0, 3);
  const paths = new Map<string, EvidenceFile["source"]>();
  for (const { path } of directorySample) paths.set(path, "working-tree");
  if (filePath) paths.set(filePath, "working-tree");
  for (const path of entryPaths)
    if (!paths.has(path))
      paths.set(path, currentPaths.includes(path) ? "working-tree" : "entry-point");
  for (const path of changedPaths) paths.set(path, "working-tree");
  if (!changedPaths.length) {
    const path = recentPaths.find((candidate) => !paths.has(candidate));
    if (path) paths.set(path, "recent-commit");
  }
  if (focusedPath && !paths.has(focusedPath)) {
    paths.set(focusedPath, currentPaths.includes(focusedPath) ? "working-tree" : "recent-commit");
  }
  const files: EvidenceFile[] = (
    await Promise.all(
      [...paths].map(async ([path, source]) => {
        const preview = await readWorkspaceFile(workspacePath, path).catch(() => undefined);
        if (!preview || preview.binary || !preview.content.trim()) return undefined;
        const limit =
          source === "working-tree"
            ? path === focusedPath
              ? 1400
              : 850
            : path === focusedPath
              ? 1200
              : 650;
        const tests =
          preview.content.trim().length > limit
            ? [...preview.content.matchAll(TEST_DECLARATION)]
                .slice(-3)
                .map((match) => match.slice(1).find(Boolean))
                .join(", ")
            : "";
        const testExcerpt = tests
          ? `\n…\nTest declarations: ${projectTextExcerpt(tests, 165)}`
          : "";
        const excerptLimit = limit - testExcerpt.length;
        const excerpt =
          source === "working-tree"
            ? await workingTreeExcerpt(workspacePath, path, preview.content, excerptLimit)
            : sourceExcerpt(preview.content, excerptLimit);
        const lines =
          maintenanceTopic === "structure" && preview.content.length > limit
            ? preview.content.split("\n")
            : [];
        const declarations = lines.flatMap((line, index) => {
          const declaration = DECLARATION.exec(line);
          return declaration ? [`${index + 1}: ${declaration[1]} ${declaration[2]}`] : [];
        });
        const outline = declarations.length
          ? `\nSource outline (${lines.length}${preview.truncated ? "+" : ""} lines): ${projectTextExcerpt(declarations.join(", "), 1100)}`
          : "";
        return { path, excerpt: excerpt + testExcerpt + outline, source };
      }),
    )
  ).filter((file) => file !== undefined);
  if (maintenanceTopic === "dependencies") {
    const manifests = await Promise.all(
      DEPENDENCY_MANIFESTS.map(async (path) => {
        const preview = await readWorkspaceFile(workspacePath, path).catch(() => undefined);
        if (!preview || preview.binary || !preview.content.trim()) return undefined;
        return { path, excerpt: projectTextExcerpt(preview.content, 800) };
      }),
    );
    files.push(...manifests.filter((file) => file !== undefined).slice(0, 2));
  }
  if (!files.length) {
    const readme = await readWorkspaceFile(workspacePath, "README.md").catch(() => undefined);
    if (readme && !readme.binary && readme.content.trim()) {
      files.push({
        path: readme.path,
        excerpt: projectTextExcerpt(readme.content, 500),
        source: "documentation",
      });
    }
  }
  return {
    ...(head?.trim() ? { checkoutHead: head.trim() } : {}),
    ...(changedFiles.length ? { changedFiles: changedFiles.slice(0, 12) } : {}),
    ...(directoryFiles.length ? { directoryFiles: directoryFiles.slice(0, 24) } : {}),
    files,
  };
}
