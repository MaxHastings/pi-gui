import { lstat } from "node:fs/promises";
import path from "node:path";
import {
  rustCodeOnly,
  rustStructName,
  type RustLookupKind,
  type RustReference,
  type RustReferenceResult,
} from "../../../contracts/rust-references";
import { listWorkspaceFiles, readWorkspaceFile } from "./app-store-files";

const MAX_FILES = 400;
const MAX_MATCHES = 8;
const PARALLEL_READS = 8;

export async function findRustReferences(
  workspacePath: string,
  sourcePath: string,
  symbol: string,
  kind: RustLookupKind = "references",
): Promise<RustReferenceResult> {
  if (!/^[A-Z][A-Za-z0-9_]{0,127}$/.test(symbol) || !sourcePath.endsWith(".rs")) {
    return { matches: [], limited: false };
  }
  const rustFiles = (await listWorkspaceFiles(workspacePath)).filter(
    (file) =>
      (kind === "definitions" || file !== sourcePath) &&
      file.endsWith(".rs") &&
      !file.split("/").includes("target"),
  );
  const matches: RustReference[] = [];
  let limited = rustFiles.length > MAX_FILES;
  const identifier = new RegExp(`(?<![\\p{ID_Continue}])${symbol}(?![\\p{ID_Continue}])`, "u");
  const files = rustFiles.slice(0, MAX_FILES);
  for (let start = 0; start < files.length; start += PARALLEL_READS) {
    const previews = await Promise.allSettled(
      files.slice(start, start + PARALLEL_READS).map(async (file) => {
        const info = await lstat(path.join(workspacePath, file));
        return info.isFile() ? readWorkspaceFile(workspacePath, file) : null;
      }),
    );
    for (const result of previews) {
      if (result.status === "rejected" || !result.value) continue;
      const preview = result.value;
      if (preview.binary) continue;
      limited ||= preview.truncated;
      const code = rustCodeOnly(preview.content).split("\n");
      const lines = preview.content.split("\n");
      for (let index = 0; index < code.length; index += 1) {
        const line = code[index] ?? "";
        const found =
          kind === "definitions" ? rustStructName(line) === symbol : identifier.test(line);
        if (!found) continue;
        if (matches.length === MAX_MATCHES) return { matches, limited: true };
        matches.push({
          path: preview.path,
          line: index + 1,
          snippet: (lines[index] ?? "").trim().slice(0, 300),
        });
      }
    }
  }
  return { matches, limited };
}
