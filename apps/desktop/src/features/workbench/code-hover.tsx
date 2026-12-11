import { useEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent } from "react";
import {
  rustCodeOnly,
  rustStructName,
  type FindRustReferences,
  type RustLookupKind,
  type RustReference,
  type RustReferenceResult,
} from "../../../contracts/rust-references";
import {
  WORKFLOW_ACTIONS,
  type CodeSuggestionRequest,
  type WorkflowIntent,
} from "../../../contracts/code-suggestion";
import { HighlightedLine } from "../../ui/highlighted-line";
import { extensionToLanguage } from "../../ui/syntax-highlight";
import { readSelectedCode } from "./code-selection";
import { fileNameFromPath } from "./file-workbench-state";

export interface CodeHoverTarget {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
  readonly kind: RustLookupKind | "code";
  readonly selection?: CodeSuggestionRequest["selection"];
}

interface PointerPosition {
  readonly x: number;
  readonly y: number;
}

interface Hover {
  readonly symbol: CodeHoverTarget;
  readonly left: number;
  readonly width: number;
  readonly top?: number;
  readonly bottom?: number;
}

const DWELL_MS = 400;
const LEAVE_MS = 220;
const CARD_WIDTH = 340;
const MIN_CARD_WIDTH = 300;
const CARD_HEIGHT = 300;

export function useCodeHover(path: string, content: string, findReferences: FindRustReferences) {
  const isRust = path.endsWith(".rs");
  const codeLines = useMemo(
    () => (isRust ? rustCodeOnly(content) : content).split("\n"),
    [content, isRust],
  );
  const lines = useMemo(() => content.split("\n"), [content]);
  const declarations = useMemo(
    () => (isRust ? rustStructLines(codeLines) : new Map<number, CodeHoverTarget>()),
    [codeLines, isRust],
  );
  const [hover, setHover] = useState<Hover | null>(null);
  const [response, setResponse] = useState<{
    readonly target: Hover;
    readonly result?: RustReferenceResult;
    readonly failed?: boolean;
  }>();
  const sourceRef = useRef<HTMLPreElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  const pointerOrigin = useRef<PointerPosition | undefined>(undefined);

  useEffect(() => {
    if (!hover) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const { kind, name } = hover.symbol;
      setResponse({ target: hover });
      if (kind === "code") return;
      void findReferences(path, name, kind).then(
        (result) => {
          if (!cancelled) setResponse({ target: hover, result });
        },
        () => {
          if (!cancelled) setResponse({ target: hover, failed: true });
        },
      );
    }, DWELL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [findReferences, hover, path]);

  useEffect(() => {
    const scroll = sourceRef.current?.closest(".file-editor__body");
    function dismiss() {
      setHover(null);
    }
    scroll?.addEventListener("scroll", dismiss);
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") dismiss();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      scroll?.removeEventListener("scroll", dismiss);
      window.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(leaveTimer.current);
    };
  }, []);

  function dismiss() {
    cancelLeave();
    setHover(null);
  }
  function leave() {
    if (!hover || leaveTimer.current !== undefined) return;
    leaveTimer.current = window.setTimeout(() => {
      leaveTimer.current = undefined;
      setHover(null);
    }, LEAVE_MS);
  }

  function cancelLeave() {
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = undefined;
  }

  function enter(target: EventTarget, pointer?: PointerPosition) {
    if (
      pointer &&
      hover &&
      response?.target === hover &&
      isOnPathToCard(pointerOrigin.current, cardRef.current, hover.top !== undefined, pointer)
    ) {
      cancelLeave();
      return;
    }
    const row = target instanceof Element ? target.closest<HTMLElement>("[data-line]") : null;
    const editor = sourceRef.current?.closest(".file-editor__body");
    if (!row || !editor) {
      leave();
      return;
    }
    const line = Number(row.dataset.line);
    const declaration = declarations.get(line);
    const codeLine = codeLines[line - 1] ?? "";
    const identifier = pointer && identifierAtPointer(row, codeLine, pointer);
    const symbol =
      isRust && identifier && /^[A-Z]/.test(identifier) && identifier !== declaration?.name
        ? { name: identifier, line, endLine: line, kind: "definitions" as const }
        : (declaration ??
          (/[^\s{}()[\];,]/u.test(codeLine)
            ? { name: identifier ?? "", line, endLine: line, kind: "code" as const }
            : undefined));
    if (!symbol) {
      leave();
      return;
    }
    cancelLeave();
    if (
      hover?.symbol.name === symbol.name &&
      hover.symbol.line === symbol.line &&
      hover.symbol.kind === symbol.kind
    ) {
      if (pointer) pointerOrigin.current = pointer;
      return;
    }
    const next = placeCodeCard(sourceRef.current, editor, row, symbol, pointer);
    if (next) {
      pointerOrigin.current = pointer;
      setHover(next);
    }
  }

  function onPointerMove(event: PointerEvent<HTMLPreElement>) {
    if (
      event.pointerType === "mouse" &&
      !event.buttons &&
      window.getSelection()?.isCollapsed !== false
    )
      enter(event.target, { x: event.clientX, y: event.clientY });
  }

  function onSelection() {
    const source = sourceRef.current;
    const selected = source && readSelectedCode(source, lines);
    const row = selected && source?.querySelector<HTMLElement>(`[data-line="${selected.line}"]`);
    if (!selected || !row) return;
    showActions(selected, row);
  }

  function showActions(symbol: CodeHoverTarget, row: HTMLElement) {
    const source = sourceRef.current;
    const editor = source?.closest(".file-editor__body");
    if (!editor) return;
    cancelLeave();
    const next = placeCodeCard(source, editor, row, symbol);
    if (next) {
      setHover(next);
      setResponse({ target: next });
    }
  }

  function onFocus(event: FocusEvent<HTMLPreElement>) {
    enter(event.target);
  }

  return {
    sourceRef,
    cardRef,
    declarations,
    hovered: hover?.symbol,
    popup: hover && response?.target === hover ? { ...hover, ...response } : null,
    dismiss,
    leave,
    cancelLeave,
    onPointerMove,
    onSelection,
    showActions,
    onFocus,
  };
}

