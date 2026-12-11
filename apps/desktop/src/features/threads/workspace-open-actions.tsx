import { useState } from "react";
import { CheckIcon, ChevronRightIcon, FolderIcon } from "../../ui/icons";
import { EditorIcon } from "../../ui/editor-icons";
import type { OpenInEditorState } from "./hooks/use-open-in-editor";

export function WorkspaceOpenActions({
  state,
  onOpenFolder,
  onClose,
}: {
  readonly state: OpenInEditorState;
  readonly onOpenFolder: () => void;
  readonly onClose: () => void;
}) {
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      {state.targetEditorId && state.targetLabel && (
        <button
          className="workspace-menu__item workspace-open-actions__item"
          data-testid="open-in-editor"
          disabled={state.busy}
          type="button"
          onClick={() => {
            void state
              .openIn()
              .then((opened) => {
                if (opened) onClose();
              })
              .catch((error: unknown) =>
                console.error("[renderer] open editor action failed", error),
              );
          }}
        >
          <span>
            <EditorIcon editorId={state.targetEditorId} /> Open in {state.targetLabel}
          </span>
        </button>
      )}
      {state.editors.length > 1 && (
        <button
          aria-expanded={choosing}
          className="workspace-menu__item workspace-open-actions__item"
          data-testid="open-in-editor-menu-trigger"
          disabled={state.busy}
          type="button"
          onClick={() => setChoosing((value) => !value)}
        >
          <span>Choose editor…</span>
          <ChevronRightIcon />
        </button>
      )}
      {choosing && state.editors.length > 1 && (
        <div
          className="workspace-open-actions__editors"
          data-testid="open-in-editor-menu"
          role="group"
          aria-label="Available editors"
        >
          {state.editors.map((editor) => (
            <button
              key={editor.id}
              className="workspace-menu__item workspace-open-actions__item"
              data-testid={`open-in-editor-${editor.id}`}
              disabled={state.busy}
              type="button"
              onClick={() => {
                void state
                  .selectEditor(editor.id)
                  .then((selected) => {
                    if (selected) setChoosing(false);
                  })
                  .catch((error: unknown) =>
                    console.error("[renderer] select editor action failed", error),
                  );
              }}
            >
              <span>
                <EditorIcon editorId={editor.id} /> {editor.label}
              </span>
              {editor.id === state.targetEditorId && <CheckIcon />}
            </button>
          ))}
        </div>
      )}
      <button
        className="workspace-menu__item workspace-open-actions__item"
        data-testid="open-in-editor-folder"
        type="button"
        onClick={() => {
          onClose();
          onOpenFolder();
        }}
      >
        <span>
          <FolderIcon /> Open folder
        </span>
      </button>
      {state.error && (
        <p className="workspace-open-actions__error" role="alert">
          {state.error}
        </p>
      )}
    </>
  );
}
