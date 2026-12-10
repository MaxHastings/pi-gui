import type { StartupDiagnostic } from "../../contracts/desktop-state";

export function StartupDiagnostics({
  entries,
}: {
  readonly entries: readonly StartupDiagnostic[];
}) {
  if (entries.length === 0) return null;
  return (
    <div className="startup-diagnostics" role="status" data-testid="startup-diagnostics">
      <strong>Some saved workspaces could not be refreshed.</strong>
      <span>
        {entries
          .map(({ workspacePath, message }) => {
            const name = workspacePath?.split(/[\\/]/).filter(Boolean).at(-1);
            return name ? `${name} is unavailable.` : message;
          })
          .join(" ")}
      </span>
    </div>
  );
}

export function SchemaSkewNotice({ onDismiss }: { readonly onDismiss: () => void }) {
  return (
    <div className="schema-skew-notice" role="status" data-testid="schema-skew-notice">
      <span className="schema-skew-notice__text">
        This session was written by a newer version of pi — some content may not display. Update
        pi-gui (or open it with the pi CLI) to see everything.
      </span>
      <button
        type="button"
        className="schema-skew-notice__dismiss"
        aria-label="Dismiss notice"
        onClick={onDismiss}
      >
        Dismiss
      </button>
    </div>
  );
}
