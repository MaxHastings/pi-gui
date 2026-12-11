import { useCallback, useEffect, useState } from "react";
import type { DesktopEditorDescriptor, DesktopEditorList } from "../../../../contracts/editors";
import type { PiDesktopApi } from "../../../../contracts/ipc";

interface UseOpenInEditorParams {
  readonly api: PiDesktopApi | undefined;
  readonly workspaceId: string | undefined;
}

export interface OpenInEditorState {
  readonly editors: readonly DesktopEditorDescriptor[];
  readonly preferredEditorId: string | undefined;
  readonly busy: boolean;
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly targetLabel: string | undefined;
  readonly targetEditorId: string | undefined;
  readonly openIn: () => Promise<boolean>;
  readonly selectEditor: (editorId: string) => Promise<boolean>;
}

/**
 * Loads available editors from main and tracks requests issued by the Actions menu.
 */
export function useOpenInEditor(params: UseOpenInEditorParams): OpenInEditorState {
  const { api, workspaceId } = params;
  const [list, setList] = useState<DesktopEditorList>({ editors: [] });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!api) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    void api
      .listEditors()
      .then((next) => {
        if (!cancelled) {
          setList(next);
        }
      })
      .catch((cause: unknown) => {
        console.error("[renderer] listEditors failed", cause);
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const updateEditors = useCallback(
    async (request: () => Promise<DesktopEditorList>, failure: string) => {
      if (!api || busy || loading) return false;
      setError(undefined);
      setBusy(true);
      try {
        setList(await request());
        return true;
      } catch (cause) {
        console.error("[renderer] editor action failed", cause);
        setError(failure);
        try {
          setList(await api.listEditors());
        } catch (refreshCause) {
          console.error("[renderer] listEditors refresh failed", refreshCause);
        }
        return false;
      } finally {
        setBusy(false);
      }
    },
    [api, busy, loading],
  );

  const openIn = async () => {
    const target = list.preferredEditorId ?? list.editors[0]?.id;
    if (!api || !workspaceId || !target) return false;
    return updateEditors(
      () => api.openWorkspaceInEditor(workspaceId, target),
      "Could not open that editor. Try another one.",
    );
  };
  const selectEditor = async (editorId: string) => {
    if (!api) return false;
    return updateEditors(
      () => api.setPreferredEditor(editorId),
      "Could not select that editor. Try another one.",
    );
  };

  const preferred =
    list.editors.find((editor) => editor.id === list.preferredEditorId) ?? list.editors[0];

  return {
    editors: list.editors,
    preferredEditorId: list.preferredEditorId,
    busy,
    loading,
    error,
    targetLabel: preferred?.shortLabel,
    targetEditorId: preferred?.id,
    openIn,
    selectEditor,
  };
}
