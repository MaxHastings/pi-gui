import { useId, useState, type FormEvent } from "react";
import {
  assembleSuggestionCleanupMessage,
  assembleSuggestionMessage,
  DEFAULT_SUGGESTION_PROMPTS,
  SUGGESTION_PROMPT_ACTIONS,
  directionInstruction,
  wrapProjectDirectionDraft,
  type SuggestionContext,
  type SuggestionPromptAction,
  type SuggestionPromptSettings,
} from "../../../contracts/suggestion-prompts";
import { useTranslation, type MessageKey } from "../../i18n";

const ACTION_LABELS: Record<SuggestionPromptAction, MessageKey> = {
  "refine-direction": "settings.prompts.refineDirection",
  "next-step": "settings.prompts.build",
  maintain: "settings.prompts.maintain",
  another: "settings.prompts.another",
  prepare: "settings.prompts.prepare",
  start: "settings.prompts.try",
};

const EXAMPLES: readonly {
  readonly label: MessageKey;
  readonly context: readonly SuggestionContext[];
}[] = [
  { label: "settings.prompts.example.none", context: [] },
  {
    label: "settings.prompts.example.file",
    context: [{ kind: "file", path: "src/recent-files.ts" }],
  },
  {
    label: "settings.prompts.example.folder",
    context: [{ kind: "directory", path: "src/editor" }],
  },
  {
    label: "settings.prompts.example.code",
    context: [
      {
        kind: "code",
        path: "src/recent-files.ts",
        startLine: 12,
        text: "const recentFiles: string[] = [];",
      },
    ],
  },
  {
    label: "settings.prompts.example.passage",
    context: [{ kind: "message", passage: "The editor forgets its last file when it closes." }],
  },
];

const EXAMPLE_TASK = "Remember the last open file and restore it when the editor starts.";

