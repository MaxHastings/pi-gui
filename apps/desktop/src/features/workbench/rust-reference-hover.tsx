import { useEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent } from "react";
import {
  rustCodeOnly,
  type RustReference,
  type RustReferenceResult,
} from "../../../contracts/rust-references";
import { fileNameFromPath } from "./file-workbench-state";

interface RustStruct {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
}

interface Hover {
  readonly symbol: RustStruct;
  readonly left: number;
  readonly width: number;
  readonly top?: number;
  readonly bottom?: number;
}

const DWELL_MS = 400;
const LEAVE_MS = 220;
const CARD_WIDTH = 340;
const MIN_CARD_WIDTH = 300;
const CARD_HEIGHT = 220;

export function useRustReferenceHover(
  path: string,
  content: string,
  findReferences: (path: string, symbol: string) => Promise<RustReferenceResult>,
) {
  const declarations = useMemo(
    () => (path.endsWith(".rs") ? rustStructLines(content) : new Map<number, RustStruct>()),
    [content, path],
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

  useEffect(() => {
    if (!hover) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setResponse({ target: hover });
      void findReferences(path, hover.symbol.name).then(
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
    if (!declarations.size) return;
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
  }, [declarations.size]);

  function cancelLeave() {
    window.clearTimeout(leaveTimer.current);
  }
  function dismiss() {
    cancelLeave();
    setHover(null);
  }
  function leave() {
    if (!hover) return;
    cancelLeave();
    leaveTimer.current = window.setTimeout(() => setHover(null), LEAVE_MS);
  }

  function enter(target: EventTarget, pointerX?: number) {
    const row = target instanceof Element ? target.closest<HTMLElement>("[data-line]") : null;
    const editor = sourceRef.current?.closest(".file-editor__body");
    const symbol = row ? declarations.get(Number(row.dataset.line)) : undefined;
    if (!row || !editor || !symbol) {
      leave();
      return;
    }
    cancelLeave();
    if (hover?.symbol === symbol) return;
    const bounds = editor.getBoundingClientRect();
    const first = sourceRef.current?.querySelector(`[data-line="${symbol.line}"]`) ?? row;
    const last = sourceRef.current?.querySelector(`[data-line="${symbol.endLine}"]`) ?? row;
    const start = first.getBoundingClientRect().top;
    const end = last.getBoundingClientRect().bottom;
    const width = Math.min(
      CARD_WIDTH,
      Math.max(MIN_CARD_WIDTH, bounds.width - 16),
      window.innerWidth - 16,
    );
    if (width <= 0) return;
    const left = Math.max(8, Math.min(pointerX ?? bounds.left + 8, bounds.right - width - 8));
    const fitsBelow =
      bounds.bottom - end >= CARD_HEIGHT || bounds.bottom - end >= start - bounds.top;
    setHover({
      symbol,
      left,
      width,
      ...(fitsBelow ? { top: end + 5 } : { bottom: window.innerHeight - start + 5 }),
    });
  }

  function onPointerOver(event: PointerEvent<HTMLPreElement>) {
    if (
      declarations.size &&
      event.pointerType === "mouse" &&
      !event.buttons &&
      window.getSelection()?.isCollapsed !== false
    )
      enter(event.target, event.clientX);
  }

  function onFocus(event: FocusEvent<HTMLPreElement>) {
    if (declarations.size) enter(event.target);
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
    onPointerOver,
    onFocus,
  };
}

export function RustReferenceCard({
  hover,
  openReference,
}: {
  readonly hover: ReturnType<typeof useRustReferenceHover>;
  readonly openReference: (reference: RustReference) => void;
}) {
  const popup = hover.popup;
  if (!popup) return null;
  const { symbol, left, top, bottom, width, result, failed } = popup;
  return (
    <aside
      ref={hover.cardRef}
      className="file-reference-card"
      aria-label={`Rust matches for ${symbol.name}`}
      style={{ left, top, bottom, width }}
      onPointerEnter={hover.cancelLeave}
      onPointerLeave={() => {
        if (!hover.cardRef.current?.contains(document.activeElement)) hover.leave();
      }}
      onFocus={hover.cancelLeave}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hover.leave();
      }}
    >
      <header className="file-reference-card__header">
        <strong>{symbol.name}</strong>
        <span>Matches in other Rust files</span>
      </header>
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
    </aside>
  );
}

function rustStructLines(source: string): ReadonlyMap<number, RustStruct> {
  const lines = rustCodeOnly(source).split("\n");
  const declarations = new Map<number, RustStruct>();
  let current: Omit<RustStruct, "endLine"> | undefined;
  let depth = 0;
  for (const [index, line] of lines.entries()) {
    const name = !current
      ? /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Z][A-Za-z0-9_]{0,127})\b[^;{]*\{/.exec(line)?.[1]
      : undefined;
    if (name) current = { name, line: index + 1 };
    if (!current) continue;
    for (const brace of line.matchAll(/[{}]/g)) depth += brace[0] === "{" ? 1 : -1;
    if (depth <= 0) {
      const declaration = { ...current, endLine: index + 1 };
      for (let number = declaration.line; number <= declaration.endLine; number += 1)
        declarations.set(number, declaration);
      current = undefined;
      depth = 0;
    }
  }
  return declarations;
}