function placeCodeCard(
  source: HTMLPreElement | null,
  editor: Element,
  row: HTMLElement,
  symbol: CodeHoverTarget,
  pointer?: PointerPosition,
): Hover | undefined {
  const bounds = editor.getBoundingClientRect();
  // Keep short declarations visible as a unit. For larger blocks, stay near the hovered row.
  const spanIsSmall = symbol.endLine - symbol.line < 5;
  const first = spanIsSmall ? source?.querySelector(`[data-line="${symbol.line}"]`) : row;
  const last = spanIsSmall ? source?.querySelector(`[data-line="${symbol.endLine}"]`) : row;
  const start = Math.max(
    bounds.top,
    Math.min(bounds.bottom, (first ?? row).getBoundingClientRect().top),
  );
  const end = Math.max(
    bounds.top,
    Math.min(bounds.bottom, (last ?? row).getBoundingClientRect().bottom),
  );
  const width = Math.min(
    CARD_WIDTH,
    Math.max(MIN_CARD_WIDTH, bounds.width - 16),
    window.innerWidth - 16,
  );
  if (width <= 0) return undefined;
  const left = Math.max(8, Math.min(pointer?.x ?? bounds.left + 8, bounds.right - width - 8));
  const fitsBelow = bounds.bottom - end >= CARD_HEIGHT || bounds.bottom - end >= start - bounds.top;
  return {
    symbol,
    left,
    width,
    ...(fitsBelow ? { top: end + 5 } : { bottom: window.innerHeight - start + 5 }),
  };
}

export function suggestionSource(
  path: string,
  lines: readonly string[],
  symbol: CodeHoverTarget,
): Omit<CodeSuggestionRequest, "workspaceId"> {
  return {
    path,
    line: symbol.line,
    endLine: symbol.endLine,
    codeLine: lines[symbol.line - 1] ?? "",
    ...(symbol.name ? { symbol: symbol.name } : {}),
    ...(symbol.selection ? { selection: symbol.selection } : {}),
  };
}

