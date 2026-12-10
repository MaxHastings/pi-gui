import {
  useEffect,
  useMemo,
  useImperativeHandle,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  rustCodeOnly,
  rustStructName,
  type FindRustReferences,
  type RustLookupKind,
  type RustReference,
  type RustReferenceResult,
} from "../../../contracts/rust-references";
import type {
  CodeSuggestionRequest,
  CodeSuggestionPlanRequest,
  CodeSuggestionResult,
  CodeSuggestionScope,
  GetCodeSuggestion,
} from "../../../contracts/code-suggestion";
import { HighlightedLine } from "../../ui/highlighted-line";
import { extensionToLanguage } from "../../ui/syntax-highlight";
import { SuggestionWorkflow, type SuggestionActions } from "./suggestion-workflow";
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
  readonly pinned?: true;
}

const SUGGESTION_SCOPE_LABELS: Readonly<Record<CodeSuggestionScope, string>> = {
  small: "Small",
  medium: "Medium",
  big: "Big",
};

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
    if (!hover || hover.pinned) return;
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
    if (!hover || hover.pinned || leaveTimer.current !== undefined) return;
    leaveTimer.current = window.setTimeout(() => {
      leaveTimer.current = undefined;
      setHover(null);
    }, LEAVE_MS);
  }

  function cancelLeave() {
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = undefined;
  }

  useEffect(() => {
    if (!hover?.pinned) return;
    function handleOutsidePointer(event: globalThis.PointerEvent) {
      if (event.target instanceof Node && !cardRef.current?.contains(event.target)) {
        setHover(null);
      }
    }
    document.addEventListener("pointerdown", handleOutsidePointer);
    return () => document.removeEventListener("pointerdown", handleOutsidePointer);
  }, [hover?.pinned]);

  function enter(target: EventTarget, pointer?: PointerPosition) {
    if (hover?.pinned) return;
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
    const usage =
      isRust && pointer ? rustSymbolAtPointer(row, codeLines[line - 1] ?? "", pointer) : undefined;
    const symbol =
      usage && usage !== declaration?.name
        ? { name: usage, line, endLine: line, kind: "definitions" as const }
        : (declaration ??
          (/[^\s{}()[\];,]/u.test(codeLines[line - 1] ?? "")
            ? { name: "", line, endLine: line, kind: "code" as const }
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

  function keepOpen() {
    if (!hover || hover.pinned || response?.target !== hover) return;
    cancelLeave();
    const pinned: Hover = { ...hover, pinned: true };
    setHover(pinned);
    setResponse({ ...response, target: pinned });
  }

  function pinSuggestion(row: HTMLElement, symbol: CodeHoverTarget): boolean {
    const source = sourceRef.current;
    const editor = source?.closest(".file-editor__body");
    if (!source || !editor) return false;
    const placement = placeCodeCard(source, editor, row, symbol);
    if (!placement) return false;
    cancelLeave();
    const pinned: Hover = { ...placement, pinned: true };
    setHover(pinned);
    setResponse({ target: pinned });
    return true;
  }

  function onPointerMove(event: PointerEvent<HTMLPreElement>) {
    if (
      event.pointerType === "mouse" &&
      !event.buttons &&
      window.getSelection()?.isCollapsed !== false
    )
      enter(event.target, { x: event.clientX, y: event.clientY });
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
    onFocus,
    pinSuggestion,
    keepOpen,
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

export function CodeHoverCard({
  hover,
  openReference,
  path,
  lines,
  getCodeSuggestion,
  suggestionActions,
  requestRef,
  projectGoalControl,
  onAddSuggestionToDraft,
}: {
  readonly hover: ReturnType<typeof useCodeHover>;
  readonly openReference: (reference: RustReference) => void;
  readonly path: string;
  readonly lines: readonly string[];
  readonly getCodeSuggestion: GetCodeSuggestion;
  readonly suggestionActions: SuggestionActions;
  readonly requestRef: Ref<(symbol: CodeHoverTarget) => void>;
  readonly projectGoalControl: ReactNode;
  readonly onAddSuggestionToDraft: (text: string) => void;
}) {
  const [request, setRequest] = useState<{
    readonly key: string;
    readonly result?: CodeSuggestionResult;
  }>();
  const [selectedScope, setSelectedScope] = useState<CodeSuggestionScope>();
  const [planning, setPlanning] = useState<{
    readonly key: string;
    readonly suggestion: CodeSuggestionPlanRequest["suggestion"];
    readonly source: Omit<CodeSuggestionRequest, "workspaceId">;
  }>();
  const closeRef = useRef<HTMLButtonElement>(null);
  const popup = hover.popup;

  function keyFor(symbol: CodeHoverTarget) {
    return JSON.stringify([
      symbol.line,
      symbol.endLine,
      symbol.name,
      symbol.selection,
      lines[symbol.line - 1],
    ]);
  }

  function sourceRequest(symbol: CodeHoverTarget): Omit<CodeSuggestionRequest, "workspaceId"> {
    return {
      path,
      line: symbol.line,
      endLine: symbol.endLine,
      codeLine: lines[symbol.line - 1] ?? "",
      ...(symbol.name ? { symbol: symbol.name } : {}),
      ...(symbol.selection ? { selection: symbol.selection } : {}),
    };
  }

  function requestSuggestion(symbol: CodeHoverTarget) {
    if (request && !request.result) return;
    const key = keyFor(symbol);
    const active = { key };
    setRequest(active);
    setSelectedScope(undefined);
    setPlanning(undefined);
    const complete = (result: CodeSuggestionResult) => {
      setRequest((current) => (current === active ? { key, result } : current));
    };
    getCodeSuggestion(sourceRequest(symbol)).then(complete, () =>
      complete({ state: "unavailable", message: "Couldn’t get a suggestion. Try again." }),
    );
  }

  useImperativeHandle(requestRef, () => requestSuggestion);
  useEffect(() => {
    if (popup?.pinned) closeRef.current?.focus();
  }, [popup?.pinned]);

  useEffect(() => {
    if (!popup) setPlanning(undefined);
  }, [popup]);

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
  const current = request?.key === keyFor(symbol) ? request : undefined;
  const pending = current !== undefined && current.result === undefined;
  const suggestions = current?.result?.state === "suggestion" ? current.result.suggestions : [];
  const suggestion = suggestions.find(({ scope }) => scope === selectedScope) ?? suggestions[0];
  const showReferences = symbol.kind === "references" || Boolean(result?.matches.length);
  const context = current?.result?.context;
  const activePlan = planning?.key === current?.key ? planning : undefined;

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
        {popup.pinned ? (
          <button
            ref={closeRef}
            className="file-reference-card__action"
            type="button"
            onClick={hover.dismiss}
            aria-label="Close suggestion"
          >
            ×
          </button>
        ) : null}
      </header>
      {activePlan ? (
        <SuggestionWorkflow
          source={activePlan.source}
          suggestion={activePlan.suggestion}
          actions={suggestionActions}
          onBack={() => setPlanning(undefined)}
        />
      ) : (
        <section className="file-reference-card__suggestion" aria-label="Suggestion">
          {suggestion ? (
            <>
              <div className="file-reference-card__suggestion-label">Suggestion:</div>
              {suggestions.length > 1 ? (
                <div
                  className="file-reference-card__scopes"
                  role="group"
                  aria-label="Suggestion size"
                >
                  {suggestions.map(({ scope }) => (
                    <button
                      type="button"
                      key={scope}
                      aria-pressed={scope === suggestion.scope}
                      onClick={() => setSelectedScope(scope)}
                    >
                      {SUGGESTION_SCOPE_LABELS[scope]}
                    </button>
                  ))}
                </div>
              ) : null}
              <strong>{suggestion.title}</strong>
              <p>{suggestion.description}</p>
            </>
          ) : null}
          <div className="file-reference-card__actions">
            {suggestion ? (
              <>
                <button
                  type="button"
                  className="file-reference-card__action file-reference-card__primary"
                  onClick={() => {
                    hover.keepOpen();
                    setPlanning({ key: keyFor(symbol), source: sourceRequest(symbol), suggestion });
                  }}
                >
                  Work through this
                </button>
                <button
                  type="button"
                  className="file-reference-card__action"
                  onClick={() => {
                    hover.dismiss();
                    onAddSuggestionToDraft(
                      `Explore this suggestion at ${path}:${symbol.line}.\n\n${suggestion.title}\n${suggestion.description}`,
                    );
                  }}
                >
                  Add to draft
                </button>
              </>
            ) : (
              <button
                type="button"
                className="file-reference-card__action"
                disabled={Boolean(request && !request.result)}
                title="Use the hovered code and nearby lines"
                onClick={() => requestSuggestion(symbol)}
              >
                {pending ? "Getting suggestion…" : "Get suggestion"}
              </button>
            )}
            {projectGoalControl}
          </div>
          {current?.result?.state === "none" ? (
            <p role="status">No suggestion for this code.</p>
          ) : null}
          {current?.result?.state === "unavailable" ? (
            <p role="status">{current.result.message}</p>
          ) : null}
          {context ? (
            <details className="file-reference-card__context">
              <summary>Context used</summary>
              <div>
                {context.anchor.path}:{context.anchor.startLine}
                {context.endLine > context.anchor.startLine ? `–${context.endLine}` : ""}
              </div>
              {context.projectGoal ? <p>Project goal · {context.projectGoal}</p> : null}
              {context.truncated ? (
                <p>Showing the part of the selection sent to the model.</p>
              ) : null}
              <pre>{context.anchor.text}</pre>
            </details>
          ) : null}
        </section>
      )}
      {showReferences && !activePlan ? (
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

function rustSymbolAtPointer(
  row: HTMLElement,
  line: string,
  pointer: PointerPosition,
): string | undefined {
  if (!/[A-Z]/.test(line)) return;
  const caret = document.caretRangeFromPoint(pointer.x, pointer.y);
  if (!caret || !row.contains(caret.startContainer)) return;
  const range = document.createRange();
  range.selectNodeContents(row);
  range.setEnd(caret.startContainer, caret.startOffset);
  const offset = range.toString().length;
  for (const token of line.matchAll(
    /(?<![\p{ID_Continue}])[A-Z][A-Za-z0-9_]{0,127}(?![\p{ID_Continue}])/gu,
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
