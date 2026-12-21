import type { PromptImage } from "../shared/prompt-images.js";
import type { AgentLoopEvent } from "../shared/agent-loop.js";
import type { AudioTranscriptionResult } from "../shared/audio-transcription.js";
import type { HeartbeatAssistantStatus } from "../shared/heartbeat-assistant.js";
import type { ActiveProvider, OAuthProviderId, ProviderSettings } from "../shared/provider-settings.js";
import type { SchedulerNotificationEvent, SchedulerScheduleSummary } from "../shared/scheduler.js";
import type { AppUpdateSnapshot } from "../shared/app-update.js";
import type { BrowserIpcResult, BrowserPanelState, BrowserPresentation, BrowserViewportUpdate } from "../shared/browser.js";

export type SkillSource = "bundled" | "user";

export type SkillInfo = {
  name: string;
  description: string;
  parameters: unknown;
  filePath: string;
  source: SkillSource;
  installedVersion: string | null;
};

export type SkillUpdateInfo = {
  skillName: string;
  skillFilePath: string;
  sourceUrl: string;
  source: SkillSource;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
};

export type PluginCatalogSourceKind = "official-curated" | "bundled";

export type PluginCatalogInfo = {
  kind: PluginCatalogSourceKind;
  name: string;
  displayName: string;
  marketplacePath: string;
  pluginCount: number;
};

export type PluginInfo = {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  marketplaceName: string;
  marketplacePath: string;
  sourceKind: PluginCatalogSourceKind;
  sourcePath: string | null;
  installed: boolean;
  enabled: boolean;
  installPolicy: "NOT_AVAILABLE" | "AVAILABLE" | "INSTALLED_BY_DEFAULT";
  authPolicy: "ON_INSTALL" | "ON_USE";
  category: string | null;
  capabilities: string[];
  featured: boolean;
  installedVersion: string | null;
  installedAt: number | null;
  userInstalled: boolean;
};

export type PluginAppInfo = {
  id: string;
  name: string;
  description: string | null;
  installUrl: string | null;
  needsAuth: boolean;
};

export type PluginReadInfo = {
  plugin: PluginInfo;
  apps: PluginAppInfo[];
};

export type PluginMarketplaceLoadError = {
  marketplacePath: string;
  message: string;
};

export type PluginListState = {
  catalogs: PluginCatalogInfo[];
  marketplacePlugins: PluginInfo[];
  installedPlugins: PluginInfo[];
  marketplaceLoadErrors: PluginMarketplaceLoadError[];
  remoteSyncError: string | null;
};

export type AuthPhase =
  | "unauthenticated"
  | "auth_in_progress"
  | "awaiting_code"
  | "authenticated"
  | "auth_failed";

export type AuthState = {
  phase: AuthPhase;
  provider: OAuthProviderId;
  message: string;
  authUrl: string | null;
  updatedAt: number;
  debug: {
    codexAuthPath: string;
    codexAuthFileExists: boolean;
    authMode: string | null;
    hasAccessToken: boolean;
    hasRefreshToken: boolean;
    hasOpenAiApiKey: boolean;
    hasStoredApiKey: boolean;
    isChatGptAuthenticated: boolean;
  lastCodexAuthReadError: string | null;
  };
};

export type ListedModel = {
  id: string;
  displayName: string;
};

export type { ActiveProvider, ProviderSettings };

export type AssistantToolProgress = {
  toolName: string;
  label?: string;
  detail?: string;
};

export type AssistantProgress = {
  statusLines: string[];
  thinkingText?: string;
  tools: AssistantToolProgress[];
  pendingLabel?: string;
};

export type ChoiceResponseId = { conversationId?: string; threadId: string; itemId: string };

/** State of an assistant message's choice buttons (Issue #58). Absent = plain text, no buttons. */
export type ChoiceButtonsState = {
  displayText: string;
  choices: string[];
  /** "pending" (clickable) only for the live, still-current set; absent/other states render read-only. */
  state?: "pending" | "selecting" | "selected" | "failed" | "expired";
  selectedChoiceIndex?: number;
  responseId?: ChoiceResponseId;
};

