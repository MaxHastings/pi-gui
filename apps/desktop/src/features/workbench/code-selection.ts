import type { CodeHoverTarget } from "./code-hover";

export function sourceLineFromNode(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest<HTMLElement>("[data-line]") ?? null;
}

export function readSelectedCode(
  source: HTMLPreElement,
  lines: readonly string[],
): CodeHoverTarget | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  if (!source.contains(range.startContainer) || !source.contains(range.endContainer))
    return undefined;

  const start = sourceBoundary(source, range.startContainer, range.startOffset, false);
  const end = sourceBoundary(source, range.endContainer, range.endOffset, true);
  if (!start || !end) return undefined;
  const line = start.line;
  // A selection ending at the beginning of the next line excludes that line.
  const endLine = end.line > line && end.column === 0 ? end.line - 1 : end.line;
  const startColumn = Math.min(start.column, lines[line - 1]?.length ?? 0);
  const endColumn = Math.min(
    endLine === end.line ? end.column : Infinity,
    lines[endLine - 1]?.length ?? 0,
  );
  if (endLine === line && endColumn <= startColumn) return undefined;

  return { kind: "code", name: "", line, endLine, selection: { startColumn, endColumn } };
}

function sourceBoundary(
  source: HTMLPreElement,
  node: Node,
  offset: number,
  end: boolean,
): { line: number; column: number } | undefined {
  if (node === source) {
    const row = source.children.item(end ? offset - 1 : offset);
    if (!(row instanceof HTMLElement) || !row.dataset.line) return undefined;
    return { line: Number(row.dataset.line), column: end ? (row.textContent?.length ?? 0) : 0 };
  }

  const row = sourceLineFromNode(node);
  if (!row?.dataset.line || !source.contains(row)) return undefined;
  const prefix = document.createRange();
  prefix.selectNodeContents(row);
  prefix.setEnd(node, offset);
  return { line: Number(row.dataset.line), column: prefix.toString().length };
}
