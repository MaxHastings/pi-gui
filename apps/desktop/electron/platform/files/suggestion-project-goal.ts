import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isMissingFileError } from "@pi-gui/catalogs/node";
import { writeFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import {
  MAX_PROJECT_GOAL_LENGTH,
  type SuggestionProjectGoal,
} from "../../../contracts/code-suggestion";

const pendingSaves = new Set<string>();

async function goalPath(dataDir: string, workspacePath: string): Promise<string> {
  const project = await realpath(workspacePath);
  const key = createHash("sha256").update(project).digest("hex");
  return join(dataDir, "project-directions", `${key}.json`);
}

async function readGoal(filePath: string): Promise<SuggestionProjectGoal> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) content = "";
    else throw error;
  }
  let text = "";
  if (content) {
    const parsed: unknown = JSON.parse(content);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("text" in parsed) ||
      typeof parsed.text !== "string" ||
      parsed.text.length > MAX_PROJECT_GOAL_LENGTH
    )
      throw new Error("Saved project direction is invalid.");
    text = parsed.text;
  }
  return { text, revision: createHash("sha256").update(content).digest("hex") };
}

export async function readSuggestionProjectGoal(dataDir: string, workspacePath: string) {
  return readGoal(await goalPath(dataDir, workspacePath));
}

export async function saveSuggestionProjectGoal(
  dataDir: string,
  workspacePath: string,
  text: string,
  revision: string,
): Promise<SuggestionProjectGoal> {
  const goal = text.replace(/\s+/g, " ").trim();
  if (goal.length > MAX_PROJECT_GOAL_LENGTH) throw new Error("Enter a short project direction.");
  const filePath = await goalPath(dataDir, workspacePath);
  if (pendingSaves.has(filePath)) throw new Error("A project direction save is in progress.");
  pendingSaves.add(filePath);
  try {
    const current = await readGoal(filePath);
    if (revision !== current.revision) {
      throw new Error(
        "Project direction changed. Close and reopen the editor to load the latest direction.",
      );
    }
    if (goal === current.text) return current;
    await mkdir(join(dataDir, "project-directions"), { recursive: true });
    await writeFileAtomic(filePath, JSON.stringify({ text: goal }), {
      beforeReplace: async () => {
        if ((await readGoal(filePath)).revision !== revision) {
          throw new Error(
            "Project direction changed. Close and reopen the editor to load the latest direction.",
          );
        }
      },
    });
    return readGoal(filePath);
  } finally {
    pendingSaves.delete(filePath);
  }
}