export function CodeHoverCard({
  hover,
  openReference,
  path,
  lines,
  onSuggest,
}: {
  readonly hover: ReturnType<typeof useCodeHover>;
  readonly openReference: (reference: RustReference) => void;
  readonly path: string;
  readonly lines: readonly string[];
  readonly onSuggest: (
    source: Omit<CodeSuggestionRequest, "workspaceId">,
    intent: WorkflowIntent,
  ) => void;
}) {
  const popup = hover.popup;
  if (!popup) return null;
  const { symbol, left, top, bottom, width, result, failed } = popup;
  const codeLine = lines[symbol.line - 1] ?? "";
  const codePreview = (
    symbol.selection
      ? codeLine.slice(
          symbol.selection.startColumn,
          symbol.line === symbol.endLine ? symbol.selection.endColumn : undefined,
        )
      : codeLine
  )
    .trim()
    .slice(0, 160);
  const language = extensionToLanguage(path);
  const showReferences = symbol.kind === "references" || Boolean(result?.matches.length);

  return (
    <aside
      ref={hover.cardRef}
      className="file-reference-card"
      aria-label={
        symbol.kind === "code"
          ? "Code actions"
          : `Rust ${symbol.kind === "definitions" ? "definitions" : "matches"} for ${symbol.name}`
      }
      style={{
        left,
        top,
        bottom,
        width,
        maxHeight: Math.min(
          CARD_HEIGHT,
          top === undefined ? window.innerHeight - (bottom ?? 0) - 8 : window.innerHeight - top - 8,
        ),
      }}
      onPointerEnter={hover.cancelLeave}
      onPointerLeave={() => {
        if (!hover.cardRef.current?.contains(document.activeElement)) hover.leave();
      }}
      onFocus={hover.cancelLeave}
      onBlur={(event) => {
        const card = event.currentTarget;
        if (!card.contains(event.relatedTarget) && !card.matches(":hover")) hover.leave();
      }}
    >
      <header className="file-reference-card__header">
        <code className="file-reference-card__source">
          {language ? <HighlightedLine content={codePreview} language={language} /> : codePreview}
        </code>
      </header>
      <div className="file-reference-card__actions">
        {WORKFLOW_ACTIONS.map(({ intent, label }) => (
          <button
            key={intent}
            type="button"
            className="file-reference-card__action"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              hover.dismiss();
              onSuggest(suggestionSource(path, lines, symbol), intent);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {showReferences ? (
        <section className="file-reference-card__references">
          <div className="file-reference-card__references-label">
            {symbol.kind === "definitions" ? "Struct declarations" : "Matches in other Rust files"}
          </div>
          {failed ? <p role="status">Couldn’t look up matches.</p> : null}
          {!result && !failed ? <p role="status">Looking up matches…</p> : null}
          {result && !result.matches.length ? <p>No matches found.</p> : null}
          {result?.matches.map((reference) => (
            <button
              key={`${reference.path}:${reference.line}`}
              type="button"
              className="file-reference-card__match"
              onClick={() => {
                hover.dismiss();
                openReference(reference);
              }}
            >
              <span title={reference.path}>
                {fileNameFromPath(reference.path)}:{reference.line}
              </span>
              <code title={reference.snippet}>{reference.snippet}</code>
            </button>
          ))}
          {result?.limited ? <p>Showing a limited search.</p> : null}
        </section>
      ) : null}
    </aside>
  );
}

/** Keep the active code target while the pointer crosses intervening rows toward the card. */
function isOnPathToCard(
  origin: PointerPosition | undefined,
  card: HTMLElement | null,
  cardBelow: boolean,
  pointer: PointerPosition,
): boolean {
  if (!origin || !card) return false;
  const bounds = card.getBoundingClientRect();
  const edge = cardBelow ? bounds.top : bounds.bottom;
  if (edge === origin.y) return false;

  const progress = (pointer.y - origin.y) / (edge - origin.y);
  if (progress <= 0 || progress > 1) return false;
  const left = origin.x + (bounds.left - origin.x) * progress;
  const right = origin.x + (bounds.right - origin.x) * progress;
  return pointer.x >= left - 8 && pointer.x <= right + 8;
}

function identifierAtPointer(
  row: HTMLElement,
  line: string,
  pointer: PointerPosition,
): string | undefined {
  const caret = document.caretRangeFromPoint(pointer.x, pointer.y);
  if (!caret || !row.contains(caret.startContainer)) return;
  const range = document.createRange();
  range.selectNodeContents(row);
  range.setEnd(caret.startContainer, caret.startOffset);
  const offset = range.toString().length;
  for (const token of line.matchAll(
    /(?<![\p{ID_Continue}])[$_\p{ID_Start}][$\p{ID_Continue}]{0,127}(?![\p{ID_Continue}])/gu,
  )) {
    if (offset >= token.index && offset <= token.index + token[0].length) return token[0];
  }
}

function rustStructLines(lines: readonly string[]): ReadonlyMap<number, CodeHoverTarget> {
  const declarations = new Map<number, CodeHoverTarget>();
  let current: Pick<CodeHoverTarget, "name" | "line"> | undefined;
  let depth = 0;
  for (const [index, line] of lines.entries()) {
    if (!current && line.includes("{")) {
      const name = rustStructName(line);
      if (name) current = { name, line: index + 1 };
    }
    if (!current) continue;
    for (const brace of line.matchAll(/[{}]/g)) depth += brace[0] === "{" ? 1 : -1;
    if (depth <= 0) {
      const declaration = { ...current, endLine: index + 1, kind: "references" as const };
      for (let number = declaration.line; number <= declaration.endLine; number += 1)
        declarations.set(number, declaration);
      current = undefined;
      depth = 0;
    }
  }
  return declarations;
}
