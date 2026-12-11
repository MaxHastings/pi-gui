import type { SuggestionInteraction } from "../../contracts/suggestion-history";
import { ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import type { SessionRef } from "@pi-gui/session-driver";
import type {
  ComposerAttachment,
  DesktopAppState,
  WorkspaceSessionTarget,
} from "../../contracts/desktop-state";
import {
  ComposerAttachmentLimitError,
  type ClipboardImageRead,
} from "../../contracts/composer-attachments";
import {
  desktopIpc,
  MAX_WORKSPACE_LINE_COUNT_BATCH,
  type ChangedFilesResult,
  type CustomProviderProbeInput,
  type CustomProviderProbeResult,
} from "../../contracts/ipc";
import {
  SUGGESTION_AVAILABILITIES,
  MAX_PROJECT_GOAL_LENGTH,
  MAX_SUGGESTION_FOCUS_LENGTH,
  MAX_SUGGESTION_SCOPE_LENGTH,
  MAX_SUGGESTION_STEP_LENGTH,
  type CodeSuggestionPlanRequest,
  type CodeSuggestionRequest,
  type SuggestionBuildStep,
  type MessageSuggestionSource,
  type ProjectSuggestionSource,
  type SuggestionSource,
  type CodeSuggestionResult,
} from "../../contracts/code-suggestion";
import type { DesktopAppStore } from "../application/app-store";
import type { NotificationPermissionService } from "../platform/notification-permission";
import type { EditorService } from "../platform/editors/editor-service";
import { countWorkspaceFileLines } from "../platform/files/app-store-files";
import { findRustReferences } from "../platform/files/rust-references";
import { showFilePreviewMenu } from "../platform/files/file-preview-menu";
import type { TerminalService } from "../platform/terminal-service";
import type { ThemeManager } from "../platform/theme-manager";
import type { WindowOwner } from "../windows/window-owner";
import type { PendingComposerDraftFlusher } from "../windows/pending-draft-flush";
import { WorkbenchRequests, type WorkbenchOwner } from "./workbench-requests";
import type { DesktopExtensionViewOwner } from "../extensions/extension-view-owner";
import { registerExtensionViewRequests } from "./extension-view-requests";
import { registerReviewRequests, type ReviewRequestsOwner } from "./review-requests";
import { registerDictation } from "../platform/dictation";
import { mainFrameHandler } from "./main-frame-ipc";
import { assertComposerAttachmentPixels } from "./composer-attachment-pixels";
import {
  expectAppView,
  expectBoolean,
  expectComposerAttachments,
  expectCreateSessionInput,
  expectCreateWorktreeInput,
  expectCustomProviderConfig,
  expectCustomProviderProbeInput,
  expectForkThreadInput,
  expectHostUiResponse,
  expectMcpServerScope,
  expectModelSettingsScopeMode,
  expectNewMcpServerInput,
  expectNavigateSessionTreeOptions,
  expectNonEmptyString,
  expectNotificationPreferences,
  expectOptionalDeliverOptions,
  expectOptionalString,
  expectOptionalThinkingLevel,
  expectRemoveWorktreeInput,
  expectSendChildThreadFollowUpInput,
  expectSaveTaskWorkbenchTemplateInput,
  expectSessionTarget,
  expectRecord,
  expectSetChildSupervisionLoopInput,
  expectStartThreadInput,
  expectCreateScheduledTaskInput,
  expectUpdateScheduledTaskInput,
  expectString,
  expectStringArray,
  expectTerminalSize,
  expectThemeMode,
  expectThemePresetId,
  expectThreadGrouping,
  expectThinkingLevel,
  expectWorkspaceFileListOptions,
  expectExtensionActionRequest,
} from "./request-validation";
import { runExtensionAction, type AppOperationHost } from "../extensions/app-operations";

type StateOwner = Pick<
  DesktopAppStore,
  | "getStateForView"
  | "getSelectedTranscriptForView"
  | "setActiveView"
  | "setSidebarCollapsed"
  | "setThreadGrouping"
  | "setWorkspaceCollapsed"
  | "setThemeMode"
  | "setThemePresetId"
>;

type WorkspaceOwner = Pick<
  DesktopAppStore,
  | "addWorkspace"
  | "selectWorkspace"
  | "renameWorkspace"
  | "removeWorkspace"
  | "reorderWorkspaces"
  | "createWorktree"
  | "removeWorktree"
  | "syncCurrentWorkspace"
  | "getWorkspacePath"
  | "getWorkspaceRecords"
  | "getSuggestionHistory"
  | "recordSuggestionHistory"
  | "clearSuggestionDraft"
  | "getCodeSuggestion"
  | "planCodeSuggestion"
  | "buildCodeSuggestion"
  | "runSuggestionSeparately"
  | "getSuggestionProjectGoal"
  | "saveSuggestionProjectGoal"
>;

type ConversationOwner = Pick<
  DesktopAppStore,
  | "reorderPinnedSessions"
  | "selectSession"
  | "renameSession"
  | "archiveSession"
  | "unarchiveSession"
  | "markSessionRead"
  | "setSessionPinned"
  | "createSession"
  | "startThread"
  | "forkThread"
  | "cancelCurrentRun"
  | "addComposerAttachments"
  | "removeComposerAttachment"
  | "editQueuedComposerMessage"
  | "cancelQueuedComposerEdit"
  | "removeQueuedComposerMessage"
  | "steerQueuedComposerMessage"
  | "updateComposerDraft"
  | "submitComposer"
  | "composerSubmitNeedsSenderView"
  | "runExtensionCommand"
  | "reportExtensionActionFailure"
  | "getSessionTree"
  | "navigateSessionTree"
  | "respondToHostUiRequest"
  | "setSessionModel"
  | "setSessionThinkingLevel"
  | "withError"
>;

type OrchestrationOwner = Pick<
  DesktopAppStore,
  "sendChildThreadFollowUp" | "setChildSupervisionLoop"
>;

type ScheduledTaskOwner = Pick<
  DesktopAppStore,
  | "createScheduledTask"
  | "updateScheduledTask"
  | "deleteScheduledTask"
  | "beginScheduledTaskInterview"
>;

type SettingsOwner = Pick<
  DesktopAppStore,
  | "refreshRuntime"
  | "setModelSettingsScopeMode"
  | "setDefaultModel"
  | "setDefaultThinkingLevel"
  | "loginProvider"
  | "logoutProvider"
  | "setProviderApiKey"
  | "setEnableSkillCommands"
  | "listCustomProviders"
  | "setCustomProvider"
  | "deleteCustomProvider"
  | "setScopedModelPatterns"
  | "setSkillEnabled"
  | "setExtensionEnabled"
  | "listMcpServers"
  | "addMcpServer"
  | "removeMcpServer"
  | "setMcpServerEnabled"
  | "setCodemodeAlwaysOn"
  | "setNotificationPreferences"
  | "setIntegratedTerminalShell"
  | "setEnableTransparency"
  | "getSkillFilePath"
  | "getExtensionFilePath"
>;

export interface DesktopIpcOwners {
  readonly state: StateOwner;
  readonly workbench: WorkbenchOwner;
  readonly review: ReviewRequestsOwner;
  readonly extensionViews: DesktopExtensionViewOwner;
  readonly workspace: WorkspaceOwner;
  readonly conversation: ConversationOwner;
  readonly orchestration: OrchestrationOwner;
  readonly scheduledTasks: ScheduledTaskOwner;
  readonly settings: SettingsOwner;
  readonly composerDraftFlush: Pick<PendingComposerDraftFlusher, "acknowledge" | "flush">;
}

export interface DesktopIpcCapabilities {
  readonly ping: () => string;
  readonly theme: ThemeManager;
  readonly editors: EditorService;
  readonly openExternal: (url: string) => Promise<void>;
  readonly pickWorkspace: (window: BrowserWindow) => Promise<DesktopAppState>;
  readonly createLoginCallbacks: (
    window: BrowserWindow,
  ) => Parameters<DesktopAppStore["loginProvider"]>[2];
  readonly probeCustomProviderModels: (
    input: CustomProviderProbeInput,
  ) => Promise<CustomProviderProbeResult>;
  readonly notificationPermission: () => NotificationPermissionService | undefined;
  readonly terminal: () => TerminalService;
  readonly optionalTerminal: () => TerminalService | undefined;
  readonly setTerminalFocused: (webContentsId: number, focused: boolean) => void;
  readonly setSidePanelFocused: (webContentsId: number, focused: boolean) => void;
  readonly setTransparency: (enabled: boolean) => void;
  readonly pickComposerAttachments: (
    window: BrowserWindow,
    existing?: readonly ComposerAttachment[],
  ) => Promise<readonly ComposerAttachment[] | undefined>;
  readonly readClipboardImage: () => ClipboardImageRead;
  readonly validateComposerAttachments: (
    attachments: readonly ComposerAttachment[],
  ) => readonly ComposerAttachment[];
  readonly listWorkspaceFiles: (
    workspacePath: string,
    options?: { readonly force?: boolean },
  ) => Promise<readonly unknown[]>;
  readonly readWorkspaceFile: (workspacePath: string, filePath: string) => Promise<unknown>;
  readonly revealWorkspaceFile: (workspacePath: string, filePath: string) => Promise<void>;
  readonly getChangedFiles: (workspacePath: string) => Promise<ChangedFilesResult>;
  readonly getFileDiff: (workspacePath: string, filePath: string) => Promise<string>;
  readonly stageFile: (
    workspacePath: string,
    filePath: string,
    options: { readonly sourcePath?: string },
  ) => Promise<void>;
  readonly relaunchApplication: () => void;
}

export interface RegisterDesktopIpcOptions {
  readonly windows: WindowOwner;
  readonly owners: DesktopIpcOwners;
  readonly capabilities: DesktopIpcCapabilities;
}

function senderWindow(windows: WindowOwner, event: IpcMainInvokeEvent): BrowserWindow {
  return windows.windowForSender(event.sender);
}

export function registerDesktopIpc({
  windows,
  owners,
  capabilities,
}: RegisterDesktopIpcOptions): void {
  const handleMainFrame = mainFrameHandler(windows);
  registerDictation(handleMainFrame);
  registerReviewRequests(handleMainFrame, owners.review);
  registerExtensionViewRequests(handleMainFrame, windows, owners.extensionViews);
  const workbench = new WorkbenchRequests(owners.workbench);
  const workbenchSenders = new WeakSet<Electron.WebContents>();
  const trackWorkbenchSender = (sender: Electron.WebContents) => {
    if (!workbenchSenders.has(sender)) {
      workbenchSenders.add(sender);
      sender.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) workbench.resetRenderer(sender);
      });
      sender.once("destroyed", () => workbench.resetRenderer(sender));
    }
    return sender;
  };
  handleMainFrame(desktopIpc.getTaskWorkbenchTemplate, expectSessionTarget, (target, request) => {
    trackWorkbenchSender(request.contents);
    return workbench.get(target);
  });
  handleMainFrame(
    desktopIpc.saveTaskWorkbenchTemplate,
    expectSaveTaskWorkbenchTemplateInput,
    (input, request) => workbench.save(trackWorkbenchSender(request.contents), input),
  );
  const run = (event: IpcMainInvokeEvent, action: () => Promise<DesktopAppState>) =>
    windows.runStateAction(senderWindow(windows, event), action);
  const immediate = (event: IpcMainInvokeEvent, action: () => Promise<DesktopAppState>) =>
    windows.runImmediateStateAction(senderWindow(windows, event), action);
  const requireWorkspacePath = (event: IpcMainInvokeEvent, rawWorkspaceId: unknown): string => {
    windows.windowForSender(event.sender);
    const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
    const workspacePath = owners.workspace.getWorkspacePath(workspaceId);
    if (!workspacePath) {
      throw new Error(`Unknown workspace: ${workspaceId}`);
    }
    return workspacePath;
  };
  const reportLimit = (event: IpcMainInvokeEvent, error: ComposerAttachmentLimitError) =>
    run(event, () => owners.conversation.withError(error));
  const runCatchingLimits = async (
    event: IpcMainInvokeEvent,
    action: () => Promise<DesktopAppState>,
  ): Promise<DesktopAppState> => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof ComposerAttachmentLimitError) {
        return reportLimit(event, error);
      }
      throw error;
    }
  };

  ipcMain.handle(desktopIpc.ping, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.ping();
  });
  ipcMain.handle(desktopIpc.getThemeMode, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.theme.getMode();
  });
  ipcMain.handle(desktopIpc.getResolvedTheme, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.theme.getResolvedTheme();
  });
  ipcMain.handle(desktopIpc.setThemeMode, (event, rawMode: unknown) => {
    windows.windowForSender(event.sender);
    const mode = expectThemeMode(rawMode);
    capabilities.theme.setMode(mode);
    return run(event, () => owners.state.setThemeMode(mode));
  });
  ipcMain.handle(desktopIpc.setThemePresetId, (event, rawPresetId: unknown) => {
    const presetId = expectThemePresetId(rawPresetId);
    return run(event, () => owners.state.setThemePresetId(presetId));
  });
  ipcMain.handle(desktopIpc.openExternal, (event, rawUrl: unknown) => {
    windows.windowForSender(event.sender);
    return capabilities.openExternal(expectString(rawUrl, "url"));
  });
  ipcMain.handle(desktopIpc.relaunchApplication, (event) => {
    windows.windowForSender(event.sender);
    capabilities.relaunchApplication();
  });
  ipcMain.handle(desktopIpc.stateRequest, (event) =>
    owners.state.getStateForView(windows.viewForSender(event.sender)),
  );
  ipcMain.handle(desktopIpc.selectedTranscriptRequest, (event) =>
    owners.state.getSelectedTranscriptForView(windows.viewForSender(event.sender)),
  );
  ipcMain.on(desktopIpc.selectedTranscriptResend, (event) => {
    windows.resendSelectedTranscript(event.sender);
  });

  ipcMain.handle(desktopIpc.addWorkspacePath, (event, rawPath: unknown) =>
    run(event, () => owners.workspace.addWorkspace(expectNonEmptyString(rawPath, "workspacePath"))),
  );
  ipcMain.handle(desktopIpc.pickWorkspace, (event) =>
    capabilities.pickWorkspace(senderWindow(windows, event)),
  );
  ipcMain.handle(desktopIpc.selectWorkspace, (event, rawWorkspaceId: unknown) =>
    run(event, () =>
      owners.workspace.selectWorkspace(expectNonEmptyString(rawWorkspaceId, "workspaceId")),
    ),
  );
  ipcMain.handle(
    desktopIpc.renameWorkspace,
    (event, rawWorkspaceId: unknown, rawDisplayName: unknown) =>
      run(event, () =>
        owners.workspace.renameWorkspace(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectString(rawDisplayName, "displayName"),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.removeWorkspace, (event, rawWorkspaceId: unknown) =>
    run(event, () =>
      owners.workspace.removeWorkspace(expectNonEmptyString(rawWorkspaceId, "workspaceId")),
    ),
  );
  ipcMain.handle(desktopIpc.reorderWorkspaces, (event, rawOrder: unknown) =>
    run(event, () => owners.workspace.reorderWorkspaces(expectStringArray(rawOrder, "order"))),
  );
  ipcMain.handle(desktopIpc.reorderPinnedSessions, (event, rawOrder: unknown) =>
    run(event, () =>
      owners.conversation.reorderPinnedSessions(expectStringArray(rawOrder, "order")),
    ),
  );
  ipcMain.handle(desktopIpc.openWorkspaceInFinder, async (event, rawWorkspaceId: unknown) => {
    await shell.openPath(requireWorkspacePath(event, rawWorkspaceId));
  });
  ipcMain.handle(desktopIpc.listEditors, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.editors.list();
  });
  ipcMain.handle(desktopIpc.setPreferredEditor, (event, rawEditorId: unknown) => {
    windows.windowForSender(event.sender);
    return capabilities.editors.select(expectNonEmptyString(rawEditorId, "editorId"));
  });
  ipcMain.handle(
    desktopIpc.openWorkspaceInEditor,
    async (event, rawWorkspaceId: unknown, rawEditorId: unknown) => {
      const workspacePath = requireWorkspacePath(event, rawWorkspaceId);
      const editorId = expectNonEmptyString(rawEditorId, "editorId");
      return capabilities.editors.open(workspacePath, editorId);
    },
  );
  ipcMain.handle(desktopIpc.createWorktree, (event, rawInput: unknown) =>
    run(event, () => owners.workspace.createWorktree(expectCreateWorktreeInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.removeWorktree, (event, rawInput: unknown) =>
    run(event, () => owners.workspace.removeWorktree(expectRemoveWorktreeInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.syncCurrentWorkspace, (event) =>
    run(event, () => owners.workspace.syncCurrentWorkspace()),
  );

  ipcMain.handle(desktopIpc.selectSession, (event, rawTarget: unknown) => {
    const target = expectSessionTarget(rawTarget);
    return run(event, () => owners.conversation.selectSession(target));
  });
  ipcMain.handle(desktopIpc.renameSession, (event, rawTarget: unknown, rawTitle: unknown) => {
    const target = expectSessionTarget(rawTarget);
    const title = expectString(rawTitle, "title");
    return run(event, () => owners.conversation.renameSession(target, title));
  });
  ipcMain.handle(desktopIpc.archiveSession, (event, rawTarget: unknown) => {
    const target = expectSessionTarget(rawTarget);
    return run(event, () => owners.conversation.archiveSession(target));
  });
  ipcMain.handle(desktopIpc.unarchiveSession, (event, rawTarget: unknown) => {
    const target = expectSessionTarget(rawTarget);
    return run(event, () => owners.conversation.unarchiveSession(target));
  });
  ipcMain.handle(desktopIpc.markSessionRead, (event, rawTarget: unknown) => {
    const target = expectSessionTarget(rawTarget);
    return run(event, () => owners.conversation.markSessionRead(target));
  });
  ipcMain.handle(desktopIpc.setSessionPinned, (event, rawTarget: unknown, rawPinned: unknown) => {
    const target = expectSessionTarget(rawTarget);
    const pinned = expectBoolean(rawPinned, "pinned");
    // Pin metadata has an explicit target and must not wait for an active prompt to finish.
    return immediate(event, () => owners.conversation.setSessionPinned(target, pinned));
  });
  ipcMain.handle(desktopIpc.setActiveView, (event, rawView: unknown) => {
    const view = expectAppView(rawView);
    return run(event, () => owners.state.setActiveView(view));
  });
  ipcMain.handle(desktopIpc.setSidebarCollapsed, (event, rawCollapsed: unknown) =>
    run(event, () => owners.state.setSidebarCollapsed(expectBoolean(rawCollapsed, "collapsed"))),
  );
  ipcMain.handle(desktopIpc.setThreadGrouping, (event, rawGrouping: unknown) =>
    run(event, () => owners.state.setThreadGrouping(expectThreadGrouping(rawGrouping))),
  );
  ipcMain.handle(
    desktopIpc.setWorkspaceCollapsed,
    (event, rawWorkspaceId: unknown, rawCollapsed: unknown) => {
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const collapsed = expectBoolean(rawCollapsed, "collapsed");
      return run(event, () => owners.state.setWorkspaceCollapsed(workspaceId, collapsed));
    },
  );

  ipcMain.handle(desktopIpc.refreshRuntime, (event, rawWorkspaceId: unknown) =>
    run(event, () =>
      owners.settings.refreshRuntime(expectOptionalString(rawWorkspaceId, "workspaceId")),
    ),
  );
  ipcMain.handle(desktopIpc.setModelSettingsScopeMode, (event, rawMode: unknown) => {
    const mode = expectModelSettingsScopeMode(rawMode);
    return run(event, () => owners.settings.setModelSettingsScopeMode(mode));
  });
  ipcMain.handle(
    desktopIpc.setSessionModel,
    (
      event,
      rawWorkspaceId: unknown,
      rawSessionId: unknown,
      rawProvider: unknown,
      rawModel: unknown,
    ) =>
      run(event, () =>
        owners.conversation.setSessionModel(
          {
            workspaceId: expectNonEmptyString(rawWorkspaceId, "workspaceId"),
            sessionId: expectNonEmptyString(rawSessionId, "sessionId"),
          },
          expectNonEmptyString(rawProvider, "provider"),
          expectNonEmptyString(rawModel, "modelId"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setDefaultModel,
    (event, rawWorkspaceId: unknown, rawProvider: unknown, rawModel: unknown) =>
      run(event, () =>
        owners.settings.setDefaultModel(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProvider, "provider"),
          expectNonEmptyString(rawModel, "modelId"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setDefaultThinkingLevel,
    (event, rawWorkspaceId: unknown, thinkingLevel: unknown) =>
      run(event, () =>
        owners.settings.setDefaultThinkingLevel(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectOptionalThinkingLevel(thinkingLevel),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setSessionThinkingLevel,
    (event, rawWorkspaceId: unknown, rawSessionId: unknown, thinkingLevel: unknown) =>
      run(event, () =>
        owners.conversation.setSessionThinkingLevel(
          {
            workspaceId: expectNonEmptyString(rawWorkspaceId, "workspaceId"),
            sessionId: expectNonEmptyString(rawSessionId, "sessionId"),
          },
          expectThinkingLevel(thinkingLevel),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.loginProvider,
    (event, rawWorkspaceId: unknown, rawProviderId: unknown) => {
      const window = senderWindow(windows, event);
      return windows.runUnscopedStateAction(window, () =>
        owners.settings.loginProvider(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProviderId, "providerId"),
          capabilities.createLoginCallbacks(window),
        ),
      );
    },
  );
  ipcMain.handle(
    desktopIpc.logoutProvider,
    (event, rawWorkspaceId: unknown, rawProviderId: unknown) =>
      run(event, () =>
        owners.settings.logoutProvider(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProviderId, "providerId"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setProviderApiKey,
    (event, rawWorkspaceId: unknown, rawProviderId: unknown, rawApiKey: unknown) =>
      run(event, () =>
        owners.settings.setProviderApiKey(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProviderId, "providerId"),
          expectString(rawApiKey, "apiKey"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setEnableSkillCommands,
    (event, rawWorkspaceId: unknown, rawEnabled: unknown) =>
      run(event, () =>
        owners.settings.setEnableSkillCommands(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectBoolean(rawEnabled, "enabled"),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.listCustomProviders, (event) => {
    windows.windowForSender(event.sender);
    return owners.settings.listCustomProviders();
  });
  ipcMain.handle(
    desktopIpc.setCustomProvider,
    (event, rawWorkspaceId: unknown, rawConfig: unknown) =>
      run(event, () =>
        owners.settings.setCustomProvider(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectCustomProviderConfig(rawConfig),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.deleteCustomProvider,
    (event, rawWorkspaceId: unknown, rawProviderId: unknown) =>
      run(event, () =>
        owners.settings.deleteCustomProvider(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProviderId, "providerId"),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.probeCustomProviderModels, (event, rawInput: unknown) => {
    windows.windowForSender(event.sender);
    return capabilities.probeCustomProviderModels(expectCustomProviderProbeInput(rawInput));
  });
  ipcMain.handle(
    desktopIpc.setScopedModelPatterns,
    (event, rawWorkspaceId: unknown, rawPatterns: unknown) =>
      run(event, () =>
        owners.settings.setScopedModelPatterns(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectStringArray(rawPatterns, "patterns"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setSkillEnabled,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown, rawEnabled: unknown) =>
      run(event, () =>
        owners.settings.setSkillEnabled(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
          expectBoolean(rawEnabled, "enabled"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setExtensionEnabled,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown, rawEnabled: unknown) =>
      run(event, () =>
        owners.settings.setExtensionEnabled(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
          expectBoolean(rawEnabled, "enabled"),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.listMcpServers, (event, rawWorkspaceId: unknown) => {
    windows.windowForSender(event.sender);
    return owners.settings.listMcpServers(expectNonEmptyString(rawWorkspaceId, "workspaceId"));
  });
  ipcMain.handle(desktopIpc.addMcpServer, (event, rawWorkspaceId: unknown, rawServer: unknown) =>
    run(event, () =>
      owners.settings.addMcpServer(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
        expectNewMcpServerInput(rawServer),
      ),
    ),
  );
  ipcMain.handle(desktopIpc.removeMcpServer, (event, rawWorkspaceId: unknown, rawName: unknown) =>
    run(event, () =>
      owners.settings.removeMcpServer(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
        expectNonEmptyString(rawName, "name"),
      ),
    ),
  );
  ipcMain.handle(
    desktopIpc.setMcpServerEnabled,
    (event, rawWorkspaceId: unknown, rawScope: unknown, rawName: unknown, rawEnabled: unknown) =>
      run(event, () =>
        owners.settings.setMcpServerEnabled(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectMcpServerScope(rawScope),
          expectNonEmptyString(rawName, "name"),
          expectBoolean(rawEnabled, "enabled"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setCodemodeAlwaysOn,
    (event, rawWorkspaceId: unknown, rawAlwaysOn: unknown) =>
      run(event, () =>
        owners.settings.setCodemodeAlwaysOn(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectBoolean(rawAlwaysOn, "alwaysOn"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.respondToHostUiRequest,
    (event, rawWorkspaceId: unknown, rawSessionId: unknown, rawResponse: unknown) =>
      immediate(event, () =>
        owners.conversation.respondToHostUiRequest(
          {
            workspaceId: expectNonEmptyString(rawWorkspaceId, "workspaceId"),
            sessionId: expectNonEmptyString(rawSessionId, "sessionId"),
          },
          expectHostUiResponse(rawResponse),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.setNotificationPreferences, (event, rawPreferences: unknown) =>
    run(event, () =>
      owners.settings.setNotificationPreferences(expectNotificationPreferences(rawPreferences)),
    ),
  );
  ipcMain.handle(desktopIpc.setIntegratedTerminalShell, (event, rawShellPath: unknown) =>
    run(event, () =>
      owners.settings.setIntegratedTerminalShell(expectString(rawShellPath, "shellPath")),
    ),
  );
  ipcMain.handle(desktopIpc.setEnableTransparency, async (event, rawEnabled: unknown) => {
    const window = senderWindow(windows, event);
    const enabled = expectBoolean(rawEnabled, "enabled");
    return windows.runUnscopedStateAction(window, async () => {
      const state = await owners.settings.setEnableTransparency(enabled);
      capabilities.setTransparency(enabled);
      return state;
    });
  });

  registerTerminalIpc(windows, capabilities);

  ipcMain.handle(desktopIpc.getNotificationPermissionStatus, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.notificationPermission()?.getCurrentStatus() ?? Promise.resolve("unknown");
  });
  ipcMain.handle(desktopIpc.requestNotificationPermission, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.notificationPermission()?.requestPermission() ?? Promise.resolve("unknown");
  });
  ipcMain.handle(desktopIpc.openSystemNotificationSettings, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.notificationPermission()?.openSystemSettings() ?? Promise.resolve();
  });

  ipcMain.handle(desktopIpc.createSession, (event, rawInput: unknown) =>
    run(event, () => owners.conversation.createSession(expectCreateSessionInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.startThread, (event, rawInput: unknown) => {
    const input = expectStartThreadInput(rawInput);
    if (input.attachments?.length) {
      assertComposerAttachmentPixels(input.attachments);
    }
    return run(event, () => owners.conversation.startThread(input));
  });
  ipcMain.handle(desktopIpc.forkThread, (event, rawInput: unknown) =>
    run(event, () => owners.conversation.forkThread(expectForkThreadInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.sendChildThreadFollowUp, (event, rawInput: unknown) =>
    run(event, () =>
      owners.orchestration.sendChildThreadFollowUp(expectSendChildThreadFollowUpInput(rawInput)),
    ),
  );
  ipcMain.handle(desktopIpc.setChildSupervisionLoop, (event, rawInput: unknown) =>
    run(event, () =>
      owners.orchestration.setChildSupervisionLoop(expectSetChildSupervisionLoopInput(rawInput)),
    ),
  );
  ipcMain.handle(desktopIpc.createScheduledTask, (event, rawInput: unknown) =>
    run(event, () =>
      owners.scheduledTasks.createScheduledTask(expectCreateScheduledTaskInput(rawInput)),
    ),
  );
  ipcMain.handle(desktopIpc.updateScheduledTask, (event, rawId: unknown, rawPatch: unknown) =>
    run(event, () =>
      owners.scheduledTasks.updateScheduledTask(
        expectNonEmptyString(rawId, "id"),
        expectUpdateScheduledTaskInput(rawPatch),
      ),
    ),
  );
  ipcMain.handle(desktopIpc.deleteScheduledTask, (event, rawId: unknown) =>
    run(event, () => owners.scheduledTasks.deleteScheduledTask(expectNonEmptyString(rawId, "id"))),
  );
  ipcMain.handle(desktopIpc.beginScheduledTaskInterview, (event) =>
    run(event, () => owners.scheduledTasks.beginScheduledTaskInterview()),
  );
  ipcMain.handle(
    desktopIpc.openSkillInFinder,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      return openOwnedFileInFinder(
        owners.settings.getSkillFilePath(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
        ),
        expectString(rawFilePath, "filePath"),
        "skill",
      );
    },
  );
  ipcMain.handle(
    desktopIpc.openExtensionInFinder,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      return openOwnedFileInFinder(
        owners.settings.getExtensionFilePath(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
        ),
        expectString(rawFilePath, "filePath"),
        "extension",
      );
    },
  );

  ipcMain.handle(desktopIpc.cancelCurrentRun, (event) => {
    const target = windows.targetForSender(event.sender);
    // A long slash command can still own the serialized action queue.
    // Stop must bypass that queue and cancel the captured target immediately.
    return immediate(event, () => owners.conversation.cancelCurrentRun(target));
  });
  ipcMain.handle(desktopIpc.pickComposerAttachments, (event) =>
    runCatchingLimits(event, async () => {
      const window = senderWindow(windows, event);
      const target = windows.targetForSender(event.sender);
      const existing = (await windows.stateForWindow(window)).composerAttachments ?? [];
      const attachments = await capabilities.pickComposerAttachments(window, existing);
      if (!attachments?.length) {
        return windows.stateForWindow(window);
      }
      assertComposerAttachmentPixels(attachments);
      return windows.runStateAction(window, () =>
        owners.conversation.addComposerAttachments(target, attachments),
      );
    }),
  );
  ipcMain.on(desktopIpc.readClipboardImage, (event) => {
    windows.windowForSender(event.sender);
    event.returnValue = capabilities.readClipboardImage();
  });
  ipcMain.handle(desktopIpc.addComposerAttachments, (event, rawAttachments: unknown) =>
    runCatchingLimits(event, () => {
      const target = windows.targetForSender(event.sender);
      const attachments = capabilities.validateComposerAttachments(
        expectComposerAttachments(rawAttachments),
      );
      assertComposerAttachmentPixels(attachments);
      return run(event, () => owners.conversation.addComposerAttachments(target, attachments));
    }),
  );
  ipcMain.handle(desktopIpc.removeComposerAttachment, (event, rawAttachmentId: unknown) => {
    const target = windows.targetForSender(event.sender);
    return run(event, () =>
      owners.conversation.removeComposerAttachment(
        target,
        expectNonEmptyString(rawAttachmentId, "attachmentId"),
      ),
    );
  });
  ipcMain.handle(
    desktopIpc.editQueuedComposerMessage,
    (event, rawMessageId: unknown, rawCurrentDraft: unknown) => {
      const target = windows.targetForSender(event.sender);
      return run(event, () =>
        owners.conversation.editQueuedComposerMessage(
          target,
          expectNonEmptyString(rawMessageId, "messageId"),
          expectOptionalString(rawCurrentDraft, "currentDraft"),
        ),
      );
    },
  );
  ipcMain.handle(desktopIpc.cancelQueuedComposerEdit, (event) => {
    const target = windows.targetForSender(event.sender);
    return run(event, () => owners.conversation.cancelQueuedComposerEdit(target));
  });
  ipcMain.handle(desktopIpc.removeQueuedComposerMessage, (event, rawMessageId: unknown) => {
    const target = windows.targetForSender(event.sender);
    return run(event, () =>
      owners.conversation.removeQueuedComposerMessage(
        target,
        expectNonEmptyString(rawMessageId, "messageId"),
      ),
    );
  });
  ipcMain.handle(desktopIpc.steerQueuedComposerMessage, (event, rawMessageId: unknown) => {
    const target = windows.targetForSender(event.sender);
    return run(event, () =>
      owners.conversation.steerQueuedComposerMessage(
        target,
        expectNonEmptyString(rawMessageId, "messageId"),
      ),
    );
  });
  handleMainFrame(
    desktopIpc.persistComposerDraft,
    (raw) => {
      const input = expectRecord(raw, "composer draft");
      return {
        target: expectSessionTarget(input.target),
        draft: expectString(input.draft, "draft"),
      };
    },
    async ({ target, draft }, { event, window }) => {
      const state = await owners.state.getStateForView(windows.viewForWindow(window));
      if (
        !state.workspaces.some(
          (workspace) =>
            workspace.id === target.workspaceId &&
            workspace.sessions.some((session) => session.id === target.sessionId),
        )
      ) {
        throw new Error("The draft's task is unavailable");
      }
      await windows.withComposerDraftPersistOrigin(event.sender, () =>
        owners.conversation.updateComposerDraft(target, draft),
      );
    },
  );
  handleMainFrame(
    desktopIpc.pendingComposerDraftFlushed,
    (raw) => {
      if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1)
        throw new TypeError("requestId must be a positive integer");
      return raw;
    },
    (requestId, { contents }) => owners.composerDraftFlush.acknowledge(contents, requestId),
  );
  ipcMain.handle(desktopIpc.updateComposerDraft, (event, rawDraft: unknown, rawTarget: unknown) => {
    // A debounced write can arrive after the window selected another task, so it names its own.
    const target = expectSessionTarget(rawTarget);
    return run(event, () =>
      windows.withComposerDraftPersistOrigin(event.sender, () =>
        owners.conversation.updateComposerDraft(target, expectString(rawDraft, "composerDraft")),
      ),
    );
  });
  ipcMain.handle(desktopIpc.submitComposer, (event, rawText: unknown, rawOptions: unknown) => {
    const target = windows.targetForSender(event.sender);
    const text = expectString(rawText, "text");
    const options = expectOptionalDeliverOptions(rawOptions);
    // Ordinary prompts, skills and prompt templates target a captured session and may await
    // the entire turn. Keep that wait outside the window queue so selection and other windows
    // stay usable. Local and extension commands can change selection (for example an
    // extension creating a child session), so retain their serialized sender-view context.
    const dispatch = owners.conversation.composerSubmitNeedsSenderView(target, text)
      ? run
      : immediate;
    return dispatch(event, () => owners.conversation.submitComposer(target, text, options));
  });
  // Card buttons carry extension-authored data, so only the app's own frame may send them.
  handleMainFrame(
    desktopIpc.runExtensionAction,
    expectExtensionActionRequest,
    async ({ target, action }, { event }) => {
      // Main may have switched threads before the renderer redrew; never act on another one.
      const requireCardThread = () => {
        const selected = windows.targetForSender(event.sender);
        if (
          selected?.workspaceId !== target.workspaceId ||
          selected.sessionId !== target.sessionId
        ) {
          throw new Error("Return to the card's thread to use its buttons");
        }
      };
      requireCardThread();
      // A switch drops the composer's debounced draft, so save it first. Outside the queue:
      // the save itself goes through it.
      const saveDraftBeforeSwitch = () =>
        owners.composerDraftFlush.flush([senderWindow(windows, event)]);
      const host: AppOperationHost = {
        workspacePath: (workspaceId) => owners.workspace.getWorkspacePath(workspaceId),
        openExternal: capabilities.openExternal,
        // Like a typed extension command, it may change selection, so it keeps the window's queue,
        // and checks the thread again once its turn in that queue comes.
        runExtensionCommand: async (sessionRef, command) => {
          await saveDraftBeforeSwitch();
          await run(event, async () => {
            requireCardThread();
            return owners.conversation.runExtensionCommand(sessionRef, command);
          });
        },
        workspaces: () => owners.workspace.getWorkspaceRecords(),
        selectThread: async (resolve) => {
          await saveDraftBeforeSwitch();
          const state = await run(event, async () => {
            requireCardThread();
            return owners.conversation.selectSession(resolve());
          });
          if (state.lastError) throw new Error(state.lastError);
        },
      };
      try {
        return (await runExtensionAction(host, target, action)) ?? null;
      } catch (error) {
        await run(event, async () =>
          owners.conversation.reportExtensionActionFailure(target, error),
        );
        return null;
      }
    },
  );

  ipcMain.handle(desktopIpc.getSessionTree, (event, rawTarget: unknown) => {
    windows.windowForSender(event.sender);
    return owners.conversation.getSessionTree(expectSessionTarget(rawTarget));
  });
  ipcMain.handle(
    desktopIpc.navigateSessionTree,
    (event, rawTarget: unknown, rawTargetId: unknown, rawOptions: unknown) => {
      const window = senderWindow(windows, event);
      const target = expectSessionTarget(rawTarget);
      const targetId = expectNonEmptyString(rawTargetId, "targetId");
      const options = expectNavigateSessionTreeOptions(rawOptions);
      return windows.runStateResultAction(window, () =>
        owners.conversation.navigateSessionTree(target, targetId, options),
      );
    },
  );

  registerWorkspaceFileIpc(windows, owners.workspace, capabilities);
  ipcMain.handle(desktopIpc.toggleWindowMaximize, (event) => {
    const window = senderWindow(windows, event);
    if (window.isMaximized()) {
      window.unmaximize();
    } else {
      window.maximize();
    }
  });
  ipcMain.on(desktopIpc.minimizeWindow, (event) => {
    senderWindow(windows, event).minimize();
  });
  ipcMain.on(desktopIpc.closeWindow, (event) => {
    senderWindow(windows, event).close();
  });
}

function registerTerminalIpc(windows: WindowOwner, capabilities: DesktopIpcCapabilities): void {
  ipcMain.handle(
    desktopIpc.terminalEnsurePanel,
    (event, rawWorkspaceId: unknown, rawScopeId: unknown, rawSize: unknown) =>
      capabilities
        .terminal()
        .ensurePanel(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawScopeId, "terminalScopeId"),
          expectTerminalSize(rawSize),
        ),
  );
  ipcMain.handle(
    desktopIpc.terminalCreateSession,
    (event, rawWorkspaceId: unknown, rawScopeId: unknown, rawSize: unknown) =>
      capabilities
        .terminal()
        .createSession(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawScopeId, "terminalScopeId"),
          expectTerminalSize(rawSize),
        ),
  );
  ipcMain.handle(
    desktopIpc.terminalSetActiveSession,
    (event, rawWorkspaceId: unknown, rawScopeId: unknown, rawTerminalId: unknown) =>
      capabilities
        .terminal()
        .setActiveSession(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawScopeId, "terminalScopeId"),
          expectNonEmptyString(rawTerminalId, "terminalId"),
        ),
  );
  ipcMain.handle(desktopIpc.terminalWrite, (event, rawTerminalId: unknown, rawData: unknown) => {
    capabilities
      .optionalTerminal()
      ?.write(
        windows.windowForSender(event.sender).webContents,
        expectNonEmptyString(rawTerminalId, "terminalId"),
        expectString(rawData, "data"),
      );
  });
  ipcMain.handle(desktopIpc.terminalResize, (event, rawTerminalId: unknown, rawSize: unknown) => {
    capabilities
      .optionalTerminal()
      ?.resize(
        windows.windowForSender(event.sender).webContents,
        expectNonEmptyString(rawTerminalId, "terminalId"),
        expectTerminalSize(rawSize),
      );
  });
  ipcMain.handle(
    desktopIpc.terminalRestartSession,
    (event, rawTerminalId: unknown, rawSize: unknown) =>
      capabilities
        .terminal()
        .restart(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawTerminalId, "terminalId"),
          expectTerminalSize(rawSize),
        ),
  );
  ipcMain.handle(desktopIpc.terminalCloseSession, (event, rawTerminalId: unknown) =>
    capabilities
      .terminal()
      .close(
        windows.windowForSender(event.sender).webContents,
        expectNonEmptyString(rawTerminalId, "terminalId"),
      ),
  );
  ipcMain.handle(
    desktopIpc.terminalSetTitle,
    (event, rawTerminalId: unknown, rawTitle: unknown) => {
      capabilities
        .optionalTerminal()
        ?.setTitle(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawTerminalId, "terminalId"),
          expectString(rawTitle, "title"),
        );
    },
  );
  ipcMain.on(desktopIpc.terminalSetFocused, (event, rawFocused: unknown) => {
    const window = windows.windowForSender(event.sender);
    capabilities.setTerminalFocused(window.webContents.id, expectBoolean(rawFocused, "focused"));
  });
  ipcMain.on(desktopIpc.sidePanelSetFocused, (event, rawFocused: unknown) => {
    const window = windows.windowForSender(event.sender);
    capabilities.setSidePanelFocused(window.webContents.id, expectBoolean(rawFocused, "focused"));
  });
}

function registerWorkspaceFileIpc(
  windows: WindowOwner,
  workspace: WorkspaceOwner,
  capabilities: DesktopIpcCapabilities,
): void {
  ipcMain.handle(
    desktopIpc.listWorkspaceFiles,
    async (event, rawWorkspaceId: unknown, rawOptions: unknown) => {
      windows.windowForSender(event.sender);
      const workspacePath = workspace.getWorkspacePath(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
      );
      if (!workspacePath) {
        return [];
      }
      const options = expectWorkspaceFileListOptions(rawOptions);
      return capabilities.listWorkspaceFiles(workspacePath, options);
    },
  );
  ipcMain.handle(
    desktopIpc.getWorkspaceFileLineCounts,
    async (event, rawWorkspaceId: unknown, rawPaths: unknown) => {
      windows.windowForSender(event.sender);
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (
        !workspacePath ||
        !Array.isArray(rawPaths) ||
        rawPaths.length > MAX_WORKSPACE_LINE_COUNT_BATCH
      ) {
        throw new Error("Invalid file line count request.");
      }
      const paths = (rawPaths as unknown[]).map((value) => expectNonEmptyString(value, "filePath"));
      return Promise.all(
        paths.map((filePath) => countWorkspaceFileLines(workspacePath, filePath).catch(() => null)),
      );
    },
  );
  ipcMain.handle(
    desktopIpc.readWorkspaceFile,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (!workspacePath) {
        throw new Error(`Unknown workspace: ${workspaceId}`);
      }
      return capabilities.readWorkspaceFile(workspacePath, expectString(rawFilePath, "filePath"));
    },
  );
  ipcMain.handle(
    desktopIpc.revealWorkspaceFile,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (!workspacePath) {
        throw new Error(`Unknown workspace: ${workspaceId}`);
      }
      await capabilities.revealWorkspaceFile(workspacePath, expectString(rawFilePath, "filePath"));
    },
  );
  mainFrameHandler(windows)(
    desktopIpc.getSuggestionProjectGoal,
    (raw) => expectNonEmptyString(raw, "workspaceId"),
    (workspaceId, { contents }) => {
      const target = windows.targetForSender(contents);
      if (!target) throw new Error("Open a thread to view its project goal.");
      return workspace.getSuggestionProjectGoal(target, workspaceId);
    },
  );
  mainFrameHandler(windows)(
    desktopIpc.saveSuggestionProjectGoal,
    (raw) => {
      const input = expectRecord(raw, "suggestion project goal");
      const text = expectString(input.text, "text");
      const revision = expectString(input.revision, "revision");
      if (text.length > MAX_PROJECT_GOAL_LENGTH || !/^[0-9a-f]{64}$/.test(revision)) {
        throw new Error("Invalid project goal.");
      }
      return {
        workspaceId: expectNonEmptyString(input.workspaceId, "workspaceId"),
        text,
        revision,
      };
    },
    (input, { contents }) => {
      const target = windows.targetForSender(contents);
      if (!target) throw new Error("Open a thread to save its project goal.");
      return workspace.saveSuggestionProjectGoal(target, input);
    },
  );
  const pendingSuggestions = new WeakMap<Electron.WebContents, AbortController>();
  const planPrefetchScopes = new WeakMap<
    Electron.WebContents,
    { readonly runId: string; readonly controller: AbortController }
  >();
  const completeSuggestion = async <T>(
    contents: Electron.WebContents,
    complete: (target: SessionRef, signal: AbortSignal) => Promise<T>,
  ): Promise<T | Extract<CodeSuggestionResult, { state: "unavailable" }>> => {
    const target = windows.targetForSender(contents);
    if (!target) return { state: "unavailable", message: "Open a thread to get a suggestion." };
    pendingSuggestions.get(contents)?.abort("replaced");
    const controller = new AbortController();
    const abort = () => controller.abort("closed-window");
    const timeout = setTimeout(() => controller.abort("timeout"), 90_000);
    pendingSuggestions.set(contents, controller);
    contents.once("destroyed", abort);
    contents.once("render-process-gone", abort);
    try {
      return await complete(target, controller.signal);
    } finally {
      clearTimeout(timeout);
      contents.removeListener("destroyed", abort);
      contents.removeListener("render-process-gone", abort);
      if (pendingSuggestions.get(contents) === controller) pendingSuggestions.delete(contents);
    }
  };
  const handleSuggestion = mainFrameHandler(windows);
  handleSuggestion(
    desktopIpc.suggestionHistory,
    () => undefined,
    (_, { contents }) => {
      const target = windows.targetForSender(contents);
      return target ? workspace.getSuggestionHistory(target) : [];
    },
  );
  handleSuggestion(
    desktopIpc.recordSuggestionInteraction,
    expectSuggestionInteraction,
    (input, { contents }) => {
      const scope = planPrefetchScopes.get(contents);
      if (input.event.type === "closed" && scope?.runId === input.runId) {
        scope.controller.abort("closed-suggestions");
        planPrefetchScopes.delete(contents);
      }
      const target = windows.targetForSender(contents);
      if (target?.sessionId !== input.sessionId) {
        if (
          input.event.type === "playtest" ||
          input.event.type === "saved-step" ||
          input.event.type === "dismissed-step"
        )
          throw new Error("Return to the original thread to save this step.");
        return;
      }
      return workspace.recordSuggestionHistory(target, [input.runId], input.event);
    },
  );
  handleSuggestion(desktopIpc.clearSuggestionDraft, expectSessionTarget, (target, { contents }) => {
    const current = windows.targetForSender(contents);
    if (current?.sessionId !== target.sessionId || current.workspaceId !== target.workspaceId)
      return;
    return workspace.clearSuggestionDraft(target);
  });
  const suggest = <T>(
    contents: Electron.WebContents,
    prefetch: boolean,
    complete: (target: SessionRef, signal: AbortSignal) => Promise<T>,
    runId?: string,
  ) => {
    if (!prefetch) return completeSuggestion(contents, complete);
    const target = windows.targetForSender(contents);
    if (!target || process.env.PI_APP_TEST_DISABLE_SUGGESTION_PREFETCH === "1") {
      return Promise.resolve({
        state: "unavailable" as const,
        message: "There is no suggestion to prefetch.",
      });
    }
    const timeout = AbortSignal.timeout(60_000);
    if (!runId) return complete(target, timeout);
    let scope = planPrefetchScopes.get(contents);
    if (scope?.runId !== runId) {
      scope?.controller.abort("replaced");
      scope = { runId, controller: new AbortController() };
      planPrefetchScopes.set(contents, scope);
    }
    return complete(target, AbortSignal.any([timeout, scope.controller.signal]));
  };
  handleSuggestion(
    desktopIpc.getCodeSuggestion,
    (raw) => {
      const input = expectRecord(raw, "suggestion request");
      if (
        input.previous !== undefined &&
        (!Array.isArray(input.previous) || input.previous.length > 12)
      ) {
        throw new Error("Invalid previous suggestions.");
      }
      return {
        prefetch: input.prefetch === true,
        sessionId: expectNonEmptyString(input.sessionId, "sessionId"),
        runId: expectSuggestionRunId(input.runId),
        source: expectSuggestionSource(input.source),
        previous: Array.isArray(input.previous) ? input.previous.map(expectSuggestionIdea) : [],
        similarTo:
          input.similarTo === undefined ? undefined : expectSuggestionIdea(input.similarTo),
      };
    },
    (input, { contents }) =>
      suggest(contents, input.prefetch, (target, signal) =>
        target.sessionId === input.sessionId
          ? workspace.getCodeSuggestion(
              target,
              input.source,
              signal,
              input.prefetch ? undefined : input.runId,
              input.previous,
              input.similarTo,
            )
          : Promise.resolve({
              state: "unavailable" as const,
              message: "Return to the original thread to get suggestions.",
            }),
      ),
  );
  const expectPlanRun = (raw: unknown) => ({
    ...expectSuggestionPlanRequest(raw),
    runId: expectSuggestionRunId(expectRecord(raw, "suggestion request").runId),
    prefetch: expectRecord(raw, "suggestion request").prefetch === true,
  });
  handleSuggestion(desktopIpc.planCodeSuggestion, expectPlanRun, (input, { contents }) =>
    suggest(
      contents,
      input.prefetch,
      (target, signal) =>
        workspace.planCodeSuggestion(
          target,
          input,
          signal,
          input.prefetch ? undefined : input.runId,
        ),
      input.runId,
    ),
  );
  const expectBuild = (raw: unknown) => {
    const input = expectRecord(raw, "suggestion build");
    return {
      ...expectPlanRun(raw),
      step: expectSuggestionBuildStep(input.step),
      repairPlaytestId:
        input.repairPlaytestId === undefined
          ? undefined
          : expectSuggestionRunId(input.repairPlaytestId),
      savedStepId:
        input.savedStepId === undefined ? undefined : expectSuggestionRunId(input.savedStepId),
      parallelBasis:
        input.parallelBasis === undefined
          ? undefined
          : expectParallelSuggestionBasis(input.parallelBasis),
    };
  };
  handleSuggestion(desktopIpc.runSuggestionSeparately, expectBuild, (input, { contents }) => {
    const target = windows.targetForSender(contents);
    if (!target || target.sessionId !== input.sessionId)
      throw new Error("Return to the original thread to start this task.");
    return workspace.runSuggestionSeparately(target, input, input.runId);
  });
  handleSuggestion(desktopIpc.buildCodeSuggestion, expectBuild, async (input, { contents }) => {
    const target = windows.targetForSender(contents);
    if (!target || target.sessionId !== input.sessionId)
      return "Return to the original thread to build this step.";
    const message = await workspace.buildCodeSuggestion(target, input, input.runId);
    if (message)
      await workspace.recordSuggestionHistory(target, [input.runId], {
        type: "build-failed",
        message,
      });
    return message;
  });
  mainFrameHandler(windows)(
    desktopIpc.findRustReferences,
    (raw) => {
      const input = expectRecord(raw, "Rust reference request");
      return {
        workspaceId: expectNonEmptyString(input.workspaceId, "workspaceId"),
        sourcePath: expectNonEmptyString(input.sourcePath, "sourcePath"),
        symbol: expectNonEmptyString(input.symbol, "symbol"),
        kind: input.kind === "definitions" ? ("definitions" as const) : ("references" as const),
      };
    },
    ({ workspaceId, sourcePath, symbol, kind }) => {
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      return workspacePath
        ? findRustReferences(workspacePath, sourcePath, symbol, kind)
        : { matches: [], limited: false };
    },
  );
  mainFrameHandler(windows)(
    desktopIpc.showFilePreviewMenu,
    (raw) => {
      const input = expectRecord(raw, "file preview menu");
      return {
        workspaceId: expectNonEmptyString(input.workspaceId, "workspaceId"),
        filePath: expectNonEmptyString(input.filePath, "filePath"),
        selectionText: expectString(input.selectionText, "selectionText"),
        lineWrap: expectBoolean(input.lineWrap, "lineWrap"),
      };
    },
    ({ workspaceId, ...options }, { window }) => {
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (!workspacePath) throw new Error(`Unknown workspace: ${workspaceId}`);
      return showFilePreviewMenu(window, capabilities.editors, {
        workspacePath,
        ...options,
      });
    },
  );
  ipcMain.handle(desktopIpc.getChangedFiles, async (event, rawWorkspaceId: unknown) => {
    windows.windowForSender(event.sender);
    const workspacePath = workspace.getWorkspacePath(
      expectNonEmptyString(rawWorkspaceId, "workspaceId"),
    );
    if (!workspacePath) {
      return {
        state: "unavailable",
        error: {
          code: "workspace-unavailable",
          message: "Changed files are unavailable because this workspace could not be found.",
        },
      } satisfies ChangedFilesResult;
    }
    return capabilities.getChangedFiles(workspacePath);
  });
  ipcMain.handle(
    desktopIpc.getFileDiff,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspacePath = workspace.getWorkspacePath(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
      );
      return workspacePath
        ? capabilities.getFileDiff(workspacePath, expectString(rawFilePath, "filePath"))
        : "";
    },
  );
  ipcMain.handle(
    desktopIpc.stageFile,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown, rawStagingSourcePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (!workspacePath) {
        throw new Error(`Unknown workspace: ${workspaceId}`);
      }
      await capabilities.stageFile(workspacePath, expectString(rawFilePath, "filePath"), {
        sourcePath: expectOptionalString(rawStagingSourcePath, "stagingSourcePath"),
      });
    },
  );
}

async function openOwnedFileInFinder(
  resolvedPath: string | undefined,
  requestedPath: string,
  kind: "skill" | "extension",
): Promise<void> {
  if (!resolvedPath) {
    throw new Error(`Unknown ${kind}: ${requestedPath}`);
  }
  await shell.openPath(path.dirname(resolvedPath));
}

function expectSuggestionSource(raw: unknown): SuggestionSource {
  const input = expectRecord(raw, "suggestion source");
  if (input.kind === "project") {
    if (
      input.intent !== "next-step" &&
      input.intent !== "investigate" &&
      input.intent !== "continue" &&
      input.intent !== "pivot" &&
      input.intent !== "cleanup" &&
      input.intent !== "maintain"
    ) {
      throw new Error("Invalid project suggestion intent.");
    }
    const focus =
      input.focus === undefined ? undefined : expectNonEmptyString(input.focus, "focus").trim();
    if (focus && (focus.length > MAX_SUGGESTION_FOCUS_LENGTH || /[\r\n]/.test(focus))) {
      throw new Error("Invalid suggestion focus.");
    }
    const locationInput =
      input.location === undefined
        ? undefined
        : expectRecord(input.location, "suggestion location");
    const passage =
      input.passage === undefined ? undefined : expectMessageSuggestionSource(input.passage);
    const project: ProjectSuggestionSource = {
      kind: "project",
      intent: input.intent,
      ...(focus ? { focus } : {}),
    };
    if (!locationInput) return { ...project, ...(passage ? { passage } : {}) };
    if (passage) throw new Error("Choose one suggestion source.");
    const { kind } = locationInput;
    if (kind !== "code" && kind !== "file" && kind !== "directory") {
      throw new Error("Invalid suggestion location.");
    }
    const path = expectNonEmptyString(locationInput.path, "path");
    if (path.length > 4096 || path.includes("\0") || path.split("/").includes("..")) {
      throw new Error("Invalid suggestion location.");
    }
    const location: ProjectSuggestionSource["location"] =
      kind === "code"
        ? { ...expectCodeSuggestionSource(locationInput), kind }
        : {
            kind,
            path,
            workspaceId: expectNonEmptyString(locationInput.workspaceId, "workspaceId"),
          };
    return { ...project, location };
  }
  if (input.kind !== "message") return expectCodeSuggestionSource(input);
  return expectMessageSuggestionSource(input);
}

function expectMessageSuggestionSource(raw: unknown): MessageSuggestionSource {
  const input = expectRecord(raw, "message suggestion source");
  const messageId = expectNonEmptyString(input.messageId, "messageId");
  const { start, end } = input;
  if (
    messageId.length > 256 ||
    typeof start !== "number" ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    typeof end !== "number" ||
    !Number.isSafeInteger(end) ||
    end <= start ||
    (input.includeFollowing !== undefined && input.includeFollowing !== true)
  ) {
    throw new Error("Invalid reply passage.");
  }
  return {
    kind: "message",
    messageId,
    start,
    end,
    ...(input.includeFollowing ? { includeFollowing: true } : {}),
  };
}

function expectCodeSuggestionSource(raw: unknown): CodeSuggestionRequest {
  const input = expectRecord(raw, "code suggestion request");
  const path = expectNonEmptyString(input.path, "path");
  const line = input.line;
  const workspaceId = expectNonEmptyString(input.workspaceId, "workspaceId");
  const endLine = input.endLine;
  const codeLine = expectString(input.codeLine, "codeLine");
  const symbol = input.symbol === undefined ? undefined : expectString(input.symbol, "symbol");
  const selection =
    input.selection === undefined ? undefined : expectRecord(input.selection, "code selection");
  let columns: { startColumn: number; endColumn: number } | undefined;
  if (selection) {
    const { startColumn, endColumn } = selection;
    if (
      typeof startColumn !== "number" ||
      !Number.isSafeInteger(startColumn) ||
      startColumn < 0 ||
      typeof endColumn !== "number" ||
      !Number.isSafeInteger(endColumn) ||
      endColumn < 0 ||
      (line === endLine && endColumn <= startColumn)
    ) {
      throw new Error("Invalid code selection.");
    }
    columns = { startColumn, endColumn };
  }
  if (
    path.length > 4096 ||
    typeof line !== "number" ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    typeof endLine !== "number" ||
    !Number.isSafeInteger(endLine) ||
    endLine < line ||
    codeLine.length > 10_000 ||
    (symbol?.length ?? 0) > 128
  )
    throw new Error("Invalid code suggestion request.");
  return {
    path,
    line,
    workspaceId,
    endLine,
    codeLine,
    ...(symbol ? { symbol } : {}),
    ...(columns ? { selection: columns } : {}),
  };
}

function expectSuggestionText(raw: unknown, field: string, maxLength = 150): string {
  const value = expectNonEmptyString(raw, field).trim();
  if (!value || value.length > maxLength || /[\r\n]/.test(value)) {
    throw new Error(`Invalid suggestion ${field}.`);
  }
  return value;
}

function expectSuggestionRunId(raw: unknown): string {
  const id = expectNonEmptyString(raw, "suggestion run");
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
    throw new Error("Invalid suggestion run.");
  return id;
}

function expectSuggestionIdea(raw: unknown) {
  const idea = expectRecord(raw, "suggestion");
  const availability = SUGGESTION_AVAILABILITIES.find(
    (candidate) => candidate === idea.availability,
  );
  return {
    ...(availability ? { availability } : {}),
    title: expectSuggestionText(idea.title, "title", 90),
    description: expectSuggestionText(idea.description, "description", 320),
  };
}

function expectSuggestionChoice(raw: unknown) {
  const choice = expectRecord(raw, "suggestion choice");
  return {
    question: expectSuggestionText(choice.question, "question"),
    answer: expectSuggestionText(choice.answer, "answer"),
  };
}

function expectSuggestionInteraction(raw: unknown) {
  const input = expectRecord(raw, "suggestion interaction");
  const value = expectRecord(input.event, "suggestion interaction event");
  let event: SuggestionInteraction;
  switch (value.type) {
    case "saved-step": {
      const plan = expectSuggestionPlanRequest({ ...value, sessionId: input.sessionId });
      if (
        (value.action === "playtest" && plan.suggestion.availability !== "try-now") ||
        (value.action === "build" &&
          plan.suggestion.availability &&
          plan.suggestion.availability !== "after") ||
        (value.action !== "playtest" && value.action !== "build")
      ) {
        throw new Error("Invalid saved step.");
      }
      event = {
        type: value.type,
        id: expectSuggestionRunId(value.id),
        action: value.action,
        continuePlaytestId: plan.continuePlaytestId,
        source: plan.source,
        suggestion: plan.suggestion,
        choices: plan.choices,
        step: expectSuggestionBuildStep(value.step),
      };
      break;
    }
    case "dismissed-step":
      event = { type: value.type, id: expectSuggestionRunId(value.id) };
      break;
    case "playtest": {
      const suggestion = expectSuggestionIdea(value.suggestion);
      if (
        suggestion.availability !== "try-now" ||
        (value.result !== "works" && value.result !== "still-broken")
      ) {
        throw new Error("Invalid playtest result.");
      }
      event = {
        type: value.type,
        id: expectSuggestionRunId(value.id),
        suggestion,
        step: expectSuggestionBuildStep(value.step),
        result: value.result,
      };
      break;
    }
    case "picked":
      event = { type: value.type, suggestion: expectSuggestionIdea(value.suggestion) };
      break;
    case "answered":
      event = {
        type: value.type,
        choice: expectSuggestionChoice(value.choice),
        previousAnswer:
          value.previousAnswer === undefined
            ? undefined
            : expectSuggestionText(value.previousAnswer, "previous answer"),
      };
      break;
    case "drafted": {
      const text = expectNonEmptyString(value.text, "suggestion draft");
      if (text.length > 60_000) throw new Error("Invalid suggestion draft.");
      event = { type: value.type, text };
      break;
    }
    case "more":
      event = {
        type: value.type,
        similarTo:
          value.similarTo === undefined ? undefined : expectSuggestionIdea(value.similarTo),
      };
      break;
    case "larger":
    case "smaller":
    case "back":
    case "closed":
      event = { type: value.type };
      break;
    default:
      throw new Error("Invalid suggestion interaction.");
  }
  return {
    runId: expectSuggestionRunId(input.runId),
    sessionId: expectNonEmptyString(input.sessionId, "sessionId"),
    event,
  };
}

function expectSuggestionPlanRequest(raw: unknown): CodeSuggestionPlanRequest {
  const input = expectRecord(raw, "suggestion plan");
  if (!Array.isArray(input.choices) || input.choices.length > 60) {
    throw new Error("Invalid suggestion plan.");
  }
  const source = expectSuggestionSource(input.source);
  if (
    input.largerThan !== undefined &&
    (input.smallerThan !== undefined ||
      !("kind" in source) ||
      source.kind !== "project" ||
      source.intent !== "cleanup")
  ) {
    throw new Error("Only a cleanup plan can expand its scope.");
  }
  return {
    sessionId: expectNonEmptyString(input.sessionId, "sessionId"),
    source,
    suggestion: expectSuggestionIdea(input.suggestion),
    choices: (input.choices as unknown[]).map(expectSuggestionChoice),
    ...(input.continuePlaytestId === undefined
      ? {}
      : { continuePlaytestId: expectSuggestionRunId(input.continuePlaytestId) }),
    ...(input.smallerThan === undefined
      ? {}
      : { smallerThan: expectSuggestionBuildStep(input.smallerThan) }),
    ...(input.largerThan === undefined
      ? {}
      : { largerThan: expectSuggestionBuildStep(input.largerThan) }),
  };
}

function expectSuggestionBuildStep(raw: unknown): SuggestionBuildStep {
  const step = expectRecord(raw, "suggestion step");
  return {
    outcome: expectSuggestionText(step.outcome, "outcome", MAX_SUGGESTION_STEP_LENGTH),
    work: expectSuggestionText(step.work, "work", MAX_SUGGESTION_SCOPE_LENGTH),
    verify: expectSuggestionText(step.verify, "verify", MAX_SUGGESTION_STEP_LENGTH),
    ...(step.assumption === undefined
      ? {}
      : {
          assumption: expectSuggestionText(
            step.assumption,
            "assumption",
            MAX_SUGGESTION_STEP_LENGTH,
          ),
        }),
  };
}

function expectParallelSuggestionBasis(raw: unknown) {
  const value = expectRecord(raw, "separate task basis");
  const commit = expectNonEmptyString(value.commit, "checkout commit");
  const workRevision = expectNonEmptyString(value.workRevision, "work revision");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) || !/^[a-f0-9]{64}$/.test(workRevision)) {
    throw new Error("Invalid separate task basis.");
  }
  return { commit, workRevision };
}
