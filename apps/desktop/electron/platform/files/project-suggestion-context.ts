import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SessionTranscriptMessage } from "@pi-gui/session-driver";
import type {
  ProjectSuggestionContext,
  ProjectSuggestionSource,
} from "../../../contracts/code-suggestion";
import { readWorkspaceFile } from "./app-store-files";
import { isolatedGitEnvironment } from "./git-environment";

const git = promisify(execFile);
const SOURCE_FILE =
  /\.(?:c|cc|cpp|cs|go|h|hpp|java|js|jsx|kt|lua|php|py|rb|rs|sql|swift|ts|tsx|vue|zig)$/i;

function excerpt(text: string, limit: number) {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  // The end of a build report often contains caveats and checks that affect the next step.
  return `${trimmed.slice(0, Math.floor(limit / 2))}\n…\n${trimmed.slice(-Math.floor(limit / 2) + 3)}`;
}

export async function buildProjectSuggestionContext(
  workspacePath: string,
  source: ProjectSuggestionSource,
  projectGoal: string,
  messages: readonly SessionTranscriptMessage[],
  activeAssistantId?: string,
  isRunning = false,
  queued: readonly string[] = [],
): Promise<ProjectSuggestionContext> {
  const recentReply = messages
    .filter(
      (message) =>
        message.role === "assistant" && message.id !== activeAssistantId && message.text.trim(),
    )
    .at(-1);
  const replyIndex = recentReply ? messages.lastIndexOf(recentReply) : -1;
  const inProgressRequest = isRunning
    ? messages
        .slice(replyIndex + 1)
        .filter((message) => message.role === "user" && message.text.trim())
        .at(-1)
    : undefined;
  const before = recentReply ? messages.slice(0, replyIndex) : messages;
  const recentRequest = before
    .filter((message) => message.role === "user" && message.text.trim())
    .at(-1);
  const latestPaths = await git("git", ["log", "-1", "--format=", "--name-only", "-z", "--", "."], {
    cwd: workspacePath,
    env: isolatedGitEnvironment(),
    timeout: 2_000,
    maxBuffer: 32_768,
  }).then(
    ({ stdout }) =>
      stdout
        .split("\0")
        .filter((path) => SOURCE_FILE.test(path))
        .slice(0, 2),
    () => [],
  );
  const files = await Promise.all(
    ["README.md", ...new Set(latestPaths)].map((path) =>
      readWorkspaceFile(workspacePath, path).then(
        ({ content, binary }) =>
          !binary && content.trim()
            ? { path, excerpt: excerpt(content, path === "README.md" ? 900 : 550) }
            : undefined,
        () => undefined,
      ),
    ),
  );
  return {
    ...source,
    ...(projectGoal ? { projectGoal } : {}),
    ...(recentRequest ? { recentRequest: excerpt(recentRequest.text, 700) } : {}),
    ...(recentReply ? { recentReply: excerpt(recentReply.text, 1_400) } : {}),
    ...(inProgressRequest ? { inProgressRequest: excerpt(inProgressRequest.text, 700) } : {}),
    ...(queued.length
      ? { queuedRequests: queued.slice(0, 5).map((text) => excerpt(text, 320)) }
      : {}),
    files: files.filter((file) => file !== undefined),
  };
}
