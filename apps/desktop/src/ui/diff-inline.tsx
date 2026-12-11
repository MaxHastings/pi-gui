import { useMemo } from "react";
import { HighlightedLine } from "./highlighted-line";
import { MAX_HIGHLIGHTED_LINES } from "./syntax-highlight";

interface DiffLine {
  readonly type: "added" | "removed" | "context" | "header" | "unmodified";
  readonly content: string;
  readonly lineNumber?: number;
}

export function InlineDiff({
  diff,
  language,
  unmodifiedGaps = false,
  showChangeMarkers = false,
}: {
  readonly diff: string;
  readonly language?: string;
  readonly showChangeMarkers?: boolean;
  /** Replace hunk headers with "N unmodified lines" rows for the new-file lines they skip. */
  readonly unmodifiedGaps?: boolean;
}) {
  const lines = useMemo(() => parseDiff(diff, unmodifiedGaps), [diff, unmodifiedGaps]);
  return <DiffLines lines={lines} language={language} showChangeMarkers={showChangeMarkers} />;
}

export function InlineWrite({
  content,
  language,
}: {
  readonly content: string;
  readonly language?: string;
}) {
  const lines = useMemo(
    () =>
      content
        .replace(/\r\n/g, "\n")
        .replace(/\n$/, "")
        .split("\n")
        .map((line, index): DiffLine => ({ type: "added", content: line, lineNumber: index + 1 })),
    [content],
  );

  if (!content) return <div className="diff-inline">Empty file</div>;
  return <DiffLines lines={lines} language={language} showChangeMarkers />;
}

function DiffLines({
  lines,
  language,
  showChangeMarkers,
}: {
  readonly lines: readonly DiffLine[];
  readonly language?: string;
  readonly showChangeMarkers: boolean;
}) {
  const highlightActive = language !== undefined && lines.length <= MAX_HIGHLIGHTED_LINES;

  if (lines.length === 0) {
    return null;
  }

  return (
    <pre className="diff-inline" data-language={highlightActive ? language : undefined}>
      {lines.map((line, index) => (
        <div className={`diff-line diff-line--${line.type}`} key={index}>
          {line.lineNumber !== undefined ? (
            <span className="diff-line__number">{line.lineNumber}</span>
          ) : (
            <span className="diff-line__number" />
          )}
          {showChangeMarkers && (
            <span className="diff-line__marker" aria-hidden="true">
              {line.type === "added" ? "+" : line.type === "removed" ? "−" : ""}
            </span>
          )}
          <span className="diff-line__content">
            {highlightActive && line.type !== "header" && line.type !== "unmodified" ? (
              <HighlightedLine content={line.content} language={language!} />
            ) : (
              line.content
            )}
          </span>
        </div>
      ))}
    </pre>
  );
}

function parseDiff(diff: string, unmodifiedGaps: boolean): DiffLine[] {
  const lines = diff.split("\n");
  // A patch ends with a newline; that final empty piece is not a blank context line.
  if (lines.at(-1) === "") lines.pop();
  const result: DiffLine[] = [];
  let lineNumber: number | undefined;
  // The next new-file line not yet shown, so a hunk header can count the lines it skips.
  let nextUnshown = 1;
  // File headers only come before a file's first hunk; inside one, "---" is a removed "--" line.
  let inHunk = false;

  for (const line of lines) {
    if (line.startsWith("diff ")) {
      inHunk = false;
      continue;
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
      lineNumber = match ? Number(match[1]) : undefined;
      if (!unmodifiedGaps || lineNumber === undefined) {
        result.push({ type: "header", content: line });
        continue;
      }
      // A hunk that only deletes reports the line before it, so it skips one line fewer.
      const deletesOnly = /^@@ -\d+(?:,\d+)? \+\d+,0 /.test(line);
      const skipped = lineNumber + (deletesOnly ? 1 : 0) - nextUnshown;
      if (skipped > 0)
        result.push({
          type: "unmodified",
          content: `${skipped} unmodified ${skipped === 1 ? "line" : "lines"}`,
        });
      if (deletesOnly) lineNumber += 1;
      nextUnshown = lineNumber;
      continue;
    }
    if (!inHunk && (line.startsWith("---") || line.startsWith("+++"))) {
      continue;
    }
    if (line.startsWith("+")) {
      result.push({ type: "added", content: line.slice(1), lineNumber });
      if (lineNumber !== undefined) nextUnshown = ++lineNumber;
    } else if (line.startsWith("-")) {
      result.push({ type: "removed", content: line.slice(1) });
    } else if (line.startsWith(" ") || line === "") {
      result.push({ type: "context", content: line.slice(1), lineNumber });
      if (lineNumber !== undefined) nextUnshown = ++lineNumber;
    }
  }

  return result;
}

export function inlineDiffStats(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const { type } of parseDiff(diff, false)) {
    if (type === "added") added++;
    if (type === "removed") removed++;
  }
  return { added, removed };
}

function unifiedPatch(value: unknown): string | undefined {
  if (typeof value === "string" && /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(value))
    return value.replace(/\r\n/g, "\n");
}

export function extractDiffFromOutput(
  output: unknown,
  toolName: string,
  acceptText: boolean,
): string | undefined {
  if (typeof output === "string") return acceptText ? unifiedPatch(output) : undefined;
  if (!isObj(output)) return undefined;
  const details = isObj(output.details) ? output.details : undefined;
  const patch =
    unifiedPatch(details?.patch) ??
    unifiedPatch(output.patch) ??
    unifiedPatch(details?.diff) ??
    unifiedPatch(output.diff);
  if (patch) return patch;

  // Older hashline results carry a signed display diff with short line hashes.
  const diff = details?.diff ?? output.diff;
  if (
    typeof diff === "string" &&
    /^(?:replace|insert)$/i.test(toolName) &&
    /^[+-](?:[0-9a-z]{3}| {3})│/im.test(diff)
  ) {
    return diff.replace(/^([ +\-])(?:[0-9a-z]{3}| {3})│/gim, "$1").replace(/^ \.\.\.$/gm, "@@ …");
  }
  if (acceptText && typeof diff === "string" && /^[+-](?![+-]{2} )/m.test(diff)) {
    const numbered =
      toolName.toLowerCase() === "edit" &&
      /^[+-] *\d+ /m.test(diff) &&
      diff.split("\n").every((line) => !line || /^[ +\-] *(?:\d+ |\.\.\.$)/.test(line));
    return numbered
      ? diff.replace(/^([ +\-]) *\d+ /gm, "$1").replace(/^ +\.\.\.$/gm, "@@ …")
      : diff;
  }
  if (acceptText && Array.isArray(output.content)) {
    for (const part of output.content) {
      const patch = isObj(part) && part.type === "text" ? unifiedPatch(part.text) : undefined;
      if (patch) return patch;
    }
  }
  return undefined;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