export function SettingsPromptsSection({
  prompts,
  onSave,
}: {
  readonly prompts: SuggestionPromptSettings;
  readonly onSave: (prompts: SuggestionPromptSettings) => Promise<void>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [action, setAction] = useState<SuggestionPromptAction>("next-step");
  const [edits, setEdits] = useState<Partial<SuggestionPromptSettings>>({});
  const [scenario, setScenario] = useState(0);
  const [withDirection, setWithDirection] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const draft = { ...prompts, ...edits };
  const isDiscovery = action === "next-step" || action === "maintain";
  const emptyAction = SUGGESTION_PROMPT_ACTIONS.find((key) => !draft[key].trim());
  const dirty =
    draft.keepPriorContext !== prompts.keepPriorContext ||
    SUGGESTION_PROMPT_ACTIONS.some((key) => draft[key].trim() !== prompts[key]);
  const startsFresh = action === "prepare" || (action !== "another" && !draft.keepPriorContext);
  const preview =
    action === "refine-direction"
      ? `${directionInstruction(draft[action])}\n\n${wrapProjectDirectionDraft(t("settings.prompts.example.directionDraft"))}`
      : action === "prepare"
        ? assembleSuggestionCleanupMessage(EXAMPLE_TASK, draft.prepare)
        : assembleSuggestionMessage(
            draft[action],
            isDiscovery && withDirection ? "Make it easy to reopen a working file." : "",
            isDiscovery
              ? EXAMPLES[scenario]?.context
              : action === "start"
                ? [{ kind: "task", text: EXAMPLE_TASK }]
                : undefined,
          );

  const update = (text: string) => {
    setEdits((current) => ({ ...current, [action]: text }));
    setError("");
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || emptyAction || !dirty) return;
    setSaving(true);
    setError("");
    onSave(draft)
      .then(() => setEdits({}))
      .catch(() => setError(t("settings.prompts.saveFailed")))
      .finally(() => setSaving(false));
  };

  return (
    <form className="settings-group settings-prompts" onSubmit={save}>
      <div className="settings-prompts__panel">
        <div className="settings-field">
          <label htmlFor={`${id}-action`}>{t("settings.prompts.action")}</label>
          <select
            id={`${id}-action`}
            className="settings-text-input"
            value={action}
            onChange={(event) => {
              const selected = SUGGESTION_PROMPT_ACTIONS.find(
                (key) => key === event.currentTarget.value,
              );
              if (selected) setAction(selected);
            }}
          >
            {SUGGESTION_PROMPT_ACTIONS.map((key) => (
              <option key={key} value={key}>
                {t(ACTION_LABELS[key])}
              </option>
            ))}
          </select>
        </div>
        <label className="settings-field">
          {t("settings.prompts.editor", { action: t(ACTION_LABELS[action]) })}
          <textarea
            className="settings-text-input settings-prompts__editor"
            rows={5}
            value={draft[action]}
            onChange={(event) => update(event.currentTarget.value)}
            disabled={saving}
            aria-invalid={!draft[action].trim()}
          />
        </label>
        <div>
          <label className="settings-prompts__checkbox">
            <input
              type="checkbox"
              checked={draft.keepPriorContext}
              disabled={saving}
              aria-describedby={`${id}-context-description`}
              onChange={(event) => {
                const keepPriorContext = event.currentTarget.checked;
                setEdits((current) => ({ ...current, keepPriorContext }));
                setError("");
              }}
            />
            {t("settings.prompts.keepPriorContext")}
          </label>
          <p className="settings-row__description" id={`${id}-context-description`}>
            {t("settings.prompts.keepPriorContextDescription")}
          </p>
        </div>
        <div className="settings-prompts__buttons">
          <button
            type="button"
            className="button button--secondary"
            disabled={saving || draft[action] === DEFAULT_SUGGESTION_PROMPTS[action]}
            onClick={() => update(DEFAULT_SUGGESTION_PROMPTS[action])}
          >
            {t("settings.prompts.reset")}
          </button>
          <button
            type="submit"
            className="button button--primary"
            disabled={!dirty || !!emptyAction || saving}
          >
            {t(saving ? "settings.prompts.saving" : "settings.prompts.save")}
          </button>
        </div>
        {emptyAction || error ? (
          <div className="settings-warning" role="alert">
            {emptyAction
              ? t("settings.prompts.empty", { action: t(ACTION_LABELS[emptyAction]) })
              : error}
          </div>
        ) : null}
      </div>
      <div className="settings-prompts__panel">
        <div>
          <h2 className="settings-row__title">{t("settings.prompts.preview")}</h2>
          <p className="settings-row__description">
            {t(
              action === "refine-direction"
                ? "settings.prompts.refineDirectionPreview"
                : startsFresh
                  ? "settings.prompts.freshPreviewDescription"
                  : "settings.prompts.previewDescription",
            )}
          </p>
          {action === "prepare" && (
            <p className="settings-row__description">
              {t("settings.prompts.example.recommendation")}
            </p>
          )}
          {action === "start" && (
            <p className="settings-row__description">{t("settings.prompts.example.task")}</p>
          )}
        </div>
        {isDiscovery ? (
          <>
            <div className="settings-field">
              <label htmlFor={`${id}-scenario`}>{t("settings.prompts.scenario")}</label>
              <select
                id={`${id}-scenario`}
                className="settings-text-input"
                value={scenario}
                onChange={(event) => setScenario(Number(event.currentTarget.value))}
              >
                {EXAMPLES.map(({ label }, index) => (
                  <option value={index} key={label}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </div>
            <label className="settings-prompts__checkbox">
              <input
                type="checkbox"
                checked={withDirection}
                onChange={(event) => setWithDirection(event.currentTarget.checked)}
              />
              {t("settings.prompts.example.direction")}
            </label>
          </>
        ) : null}
        <pre className="settings-prompts__preview" data-testid="suggestion-message-preview">
          {preview}
        </pre>
      </div>
    </form>
  );
}
