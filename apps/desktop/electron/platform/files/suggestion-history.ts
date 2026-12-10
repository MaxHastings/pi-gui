import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sessionKey, type SessionRef } from "@pi-gui/session-driver";
import type {
  SuggestionHistoryEntry,
  SuggestionHistoryEvent,
} from "../../../contracts/suggestion-history";

export class SuggestionHistory {
  private readonly directory: string;
  private pendingWrite = Promise.resolve();

  constructor(userDataDir: string) {
    this.directory = join(userDataDir, "suggestion-history");
  }

  record(target: SessionRef, runIds: readonly string[], event: SuggestionHistoryEvent) {
    if (!runIds.length) return Promise.resolve();
    const at = new Date().toISOString();
    return this.enqueueWrite(() => this.append(target, runIds, event, at));
  }

  clearDrafts(target: SessionRef) {
    const at = new Date().toISOString();
    return this.enqueueWrite(async () => {
      const pending = this.draftRuns(await this.readEntries(target));
      if (pending.length) await this.append(target, pending, { type: "draft-cleared" }, at);
    });
  }

  private enqueueWrite(operation: () => Promise<void>) {
    const write = this.pendingWrite.then(operation);
    // A disk error must not block subsequent attempts.
    this.pendingWrite = write.catch(() => {});
    return write;
  }

  private async append(
    target: SessionRef,
    runIds: readonly string[],
    event: SuggestionHistoryEvent,
    at: string,
  ) {
    const lines = runIds.map((runId) => JSON.stringify({ ...event, runId, at })).join("\n");
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await appendFile(this.file(target), `\n${lines}\n`, { mode: 0o600 });
  }

  async read(target: SessionRef): Promise<readonly SuggestionHistoryEntry[]> {
    await this.pendingWrite;
    return this.readEntries(target);
  }

  private async readEntries(target: SessionRef): Promise<readonly SuggestionHistoryEntry[]> {
    const contents = await readFile(this.file(target), "utf8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    });
    return contents.split("\n").flatMap((line) => {
      if (!line) return [];
      try {
        const value = JSON.parse(line) as SuggestionHistoryEntry | null;
        return value && typeof value.runId === "string" && typeof value.at === "string"
          ? [value]
          : [];
      } catch {
        // An interrupted append can leave a partial line. Older entries remain readable.
        return [];
      }
    });
  }

  async pendingDrafts(target: SessionRef): Promise<readonly string[]> {
    return this.draftRuns(await this.read(target));
  }

  private draftRuns(entries: readonly SuggestionHistoryEntry[]): readonly string[] {
    const pending = new Set<string>();
    for (const entry of entries) {
      if (entry.type === "drafted" || entry.type === "queue-failed") pending.add(entry.runId);
      if (
        entry.type === "draft-cleared" ||
        entry.type === "queued" ||
        (entry.type === "sent" && entry.route === "draft")
      ) {
        pending.delete(entry.runId);
      }
    }
    return [...pending];
  }

  async queuedRuns(target: SessionRef, messageId: string): Promise<readonly string[]> {
    const runs = new Set<string>();
    for (const entry of await this.read(target)) {
      if ("messageId" in entry && entry.messageId === messageId) {
        if (entry.type === "queued") runs.add(entry.runId);
        else runs.delete(entry.runId);
      }
    }
    return [...runs];
  }

  private file(target: SessionRef): string {
    const key = createHash("sha256").update(sessionKey(target)).digest("hex");
    return join(this.directory, `${key}.jsonl`);
  }
}