export type Message = {
  images?: PromptImage[];
  id: string;
  createdAt: number;
  requestId?: string;
  role: "user" | "assistant" | "system" | "error";
  text: string;
  persisted?: boolean;
  pending?: boolean;
  progress?: AssistantProgress;
  choiceButtons?: ChoiceButtonsState;
};

export type Session = {
  historyPage?: import("../shared/conversation-history-window.js").HistoryPageInfo;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  hasUnread?: boolean;
  isPinned?: boolean;
  backendSessionId?: string;
  messages: Message[];
};

declare global {
  interface Window {
    lilto: {
      submitPrompt: (
        text: string,
        conversationId?: string | null,
        backendSessionId?: string | null,
        options?: { silent?: boolean; freshContext?: boolean; images?: PromptImage[] }
      ) => Promise<
        | { ok: true; requestId: string; response: { text: string; choices?: string[]; displayText?: string; responseId?: ChoiceResponseId } }
        | { ok: false; requestId?: string; error?: { code?: string; message?: string; retryable?: boolean } }
      >;
      abortPrompt: (conversationId: string) => Promise<{ ok: boolean }>;
      steerPrompt: (text: string, conversationId: string, images?: PromptImage[]) => Promise<
        | { ok: true }
        | { ok: false; error: { code: string; message: string } }
      >;
      listConversations: () => Promise<
        | { ok: true; conversations: Session[] }
        | { ok: false; error: { code: string; message: string } }
      >;
      readConversation: (conversationId: string, page?: import("../shared/conversation-history-window.js").HistoryPageRequest) => Promise<
        | { ok: true; conversation: Session }
        | { ok: false; error: { code: string; message: string } }
      >;
      createConversation: (title?: string) => Promise<
        | { ok: true; conversation: Session }
        | { ok: false; error: { code: string; message: string } }
      >;
      renameConversation: (conversationId: string, title: string) => Promise<
        | { ok: true }
        | { ok: false; error: { code: string; message: string } }
      >;
      archiveConversation: (conversationId: string) => Promise<
        | { ok: true; warning?: { code: string; message: string } }
        | { ok: false; error: { code: string; message: string } }
      >;
      deleteConversation: (conversationId: string) => Promise<
        | { ok: true; warning?: { code: string; message: string } }
        | { ok: false; error: { code: string; message: string } }
      >;
      setConversationPinned: (conversationId: string, isPinned: boolean) => Promise<
        | { ok: true; isPinned: boolean }
        | { ok: false; error: { code: string; message: string } }
      >;
      getAgentsFile: () => Promise<{ ok: true; path: string; exists: boolean }>;
      openAgentsFile: () => Promise<
        | { ok: true; path: string; created: boolean }
        | { ok: false; error: { code: string; message: string }; path: string }
      >;
      openExternalUrl: (
        url: string
      ) => Promise<
        | { ok: true }
        | { ok: false; error: { code: "INVALID_REQUEST" | "INVALID_URL" | "UNSUPPORTED_PROTOCOL"; message: string } }
      >;
      startClaudeOauth: () => Promise<{ ok: boolean; state: AuthState }>;
      submitAuthCode: (
        code: string
      ) => Promise<
        | { ok: true; state: AuthState }
        | { ok: false; error: { code: string; message: string } }
      >;
      getAuthState: () => Promise<AuthState>;
      listModels: (
        payload: unknown
      ) => Promise<
        | { ok: true; models: ListedModel[] }
        | { ok: false; error: { code: string; message: string } }
      >;
      getProviderSettings: () => Promise<ProviderSettings>;
      getHeartbeatStatus: () => Promise<HeartbeatAssistantStatus>;
      saveProviderSettings: (
        settings: ProviderSettings
      ) => Promise<
        | { ok: true; state: ProviderSettings }
        | { ok: false; error: { code: string; message: string } }
      >;
      saveProviderModel: (
        payload: { expectedActiveProvider: ActiveProvider; modelId: string }
      ) => Promise<
        | { ok: true; state: ProviderSettings }
        | { ok: false; error: { code: string; message: string } }
      >;
      listSchedules: () => Promise<
        | { ok: true; schedules: SchedulerScheduleSummary[] }
        | { ok: false; error: { code: string; message: string } }
      >;
      deleteSchedule: (id: string) => Promise<
        | { ok: true }
        | { ok: false; error: { code: string; message: string } }
      >;
      showSchedulerNotification: (message: string, conversationId?: string | null) => Promise<
        | { ok: true }
        | { ok: false; error: { code: string; message: string } }
      >;
      listPlugins: (payload?: { forceRemoteSync?: boolean }) => Promise<
        | { ok: true; state: PluginListState; message?: string }
        | { ok: false; error: { code: string; message: string }; state?: PluginListState }
      >;
      readPlugin: (payload: { marketplacePath: string; pluginName: string }) => Promise<
        | { ok: true; plugin: PluginInfo; apps: PluginAppInfo[] }
        | { ok: false; error: { code: string; message: string } }
      >;
      installPlugin: (payload: {
        marketplacePath: string;
        pluginName: string;
        sourceKind: PluginCatalogSourceKind;
      }) => Promise<
        | { ok: true; state: PluginListState; message?: string }
        | { ok: false; error: { code: string; message: string }; state?: PluginListState }
      >;
      uninstallPlugin: (payload: { pluginId: string; sourceKind?: PluginCatalogSourceKind }) => Promise<
        | { ok: true; state: PluginListState; message?: string }
        | { ok: false; error: { code: string; message: string }; state?: PluginListState }
      >;
      setupWindowsSandbox: (
        payload: { mode: "unelevated" | "elevated" }
      ) => Promise<
        | { ok: true; mode: "unelevated" | "elevated"; message: string }
        | { ok: false; error: { code: string; message: string; retryable: boolean } }
      >;
      listSkills: () => Promise<{ ok: true; skills: SkillInfo[] } | { ok: false; error: string }>;
      installSkill: (url: string) => Promise<{ ok: true; installedSkills: string[] } | { ok: false; error: string }>;
      installSkillFromSource: (source: string) => Promise<{ ok: true; output: string } | { ok: false; error: string }>;
      uninstallSkill: (filePath: string) => Promise<{ ok: true } | { ok: false; error: string }>;
      checkSkillUpdates: () => Promise<SkillUpdateInfo[]>;
      transcribeAudio: (audioData: Uint8Array) => Promise<AudioTranscriptionResult>;
      startNativeDictation: () => Promise<
        | { ok: true }
        | { ok: false; error: { code: string; message: string; retryable: boolean } }
      >;
      finishNativeDictation: () => Promise<AudioTranscriptionResult>;
      cancelNativeDictation: () => Promise<{ ok: true }>;
      browser: {
        getState: () => Promise<BrowserIpcResult>;
        setPresentation: (presentation: BrowserPresentation) => Promise<BrowserIpcResult>;
        updateViewport: (update: BrowserViewportUpdate) => Promise<BrowserIpcResult>;
        navigate: (url: string) => Promise<BrowserIpcResult>;
        back: () => Promise<BrowserIpcResult>;
        forward: () => Promise<BrowserIpcResult>;
        reload: () => Promise<BrowserIpcResult>;
        openExternal: () => Promise<BrowserIpcResult>;
        takeControl: () => Promise<BrowserIpcResult>;
        allowAgentControl: () => Promise<BrowserIpcResult>;
        onStateChanged: (listener: (state: BrowserPanelState) => void) => () => void;
      };
      getPlatform: () => string;
      getAppUpdateState: () => Promise<AppUpdateSnapshot>;
      checkAppUpdate: () => Promise<void>;
      downloadAppUpdate: () => Promise<void>;
      installAppUpdate: () => Promise<void>;
      onAppUpdateState: (listener: (state: AppUpdateSnapshot) => void) => () => void;
      onAppUpdateOpen: (listener: () => void) => () => void;
      onAgentLoopEvent: (listener: (event: AgentLoopEvent) => void) => () => void;
      onSchedulerNotification: (listener: (event: SchedulerNotificationEvent) => void) => () => void;
      onAuthStateChanged: (listener: (state: AuthState) => void) => () => void;
      onFocusComposer: (listener: () => void) => () => void;
      onOpenConversation: (listener: (conversationId: string) => void) => () => void;
    };
  }
}
