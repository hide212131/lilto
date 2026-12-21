import type { PromptImage } from "./shared/prompt-images";
import { contextBridge, ipcRenderer } from "electron";
import type { AgentLoopEvent } from "./shared/agent-loop";
import type { AudioTranscriptionResult } from "./shared/audio-transcription";
import type { HeartbeatAssistantStatus } from "./shared/heartbeat-assistant";
import type { SchedulerNotificationEvent, SchedulerScheduleSummary } from "./shared/scheduler";
import type { AppUpdateSnapshot } from "./shared/app-update";
import type { BrowserIpcResult, BrowserPanelState, BrowserPresentation, BrowserViewportUpdate } from "./shared/browser";

const AGENT_LOOP_EVENT_CHANNEL = "agent:loopEvent";
const SCHEDULER_NOTIFICATION_CHANNEL = "scheduler:notification";
const APP_UPDATE_STATE_CHANNEL = "app-update:state";
const APP_UPDATE_OPEN_CHANNEL = "app-update:open";
// Sandboxed preload cannot require local modules; keep in sync with BROWSER_IPC (tested).
const BROWSER_STATE_CHANGED_CHANNEL = "browser:stateChanged";

contextBridge.exposeInMainWorld("lilto", {
  submitPrompt: async (
    text: string,
    conversationId?: string | null,
    backendSessionId?: string | null,
    options?: { silent?: boolean; freshContext?: boolean; images?: PromptImage[] }
  ) =>
    ipcRenderer.invoke("agent:submitPrompt", {
      text,
      conversationId,
      backendSessionId,
      silent: options?.silent === true,
      freshContext: options?.freshContext === true,
      images: options?.images
    }),
  abortPrompt: async (conversationId: string) => ipcRenderer.invoke("agent:abort", { conversationId }),
  steerPrompt: async (text: string, conversationId: string, images?: PromptImage[]) =>
    ipcRenderer.invoke("agent:steerPrompt", { text, conversationId, images }),
  listConversations: async () => ipcRenderer.invoke("conversations:list"),
  readConversation: async (conversationId: string, page?: import("./shared/conversation-history-window").HistoryPageRequest) => ipcRenderer.invoke("conversations:read", { conversationId, page }),
  createConversation: async (title?: string) => ipcRenderer.invoke("conversations:create", { title }),
  renameConversation: async (conversationId: string, title: string) =>
    ipcRenderer.invoke("conversations:rename", { conversationId, title }),
  archiveConversation: async (conversationId: string) =>
    ipcRenderer.invoke("conversations:archive", { conversationId }),
  deleteConversation: async (conversationId: string) =>
    ipcRenderer.invoke("conversations:delete", { conversationId }),
  setConversationPinned: async (conversationId: string, isPinned: boolean) =>
    ipcRenderer.invoke("conversations:setPinned", { conversationId, isPinned }),
  getAgentsFile: async () => ipcRenderer.invoke("app:getAgentsFile"),
  openAgentsFile: async () => ipcRenderer.invoke("app:openAgentsFile"),
  openExternalUrl: async (url: string) => ipcRenderer.invoke("app:openExternal", { url }),
  startClaudeOauth: async () => ipcRenderer.invoke("auth:startClaudeOauth"),
  submitAuthCode: async (code: string) => ipcRenderer.invoke("auth:submitCode", { code }),
  getAuthState: async () => ipcRenderer.invoke("auth:getState"),
  listModels: async (payload: unknown) => ipcRenderer.invoke("models:list", payload),
  getProviderSettings: async () => ipcRenderer.invoke("providers:getSettings"),
  saveProviderSettings: async (settings: unknown) => ipcRenderer.invoke("providers:saveSettings", settings),
  saveProviderModel: async (payload: { expectedActiveProvider: string; modelId: string }) =>
    ipcRenderer.invoke("providers:saveModel", payload),
  getHeartbeatStatus: async (): Promise<HeartbeatAssistantStatus> => ipcRenderer.invoke("heartbeat:getStatus"),
  listSchedules: async (): Promise<
    | { ok: true; schedules: SchedulerScheduleSummary[] }
    | { ok: false; error: { code: string; message: string } }
  > => ipcRenderer.invoke("scheduler:list"),
  deleteSchedule: async (id: string): Promise<
    | { ok: true }
    | { ok: false; error: { code: string; message: string } }
  > => ipcRenderer.invoke("scheduler:delete", { id }),
  showSchedulerNotification: async (message: string, conversationId?: string | null): Promise<
    | { ok: true }
    | { ok: false; error: { code: string; message: string } }
  > => ipcRenderer.invoke("scheduler:showNotification", { message, conversationId }),
  listPlugins: async (payload?: { forceRemoteSync?: boolean }) => ipcRenderer.invoke("plugins:list", payload ?? {}),
  readPlugin: async (payload: { marketplacePath: string; pluginName: string }) =>
    ipcRenderer.invoke("plugins:read", payload),
  installPlugin: async (payload: { marketplacePath: string; pluginName: string; sourceKind: "official-curated" | "bundled" }) =>
    ipcRenderer.invoke("plugins:install", payload),
  uninstallPlugin: async (payload: { pluginId: string; sourceKind?: "official-curated" | "bundled" }) =>
    ipcRenderer.invoke("plugins:uninstall", payload),
  setupWindowsSandbox: async (payload: unknown) => ipcRenderer.invoke("windowsSandbox:setup", payload),
  listSkills: async () => ipcRenderer.invoke("skills:list"),
  installSkill: async (url: string) => ipcRenderer.invoke("skills:install", { url }),
  installSkillFromSource: async (source: string) => ipcRenderer.invoke("skills:install", { source }),
  uninstallSkill: async (filePath: string) => ipcRenderer.invoke("skills:uninstall", { filePath }),
  checkSkillUpdates: async () => ipcRenderer.invoke("skills:checkUpdates"),
  transcribeAudio: async (audioData: Uint8Array): Promise<AudioTranscriptionResult> =>
    ipcRenderer.invoke("audio:transcribe", { audioData }),
  startNativeDictation: async () => ipcRenderer.invoke("audio:startNativeDictation"),
  finishNativeDictation: async (): Promise<AudioTranscriptionResult> => ipcRenderer.invoke("audio:finishNativeDictation"),
  cancelNativeDictation: async () => ipcRenderer.invoke("audio:cancelNativeDictation"),
  browser: {
    getState: (): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:getState"),
    setPresentation: (presentation: BrowserPresentation): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:setPresentation", presentation),
    updateViewport: (update: BrowserViewportUpdate): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:updateViewport", update),
    navigate: (url: string): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:navigate", { url }),
    back: (): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:back"),
    forward: (): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:forward"),
    reload: (): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:reload"),
    openExternal: (): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:openExternal"),
    takeControl: (): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:takeControl"),
    allowAgentControl: (): Promise<BrowserIpcResult> => ipcRenderer.invoke("browser:allowAgentControl"),
    onStateChanged: (listener: (state: BrowserPanelState) => void) => {
      const wrapped = (_event: unknown, state: BrowserPanelState) => listener(state);
      ipcRenderer.on(BROWSER_STATE_CHANGED_CHANNEL, wrapped);
      return () => ipcRenderer.removeListener(BROWSER_STATE_CHANGED_CHANNEL, wrapped);
    }
  },
  getPlatform: () => process.platform,
  getAppUpdateState: (): Promise<AppUpdateSnapshot> => ipcRenderer.invoke("app-update:get-state"),
  checkAppUpdate: (): Promise<void> => ipcRenderer.invoke("app-update:check"),
  downloadAppUpdate: (): Promise<void> => ipcRenderer.invoke("app-update:download"),
  installAppUpdate: (): Promise<void> => ipcRenderer.invoke("app-update:install"),
  onAppUpdateState: (listener: (state: AppUpdateSnapshot) => void) => {
    const wrapped = (_event: unknown, state: AppUpdateSnapshot) => listener(state);
    ipcRenderer.on(APP_UPDATE_STATE_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(APP_UPDATE_STATE_CHANNEL, wrapped);
  },
  onAppUpdateOpen: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on(APP_UPDATE_OPEN_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(APP_UPDATE_OPEN_CHANNEL, wrapped);
  },
  onAgentLoopEvent: (listener: (event: AgentLoopEvent) => void) => {
    const wrapped = (_event: unknown, event: AgentLoopEvent) => listener(event);
    ipcRenderer.on(AGENT_LOOP_EVENT_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(AGENT_LOOP_EVENT_CHANNEL, wrapped);
  },
  onSchedulerNotification: (listener: (event: SchedulerNotificationEvent) => void) => {
    const wrapped = (_event: unknown, event: SchedulerNotificationEvent) => listener(event);
    ipcRenderer.on(SCHEDULER_NOTIFICATION_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(SCHEDULER_NOTIFICATION_CHANNEL, wrapped);
  },
  onAuthStateChanged: (listener: (state: unknown) => void) => {
    const wrapped = (_event: unknown, state: unknown) => listener(state);
    ipcRenderer.on("auth:stateChanged", wrapped);
    return () => ipcRenderer.removeListener("auth:stateChanged", wrapped);
  },
  onFocusComposer: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on("app:focusComposer", wrapped);
    return () => ipcRenderer.removeListener("app:focusComposer", wrapped);
  },
  onOpenConversation: (listener: (conversationId: string) => void) => {
    const wrapped = (_event: unknown, conversationId: string) => listener(conversationId);
    ipcRenderer.on("app:openConversation", wrapped);
    return () => ipcRenderer.removeListener("app:openConversation", wrapped);
  }
});
