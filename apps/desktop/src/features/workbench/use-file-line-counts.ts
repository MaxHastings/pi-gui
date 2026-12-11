import { useEffect, useRef, useState, type RefObject } from "react";
import { MAX_WORKSPACE_LINE_COUNT_BATCH } from "../../../contracts/ipc";
import type { FileTreeNode } from "./file-tree";

type LineCounts = ReadonlyMap<string, number | null>;
type LoadLineCounts = (paths: readonly string[]) => Promise<readonly (number | null)[]>;
const EMPTY_COUNTS: LineCounts = new Map();

export function useFileLineCounts(
  treeRef: RefObject<HTMLDivElement | null>,
  files: readonly string[] | null,
  tree: readonly FileTreeNode[],
  expanded: ReadonlySet<string>,
  load: LoadLineCounts,
): LineCounts {
  const [snapshot, setSnapshot] = useState<{
    files: readonly string[];
    load: LoadLineCounts;
    counts: LineCounts;
  }>();
  const cache = useRef<
    | { files: readonly string[]; load: LoadLineCounts; counts: Map<string, number | null> }
    | undefined
  >(undefined);

  useEffect(() => {
    const viewport = treeRef.current;
    if (!viewport || !files) return;
    if (cache.current?.files !== files || cache.current.load !== load) {
      cache.current = { files, load, counts: new Map() };
    }
    const current = cache.current;
    const counts = current.counts;
    const queued = new Set<string>();
    let running = false;
    let cancelled = false;

    async function drain() {
      if (running) return;
      running = true;
      try {
        while (!cancelled && queued.size) {
          const paths = Array.from(queued).slice(0, MAX_WORKSPACE_LINE_COUNT_BATCH);
          paths.forEach((path) => queued.delete(path));
          const results = await load(paths).catch(() => []);
          if (cancelled) return;
          paths.forEach((path, index) => counts.set(path, results[index] ?? null));
          setSnapshot({ files: current.files, load, counts: new Map(counts) });
        }
      } finally {
        running = false;
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (cancelled) return;
        for (const entry of entries) {
          const path = (entry.target as HTMLElement).dataset.filePath;
          if (!path || counts.has(path)) continue;
          if (entry.isIntersecting) queued.add(path);
          else queued.delete(path);
        }
        void drain().catch((error: unknown) =>
          console.error("[renderer] file line counts failed", error),
        );
      },
      { root: viewport },
    );

    for (const row of viewport.querySelectorAll<HTMLElement>("[data-file-path]")) {
      if (row.dataset.filePath && !counts.has(row.dataset.filePath)) observer.observe(row);
    }
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [expanded, files, load, tree, treeRef]);

  return snapshot?.files === files && snapshot.load === load ? snapshot.counts : EMPTY_COUNTS;
}
