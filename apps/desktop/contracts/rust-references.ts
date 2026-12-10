export interface RustReference {
  readonly path: string;
  readonly line: number;
  readonly snippet: string;
}

export interface RustReferenceResult {
  readonly matches: readonly RustReference[];
  readonly limited: boolean;
}

export type RustLookupKind = "references" | "definitions";

export type FindRustReferences = (
  path: string,
  symbol: string,
  kind: RustLookupKind,
) => Promise<RustReferenceResult>;

export function rustStructName(line: string): string | undefined {
  return /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Z][A-Za-z0-9_]{0,127})\b/.exec(line)?.[1];
}

/** Preserve source offsets while blanking Rust comments and string or character literals. */
export function rustCodeOnly(source: string): string {
  // Lifetimes such as 'a have no closing quote. Raw strings close with the same number of hashes.
  const markers =
    /\/\/[^\r\n]*|\/\*|\b(?:br|cr|r)(#+)?"|"|(?<![\p{ID_Continue}])b?'(?:\\(?:u\{[\da-fA-F_]+\}|x[\da-fA-F]{2}|[^\r\n])|[^\\'\r\n])'/gu;
  const parts: string[] = [];
  let offset = 0;
  for (let match = markers.exec(source); match; match = markers.exec(source)) {
    const token = match[0];
    let end = markers.lastIndex;
    if (token === "/*") {
      const delimiters = /\/\*|\*\//g;
      delimiters.lastIndex = end;
      let depth = 1;
      while (depth > 0) {
        const delimiter = delimiters.exec(source);
        if (!delimiter) break;
        depth += delimiter[0] === "/*" ? 1 : -1;
      }
      end = depth === 0 ? delimiters.lastIndex : source.length;
    } else if (token === '"') {
      const quote = /\\[\s\S]|"/g;
      quote.lastIndex = end;
      for (let next = quote.exec(source); next; next = quote.exec(source)) {
        if (next[0] === '"') break;
      }
      end = quote.lastIndex || source.length;
    } else if (!token.startsWith("//") && token.endsWith('"')) {
      const closing = '"' + (match[1] ?? "");
      const closingAt = source.indexOf(closing, end);
      end = closingAt < 0 ? source.length : closingAt + closing.length;
    }
    parts.push(
      source.slice(offset, match.index),
      source.slice(match.index, end).replace(/[^\r\n]/g, " "),
    );
    offset = end;
    markers.lastIndex = end;
  }
  parts.push(source.slice(offset));
  return parts.join("");
}
