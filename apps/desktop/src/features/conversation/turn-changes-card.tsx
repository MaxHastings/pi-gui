import { MessageSuggestionActionContext } from "./message-suggestion-action";
import { useContext, useRef, useState } from "react";
import type { TurnChangeSummary, TurnChangedFile } from "../../../contracts/review";
import { FileDiffIcon } from "../../ui/icons";

const COLLAPSED_FILE_COUNT = 5;

export type OpenTurnChange = (turn: TurnChangeSummary, path: string) => void;

/** The files one agent turn changed; each row opens that file's diff in the Changes panel. */
export function TurnChangesCard({
  turn,
  task,
  onOpen,
}: {
  readonly turn: TurnChangeSummary;
  readonly task?: string;
  readonly onOpen?: OpenTurnChange;
}) {
  const open = useContext(MessageSuggestionActionContext);
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLUListElement | null>(null);
  const { files } = turn;
  const hidden = expanded ? 0 : Math.max(0, files.length - COLLAPSED_FILE_COUNT);
  const shown = hidden ? files.slice(0, COLLAPSED_FILE_COUNT) : files;
  const totals = files.reduce(
    (sum, file) => ({
      added: sum.added + (file.lines?.added ?? 0),
      removed: sum.removed + (file.lines?.removed ?? 0),
    }),
    { added: 0, removed: 0 },
  );
  const firstFile = files[0];

  return (
    <section
      className="turn-changes"
      aria-label="Files changed in this turn"
      data-testid="turn-changes"
    >
      <header className="turn-changes__header">
        <span className="turn-changes__glyph" aria-hidden="true">
          <FileDiffIcon />
        </span>
        <div className="turn-changes__summary">
          <span className="turn-changes__title">
            {`Edited ${files.length} ${files.length === 1 ? "file" : "files"}`}
          </span>
          <LineStats lines={totals} />
        </div>
        {firstFile && open && (
          <button
            type="button"
            className="turn-changes__review"
            onClick={() =>
              open({
                kind: "project",
                intent: "create-task",
                quote: { kind: "fix", text: changeReference(turn, task) },
              })
            }
          >
            Request fix
          </button>
        )}
        {firstFile && onOpen ? (
          <button
            type="button"
            className="turn-changes__review"
            onClick={() => onOpen(turn, firstFile.path)}
          >
            Review
          </button>
        ) : null}
      </header>
      {task && (
        <details className="turn-changes__task">
          <summary title={task}>
            <strong>Task</strong> · {task}
          </summary>
        </details>
      )}
      <ul className="turn-changes__files" ref={listRef}>
        {shown.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              className="turn-changes__file"
              data-file-path={file.path}
              disabled={!onOpen}
              title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
              onClick={() => onOpen?.(turn, file.path)}
            >
              <FilePath path={file.path} />
              <FileStats file={file} />
            </button>
          </li>
        ))}
        {hidden ? (
          <li>
            <button
              type="button"
              className="turn-changes__file turn-changes__more"
              onClick={() => {
                setExpanded(true);
                // The button unmounts; keep keyboard focus on the first newly shown file.
                requestAnimationFrame(() =>
                  listRef.current
                    ?.querySelectorAll<HTMLButtonElement>(".turn-changes__file")
                    [COLLAPSED_FILE_COUNT]?.focus(),
                );
              }}
            >
              {`Show ${hidden} more`}
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

// Bound even large checkouts, and make omissions visible before approval.
function changeReference(turn: TurnChangeSummary, task?: string): string {
  const names = turn.files
    .slice(0, 20)
    .map(({ path }) => (path.length > 240 ? path.slice(0, 239) + "…" : path));
  if (names.length < turn.files.length)
    names.push("… and " + (turn.files.length - names.length) + " more files");
  return [
    task &&
      "Previous task (context only)\n" + (task.length > 8000 ? task.slice(0, 8000) + "…" : task),
    "Files in the captured change\n" + names.join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function FilePath({ path }: { readonly path: string }) {
  const slash = path.lastIndexOf("/");
  return (
    <span className="turn-changes__path">
      {slash >= 0 ? <span className="turn-changes__dir">{path.slice(0, slash + 1)}</span> : null}
      <span className="turn-changes__name">{path.slice(slash + 1)}</span>
    </span>
  );
}

function FileStats({ file }: { readonly file: TurnChangedFile }) {
  return file.lines ? (
    <LineStats lines={file.lines} />
  ) : (
    <span className="turn-changes__stats turn-changes__binary">Binary</span>
  );
}

function LineStats({
  lines,
}: {
  readonly lines: { readonly added: number; readonly removed: number };
}) {
  return (
    <span className="turn-changes__stats">
      <span className="turn-changes__added">+{lines.added}</span>
      <span className="turn-changes__removed">-{lines.removed}</span>
    </span>
  );
}
