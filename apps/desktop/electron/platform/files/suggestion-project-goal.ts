import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isMissingFileError } from "@pi-gui/catalogs/node";
import { writeFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import {
  MAX_PROJECT_GOAL_LENGTH,
  type SuggestionProjectGoal,
} from "../../../contracts/code-suggestion";

const HEADING = "## Product direction";
const MAX_FILE_BYTES = 256 * 1024;
const pendingSaves = new Set<string>();

interface GoalSection {
  readonly headingIndex: number;
  readonly start: number;
  readonly end: number;
}

export async function readSuggestionProjectGoal(
  workspacePath: string,
): Promise<SuggestionProjectGoal> {
  const filePath = join(await realpath(workspacePath), "AGENTS.md");
  const { content } = await readProjectFile(filePath);
  return extractGoal(content);
}

export async function saveSuggestionProjectGoal(
  workspacePath: string,
  text: string,
  revision: string,
): Promise<SuggestionProjectGoal> {
  const goal = text.replace(/\s+/g, " ").trim();
  if (goal.length > MAX_PROJECT_GOAL_LENGTH || /^(?:#|<|`{3}|~{3})/.test(goal)) {
    throw new Error("Enter a short project goal as plain text.");
  }

  const filePath = join(await realpath(workspacePath), "AGENTS.md");
  if (pendingSaves.has(filePath)) throw new Error("A project goal save is in progress.");
  pendingSaves.add(filePath);
  try {
    const { content, mode } = await readProjectFile(filePath);
    const current = extractGoal(content);
    if (revision !== current.revision) {
      throw new Error("AGENTS.md changed. Close and reopen the editor to load the latest goal.");
    }
    if (goal === current.text) return current;
    const updated = updateGoal(content, goal);
    await writeFileAtomic(filePath, updated, {
      ...(mode === undefined ? {} : { mode }),
      beforeReplace: async () => {
        const latest = await readProjectFile(filePath);
        if (latest.content !== content) {
          throw new Error(
            "AGENTS.md changed. Close and reopen the editor to load the latest goal.",
          );
        }
      },
    });
    return extractGoal(updated);
  } finally {
    pendingSaves.delete(filePath);
  }
}

async function readProjectFile(
  filePath: string,
): Promise<{ readonly content: string; readonly mode?: number }> {
  try {
    const stat = await lstat(filePath);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
      throw new Error("AGENTS.md must be a regular text file under 256 KB.");
    }
    const handle = await open(
      filePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const current = await handle.stat();
      if (!current.isFile() || current.size > MAX_FILE_BYTES) {
        throw new Error("AGENTS.md must be a regular text file under 256 KB.");
      }
      const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead > MAX_FILE_BYTES) throw new Error("AGENTS.md must be under 256 KB.");
      const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, bytesRead),
      );
      if (content.includes("\0")) throw new Error("AGENTS.md must be a text file.");
      return { content, mode: current.mode & 0o777 };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (isMissingFileError(error)) return { content: "" };
    throw error;
  }
}

function extractGoal(content: string): SuggestionProjectGoal {
  const lines = content.split(/(?<=\n)/);
  const section = findGoalSection(lines);
  const text = section
    ? lines.slice(section.start, section.end).join(" ").replace(/\s+/g, " ").trim()
    : "";
  return {
    text: text.slice(0, MAX_PROJECT_GOAL_LENGTH),
    revision: createHash("sha256").update(content).digest("hex"),
  };
}

function updateGoal(content: string, goal: string): string {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/(?<=\n)/);
  const section = findGoalSection(lines);
  if (!section) {
    const gap =
      !content || content.endsWith(eol + eol) ? "" : content.endsWith(eol) ? eol : eol + eol;
    return content + gap + HEADING + eol + eol + goal + eol;
  }

  if (section.start === section.end) {
    if (!goal) return content;
    const index = section.headingIndex + 1;
    const heading = lines[section.headingIndex];
    if (heading && !heading.endsWith("\n")) lines[section.headingIndex] = heading + eol;
    const trailingGap = lines[index]?.trim() ? eol : "";
    lines.splice(index, 0, eol + goal + eol + trailingGap);
  } else {
    const ending = /\r?\n$/.exec(lines[section.end - 1] ?? "")?.[0] ?? "";
    lines.splice(section.start, section.end - section.start, ...(goal ? [goal + ending] : []));
  }
  return lines.join("");
}

/** Find the first paragraph beneath the dedicated heading, ignoring fenced examples. */
function findGoalSection(lines: readonly string[]): GoalSection | undefined {
  let fence: string | undefined;
  let comment = false;
  for (const [headingIndex, line] of lines.entries()) {
    const trimmed = line.trimEnd();
    if (comment) {
      comment = !trimmed.includes("-->");
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (marker?.[1]) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2]) fence = undefined;
      continue;
    }
    if (fence) continue;
    if (trimmed.trimStart().startsWith("<!--")) {
      comment = !trimmed.includes("-->");
      continue;
    }
    if (/^ {4}|^\t/.test(trimmed) || trimmed.trimStart() !== HEADING) continue;
    let start = headingIndex + 1;
    while (start < lines.length && !lines[start]?.trim()) start += 1;
    let end = start;
    while (
      end < lines.length &&
      lines[end]?.trim() &&
      !/^\s*(?:#{1,6}(?:\s|$)|<!--|`{3,}|~{3,})/.test(lines[end] ?? "")
    )
      end += 1;
    return { headingIndex, start, end };
  }
}
