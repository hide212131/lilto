import type { PromptImage } from "../shared/prompt-images.js";
import { LitElement, html, css, unsafeCSS } from "lit";
import { customElement, property, query } from "lit/decorators.js";
import {
  buildHeartbeatAssistantSessionTitle,
  heartbeatSessionDateKeyFromSessionId,
  isHeartbeatAssistantSessionId,
  HEARTBEAT_ASSISTANT_SESSION_ID,
  HEARTBEAT_INTERNAL_SCHEDULE_ID
} from "../shared/heartbeat-assistant.js";
import type { AuthState, ListedModel, ProviderSettings, Message, AssistantProgress, AssistantToolProgress, Session } from "./types.js";
import type { OAuthProviderId } from "../shared/provider-settings.js";
import { buildModelOptions } from "./model-options.js";
import type { ModelListState } from "./components/composer.js";
import {
  buildConditionalSchedulerFollowUpPrompt,
  parseSchedulerNotificationDecision,
  shouldRunConditionalSchedulerFollowUp
} from "../shared/scheduler-follow-up.js";
import type { SchedulerNotificationEvent, SchedulerScheduleSummary } from "../shared/scheduler.js";
import type { AppUpdateSnapshot } from "../shared/app-update.js";
import { SessionActionRunner, type SessionActionKind } from "./session-actions.js";
import "./components/top-bar.js";
import "./components/message-list.js";
import "./components/composer.js";
import "./components/settings-modal.js";
import "./components/chat-history.js";
import "./components/browser-panel.js";
import type { LiltBrowserPanel } from "./components/browser-panel.js";
import { BrowserLayoutSync, clampPreferredWidth, loadPreferredPanelWidth, savePreferredPanelWidth } from "./browser-layout.js";
import { resolvePanelLayout } from "../shared/browser-layout.js";
import {
  BROWSER_CHAT_MIN_WIDTH,
  BROWSER_PANEL_KEY_STEP,
  BROWSER_PANEL_MAX_WIDTH,
  BROWSER_PANEL_MIN_WIDTH,
  type BrowserPanelState
} from "../shared/browser.js";
import type { LiltMessageList } from "./components/message-list.js";
import type { LiltComposer } from "./components/composer.js";
import type { LiltChatHistory } from "./components/chat-history.js";
import type { AgentLoopEvent, LoopState } from "../shared/agent-loop.js";
import { createInitialLoopState, reduceLoopState } from "../shared/agent-loop.js";
import { ConversationHistoryWindow, type HistoryDirection } from "../shared/conversation-history-window.js";
import { mergeSessionMessages } from "../shared/conversation-message-merge.js";
import { ActivityPreviewLoader, type ActivityPreview } from "./sidebar-activity.js";

const SIDEBAR_WIDTH_STORAGE_KEY = "lilto-sidebar-width";
const DEFAULT_SIDEBAR_WIDTH = 272;
const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 480;

type StoredSession = Partial<Session> & Pick<Session, "id" | "title">;
type CompletedForegroundResponse = {
  conversationId: string;
  messageId: string;
  progress?: AssistantProgress;
  toolCallIds: Set<string>;
};

type ConversationRun = {
  conversationId: string;
  pendingAssistantMessageId: string;
  requestId: string | null;
  responseReceived: boolean;
  toolCallIds: Set<string>;
  statusLines: string[];
  thinkingText: string;
  toolProgress: AssistantToolProgress[];
  pendingLabel: string;
  loopState: LoopState;
};

@customElement("lilt-app")
export class LiltApp extends LitElement {
  @property({ type: Object }) authState: AuthState | null = null;
  @property({ type: Object }) providerSettings: ProviderSettings = {
    activeProvider: "oauth",
    oauthProvider: "openai-codex",
    oauthModelId: "",
    customProvider: {
      name: "OpenAI API Key",
      baseUrl: "",
      apiKey: "",
      modelId: ""
    },
    networkProxy: {
      useProxy: false
    },
    windowsSandbox: {
      mode: "off",
      privateDesktop: true
    },
    chatSettings: {
      enterToSend: false,
      globalShortcut: "CommandOrControl+L",
      showToolExecutionDetails: false
    },
    heartbeatSettings: {
      enabled: false,
      filePath: "",
      intervalMinutes: 30,
      showDesktopNotifications: true
    },
    browserSettings: {
      enabled: true,
      autoOpenOnToolUse: true,
      evaluateEnabled: false
    },
    updatedAt: Date.now()
  };
  @property({ type: Array }) messages: Message[] = [];
  @property({ type: Boolean }) isSending = false;
  @property({ type: Boolean }) settingsOpen = false;
  @property({ type: Boolean }) updateDialogOpen = false;
  @property({ type: Object }) updateState: AppUpdateSnapshot | null = null;
  @property({ type: Object }) loopState: LoopState = createInitialLoopState();
  @property({ type: Boolean }) sidebarOpen = false;
  @property({ type: Number }) sidebarWidth = DEFAULT_SIDEBAR_WIDTH;
  @property({ type: Array }) sessions: Session[] = [];
  @property({ type: Array }) schedules: SchedulerScheduleSummary[] = [];
  @property() activeSessionId: string | null = null;
  @property({ type: Boolean }) sidebarActivityMode = false;
  @property({ attribute: false }) private _busySessionIds: string[] = [];
  @property({ attribute: false }) private _pinningSessionIds: string[] = [];
  @property() private _sessionActionError = "";
  @property({ attribute: false }) activityPreviews: Record<string, ActivityPreview> = {};
  @property({ attribute: false }) browserState: BrowserPanelState | null = null;
  @property({ type: Boolean }) browserOpen = false;
  @property({ type: Number }) browserPreferredWidth = loadPreferredPanelWidth();
  @property({ type: Number }) browserEffectiveWidth = 0;
  @property({ type: Boolean }) browserTooNarrow = false;
  @property({ type: Boolean }) private _browserResizing = false;
  @property({ attribute: false }) private _models: ListedModel[] = [];
  @property({ attribute: false }) private _modelListState: ModelListState = "pending";
  @property({ attribute: false }) private _modelListMessage = "";
  @property({ type: Boolean }) private _modelSaving = false;
  @property({ type: Boolean }) private _settingsShowing = false;

  @query(".body") private _body!: HTMLDivElement;
  @query("lilt-composer") private _composer!: LiltComposer;
  @query("lilt-chat-history") private _chatHistory?: LiltChatHistory;
  @query("lilt-browser-panel") private _browserPanel?: LiltBrowserPanel;
  private _browserLayout: BrowserLayoutSync | null = null;
  private _unsubscribeBrowserListener: (() => void) | null = null;
  private _bodyResizeObserver: ResizeObserver | null = null;

  private _unsubscribeAuthListener: (() => void) | null = null;
  private _unsubscribeLoopListener: (() => void) | null = null;
  private _unsubscribeSchedulerListener: (() => void) | null = null;
  private _unsubscribeFocusListener: (() => void) | null = null;
  private _unsubscribeOpenConversationListener: (() => void) | null = null;
  private _unsubscribeAppUpdateListener: (() => void) | null = null;
  private _unsubscribeAppUpdateOpenListener: (() => void) | null = null;
  private _modelFetchKey: string | null = null;
  private _modelFetchGeneration = 0;
  private _modelSaveInFlight: Promise<unknown> | null = null;
  private _conversationRuns = new Map<string, ConversationRun>();
  private _conversationLoopStates = new Map<string, LoopState>();
  private _completedForegroundRequests = new Map<string, CompletedForegroundResponse | null>();
  private _sessionActions = new SessionActionRunner({
    findSession: (id) => this.sessions.find((session) => session.id === id),
    isRunning: (id) => this._conversationRuns.has(id),
    getSchedules: () => this.schedules,
    refreshSchedules: () => this._loadSchedules(),
    confirm: (message) => globalThis.confirm(message),
    invoke: (kind, backendId) => kind === "archive"
      ? window.lilto.archiveConversation(backendId)
      : window.lilto.deleteConversation(backendId),
    onSuccess: (session) => this._afterSessionRemoved(session.id),
    onFailure: (message) => { this._sessionActionError = message; },
    clearFailure: () => { this._sessionActionError = ""; },
    onBusyChange: (ids) => { this._busySessionIds = ids; },
    onCancelled: (id) => this._chatHistory?.focusMenuButton(id)
  });
  private _messageSeq = 0;
  private _navigationVersion = 0;
  @query("lilt-message-list") private _messageList!: LiltMessageList;
  private _historyWindow = new ConversationHistoryWindow<Message>();
  private _historyRequest: object | null = null;
  @property({ type: Boolean }) private _historyLoading = false;
  @property() private _historyError = "";
  private _creatingConversation = false;

  private _currentSessionId: string | null = null;
  private _seenSchedulerNotifications = new Map<string, number>();
  private _activityPreviewLoader: ActivityPreviewLoader | null = null;
  private _isResizingSidebar = false;
  private _onSidebarResize = (event: PointerEvent) => {
    if (!this._isResizingSidebar) return;
    const nextWidth = this._clampSidebarWidth(event.clientX - this._body.getBoundingClientRect().left);
    if (nextWidth === this.sidebarWidth) return;
    this.sidebarWidth = nextWidth;
  };
  private _stopSidebarResize = () => {
    if (!this._isResizingSidebar) return;
    this._isResizingSidebar = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    window.removeEventListener("pointermove", this._onSidebarResize);
    window.removeEventListener("pointerup", this._stopSidebarResize);
    this._saveSidebarWidth();
  };

  private _getActiveSession(): Session | null {
    if (!this._currentSessionId) {
      return null;
    }
    return this.sessions.find((session) => session.id === this._currentSessionId) ?? null;
  }

  static styles = css`
    .update-backdrop { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 24px; background: rgb(0 0 0 / 42%); }
    .update-dialog { width: min(420px, 100%); padding: 24px; border: 1px solid var(--border-color, #d8d8d8); border-radius: 14px; background: var(--surface-color, #fff); color: var(--text-color, #222); box-shadow: 0 16px 48px rgb(0 0 0 / 20%); }
    .update-dialog h2 { margin: 0 0 12px; font-size: 18px; }
    .update-dialog p { line-height: 1.5; }
    .update-dialog progress { width: 100%; }
    .update-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 20px; }
    .update-actions button { min-height: 36px; padding: 0 12px; }
    :host {
      display: flex;
      flex-direction: column;
      height: 100vh;
      font-family: "Hiragino Sans", "Yu Gothic", sans-serif;
      background: var(--bg, #f3f3f4);
      color: var(--text, #1f2328);
    }
    .body {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: row;
      overflow: hidden;
    }
    lilt-chat-history {
      flex-shrink: 0;
      transition: width 0.2s ease, min-width 0.2s ease;
    }
    .body.resizing lilt-chat-history {
      transition: none;
    }
    lilt-chat-history[hidden] {
      display: none;
    }
    .sidebar-resizer {
      flex: 0 0 10px;
      align-self: stretch;
      cursor: col-resize;
      position: relative;
      background: transparent;
      border: 0;
      padding: 0;
      margin: 0 -4px 0 0;
      z-index: 1;
    }
    .sidebar-resizer::before {
      content: "";
      position: absolute;
      top: 0;
      bottom: 0;
      left: 4px;
      width: 1px;
      background: rgba(31, 35, 40, 0.08);
      transition: background 0.12s ease;
    }
    .sidebar-resizer:hover::before,
    .body.resizing .sidebar-resizer::before {
      background: #d29a00;
    }
    .main.with-browser { min-width: ${unsafeCSS(String(BROWSER_CHAT_MIN_WIDTH))}px; }
    .browser-resizer {
      flex: 0 0 6px;
      align-self: stretch;
      cursor: col-resize;
      position: relative;
      background: transparent;
    }
    .browser-resizer::before { content: ""; position: absolute; top: 0; bottom: 0; left: 2px; width: 1px; background: rgba(31, 35, 40, 0.12); }
    .browser-resizer:hover::before, .browser-resizer:focus-visible::before, .body.resizing-browser .browser-resizer::before { background: #d29a00; width: 2px; left: 2px; }
    .browser-resizer:focus-visible { outline: 2px solid #4169e1; outline-offset: -2px; }
    lilt-browser-panel { flex: 0 0 auto; }
    .browser-narrow-notice { padding: 6px 12px; font-size: 12px; background: #fff7e0; border-bottom: 1px solid #e8d9a8; }
    .main {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      overflow: hidden;
    }
    .stage {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      margin: 0;
      overflow: hidden;
    }
  `;

  connectedCallback() {
    super.connectedCallback();
    this._activityPreviewLoader = new ActivityPreviewLoader(
      (id) => window.lilto.readConversation(id),
      (id, preview) => {
        const session = this.sessions.find((entry) => entry.id === id);
        if (preview && (!session || session.updatedAt !== preview.updatedAt)) return;
        const next = { ...this.activityPreviews };
        if (preview) next[id] = preview;
        else delete next[id];
        this.activityPreviews = next;
      }
    );
    void this._loadSessions().then(async () => {
      await this.updateComplete;
      const sessionId = localStorage.getItem("lilto.composer-active-session.v1");
      if (!this._currentSessionId && sessionId) await this._openConversation(sessionId);
    });
    void this._loadSchedules();
    this._loadSidebarWidth();
    void this._hydrateBrowser();
    void this._hydrate();
    this._unsubscribeAuthListener = window.lilto.onAuthStateChanged((state) => {
      this.authState = state;
      this._syncSendability();
      this._refreshModelList();
    });
    this._unsubscribeLoopListener = window.lilto.onAgentLoopEvent((event) => {
      this._onLoopEvent(event);
    });
    this._unsubscribeSchedulerListener = window.lilto.onSchedulerNotification((event) => {
      this._onSchedulerNotification(event);
    });
    this._unsubscribeFocusListener = window.lilto.onFocusComposer(() => {
      void this.updateComplete.then(() => {
        this._composer?.focusInput();
      });
    });
    this._unsubscribeOpenConversationListener = window.lilto.onOpenConversation((conversationId) => {
      void this._openConversation(conversationId);
    });
    this._unsubscribeAppUpdateListener = window.lilto.onAppUpdateState((state) => this._onAppUpdateState(state));
    this._unsubscribeAppUpdateOpenListener = window.lilto.onAppUpdateOpen(() => { void this._showUpdateDialog(); });
    void window.lilto.getAppUpdateState().then((state) => this._onAppUpdateState(state));
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._stopSidebarResize();
    this._unsubscribeAuthListener?.();
    this._unsubscribeLoopListener?.();
    this._unsubscribeSchedulerListener?.();
    this._unsubscribeFocusListener?.();
    this._unsubscribeOpenConversationListener?.();
    this._unsubscribeAppUpdateListener?.();
    this._unsubscribeAppUpdateOpenListener?.();
    this._unsubscribeBrowserListener?.();
    this._unsubscribeBrowserListener = null;
    this._bodyResizeObserver?.disconnect();
    this._bodyResizeObserver = null;
    this._browserLayout?.detach();
    this._browserLayout = null;
    this._stopBrowserResize();
    this._unsubscribeAuthListener = null;
    this._unsubscribeLoopListener = null;
    this._unsubscribeSchedulerListener = null;
    this._unsubscribeFocusListener = null;
    this._unsubscribeOpenConversationListener = null;
    this._unsubscribeAppUpdateListener = null;
    this._unsubscribeAppUpdateOpenListener = null;
  }

  protected firstUpdated() {
    this._browserLayout = new BrowserLayoutSync(
      () => this._browserPanel?.viewportElement ?? null,
      () => this._browserPresentation(),
      (update) => { void window.lilto.browser.updateViewport(update); }
    );
    this._browserLayout.attach();
    if (this.browserState) this._browserLayout.setSync(this.browserState.rendererEpoch, this.browserState.layoutRevision);
    if (this._body) {
      this._bodyResizeObserver = new ResizeObserver(() => this._recomputeBrowserLayout());
      this._bodyResizeObserver.observe(this._body);
    }
  }

  protected updated(changedProperties: Map<PropertyKey, unknown>) {
    super.updated(changedProperties);
    for (const key of ["settingsOpen", "updateDialogOpen", "browserOpen", "sidebarOpen", "sidebarWidth", "browserPreferredWidth", "browserEffectiveWidth", "browserState", "_browserResizing"]) {
      if (changedProperties.has(key)) {
        this._recomputeBrowserLayout();
        this._browserLayout?.schedule();
        break;
      }
    }
    const previousUpdateState = changedProperties.get("updateState") as AppUpdateSnapshot | undefined;
    const stateChanged = changedProperties.has("updateState") && previousUpdateState?.status !== this.updateState?.status;
    if (changedProperties.has("updateDialogOpen") || stateChanged) {
      if (this.updateDialogOpen) this.renderRoot.querySelector<HTMLButtonElement>(".update-dialog button")?.focus();
      else this._composer?.focusInput();
    }
  }

  private _syncSelectedRun() {
    const run = this._currentSessionId ? this._conversationRuns.get(this._currentSessionId) : undefined;
    this.isSending = Boolean(run);
    this.loopState = run?.loopState
      ?? (this._currentSessionId ? this._conversationLoopStates.get(this._currentSessionId) : undefined)
      ?? createInitialLoopState();
    // Background completion can change the sidebar without changing selected state.
    this.requestUpdate();
  }

  private _restoreConversationDraft(conversationId: string, text: string) {
    this._composer.restoreDraft(text, conversationId);
  }

  private async _loadSessions() {
    const result = await window.lilto.listConversations();
    if (!result.ok) {
      this.sessions = this.sessions.filter((session) => isHeartbeatAssistantSessionId(session.id));
      return;
    }

    const existingById = new Map(this.sessions.map((session) => [session.id, session]));
    const backendSessions = result.conversations.map((session) => {
      const normalized = this._normalizeSession(session);
      const existing = existingById.get(normalized.id);
      return {
        ...normalized,
        hasUnread: existing?.hasUnread ?? normalized.hasUnread,
        isPinned: existing?.isPinned ?? normalized.isPinned,
        messages: existing?.messages ?? normalized.messages
      };
    });
    const localOnlySessions = this.sessions.filter((session) => isHeartbeatAssistantSessionId(session.id));
    // Never revive a conversation that was archived/deleted while this list request was in flight.
    this.sessions = this._sortSessions([
      ...backendSessions.filter((session) => !this._sessionActions.isRemoved(session.id)),
      ...localOnlySessions
    ]);
  }

  private _saveSessions() {
    this.sessions = this._sortSessions(this.sessions);
  }

  private async _loadSchedules() {
    try {
      const result = await window.lilto.listSchedules();
      if (result.ok) this.schedules = result.schedules;
    } catch (error) {
      console.error("Failed to load sidebar schedules", error);
    }
  }

  private _normalizeMessage(message: Omit<Message, "createdAt"> & { createdAt?: number }, fallbackCreatedAt = Date.now()): Message {
    return {
      ...message,
      createdAt: typeof message.createdAt === "number" && Number.isFinite(message.createdAt)
        ? message.createdAt
        : fallbackCreatedAt
    };
  }

  private _normalizeSession(session: StoredSession): Session {
    const createdAt = typeof session.createdAt === "number" ? session.createdAt : Date.now();
    const updatedAt = typeof session.updatedAt === "number" ? session.updatedAt : createdAt;

    return {
      id: session.id,
      title: session.title,
      createdAt,
      updatedAt,
      hasUnread: session.hasUnread === true,
      isPinned: session.isPinned === true,
      historyPage: session.historyPage,
      backendSessionId: typeof session.backendSessionId === "string" ? session.backendSessionId : undefined,
      messages: Array.isArray(session.messages)
        ? session.messages.map((message) => this._normalizeMessage(message, createdAt))
        : []
    };
  }

  private _sortSessions(sessions: Session[]): Session[] {
    return [...sessions].sort((left, right) => {
      if (right.updatedAt !== left.updatedAt) {
        return right.updatedAt - left.updatedAt;
      }
      return right.createdAt - left.createdAt;
    });
  }

  private _mergeSessionMessages(hydratedMessages: Message[], localMessages: Message[]): Message[] {
    return mergeSessionMessages(hydratedMessages, localMessages);
  }

  private _mergeHydratedSession(hydratedSession: Session, localSession: Session | null): Session {
    if (!localSession) {
      return hydratedSession;
    }

    return {
      ...hydratedSession,
      hasUnread: localSession.hasUnread,
      isPinned: localSession.isPinned,
      messages: this._mergeSessionMessages(hydratedSession.messages,
        hydratedSession.historyPage ? localSession.messages.filter((message) => !message.persisted
          || hydratedSession.messages.some((entry) => entry.id === message.id)) : localSession.messages)
    };
  }

  private _updateSession(sessionId: string, mutate: (session: Session) => Session): Session | null {
    let updatedSession: Session | null = null;
    this.sessions = this.sessions.map((session) => {
      if (session.id !== sessionId) {
        return session;
      }
      updatedSession = mutate(session);
      if (updatedSession.updatedAt !== session.updatedAt) this._activityPreviewLoader?.invalidate(sessionId);
      return updatedSession;
    });
    if (!updatedSession) {
      return null;
    }
    this._saveSessions();
    return updatedSession;
  }

  private _shouldMarkSessionUnread(sessionId: string, role: Message["role"]): boolean {
    return sessionId !== this._currentSessionId && (role === "assistant" || role === "system" || role === "error");
  }

  private _shouldTouchSessionForMessagePatch(patch: Partial<Message>): boolean {
    return Object.prototype.hasOwnProperty.call(patch, "text") || Object.prototype.hasOwnProperty.call(patch, "role");
  }

  private _markSessionRead(sessionId: string): Session | null {
    return this._updateSession(sessionId, (session) => ({ ...session, hasUnread: false }));
  }

  private _loadSidebarWidth() {
    try {
      const raw = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
      if (!raw) return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      this.sidebarWidth = this._clampSidebarWidth(parsed);
    } catch {
      this.sidebarWidth = DEFAULT_SIDEBAR_WIDTH;
    }
  }

  private _saveSidebarWidth() {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(this.sidebarWidth));
    } catch {
      // ストレージ容量超過などは無視
    }
  }

  private _clampSidebarWidth(width: number) {
    const reserved = this.browserOpen ? this.browserEffectiveWidth + 6 : 0;
    const maxWidth = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, window.innerWidth - 320 - reserved));
    return Math.min(Math.max(width, MIN_SIDEBAR_WIDTH), maxWidth);
  }

  private _messagesEqual(left: Message[], right: Message[]): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
  }

  private _saveCurrentSession() {
    if (!this._currentSessionId) {
      return;
    }

    const existingSession = this.sessions.find((session) => session.id === this._currentSessionId) ?? null;
    const title = existingSession?.title ?? "会話";

    this.sessions = this.sessions.map((session) => {
      if (session.id !== this._currentSessionId) return session;
      const updatedSession = {
            ...session,
            title,
            messages: [...this.messages],
            updatedAt:
              session.title === title && this._messagesEqual(session.messages, this.messages)
                ? session.updatedAt
                : Date.now(),
            hasUnread: false
          };
      if (updatedSession.updatedAt !== session.updatedAt) this._activityPreviewLoader?.invalidate(session.id);
      return updatedSession;
    });
    this._saveSessions();
  }

  private async _ensureConversation(titleHint?: string): Promise<string | null> {
    if (this._currentSessionId) {
      return this._currentSessionId;
    }

    const result = await window.lilto.createConversation(titleHint);
    if (!result.ok) {
      this._addMessage("error", `${result.error.code}: ${result.error.message}`);
      return null;
    }

    const session = this._normalizeSession(result.conversation);
    session.messages = [...this.messages];
    this.sessions = this._sortSessions([session, ...this.sessions.filter((entry) => entry.id !== session.id)]);
    this._activateSession(session.id, true);
    return session.id;
  }

  private _isReadingHistory(conversationId: string) {
    return this._currentSessionId === conversationId && this._messageList && !this._messageList.isFollowingLatest;
  }

  private async _refreshConversation(conversationId: string, followLatest = false) {
    if (!followLatest && this._isReadingHistory(conversationId)) return;
    const result = await window.lilto.readConversation(conversationId);
    if (!result.ok) {
      return;
    }

    if (!followLatest && this._isReadingHistory(conversationId)) return;
    const hydratedSession = this._normalizeSession(result.conversation);
    hydratedSession.messages = hydratedSession.messages.map((message) => ({ ...message, persisted: true }));
    const existing = this.sessions.find((session) => session.id === conversationId) ?? null;
    const nextSession = this._mergeHydratedSession(hydratedSession, existing);
    this.sessions = this._sortSessions([
      nextSession,
      ...this.sessions.filter((session) => session.id !== conversationId)
    ].map((session) =>
      session.id === nextSession.id
        ? { ...session, hasUnread: existing?.hasUnread ?? nextSession.hasUnread }
        : session
    ));

    if (this._currentSessionId === conversationId) {
      this._historyWindow.reset(hydratedSession);
      if (followLatest) this._messageList.followLatest();
      this.messages = [...nextSession.messages];
      this.activeSessionId = conversationId;
    }
  }

  private async _hydrate() {
    const [authState, providerSettings] = await Promise.all([
      window.lilto.getAuthState(),
      window.lilto.getProviderSettings()
    ]);
    this.authState = authState;
    this.providerSettings = providerSettings;
    this._syncSendability();
    this._refreshModelList();
  }

  private _activeProviderModelId(): string {
    return this.providerSettings.activeProvider === "custom-openai-completions"
      ? this.providerSettings.customProvider.modelId
      : this.providerSettings.oauthModelId;
  }

  private _modelLabel(): string {
    if (this.providerSettings.activeProvider === "oauth") {
      return "モデル · ChatGPT Login";
    }
    const name = this.providerSettings.customProvider.name.trim();
    return `モデル · ${name || "API Key"}`;
  }

  /** null = not ready to fetch (yet). Re-authentication re-derives a new key via authState.updatedAt. */
  private _modelFetchDependencyKey(): string | null {
    const ps = this.providerSettings;
    if (ps.activeProvider === "oauth") {
      if (this.authState?.phase !== "authenticated" || this.authState.provider !== ps.oauthProvider) return null;
      return JSON.stringify({
        mode: "oauth",
        oauthProvider: ps.oauthProvider,
        useProxy: ps.networkProxy.useProxy,
        authUpdatedAt: this.authState.updatedAt
      });
    }
    const cp = ps.customProvider;
    if (!cp.baseUrl.trim() && !cp.apiKey.trim()) return null;
    return JSON.stringify({
      mode: "custom-openai-completions",
      baseUrl: cp.baseUrl.trim(),
      apiKey: cp.apiKey,
      useProxy: ps.networkProxy.useProxy
    });
  }

  private _refreshModelList(force = false) {
    const key = this._modelFetchDependencyKey();
    if (key === null) {
      this._modelFetchKey = null;
      this._models = [];
      this._modelListState = "pending";
      this._modelListMessage = "";
      return;
    }
    if (!force && key === this._modelFetchKey && this._modelListState !== "pending") return;
    this._modelFetchKey = key;
    const generation = ++this._modelFetchGeneration;
    this._modelListState = "loading";
    this._modelListMessage = "";
    void this._fetchModelList(key, generation);
  }

  private async _fetchModelList(key: string, generation: number) {
    const ps = this.providerSettings;
    const payload = ps.activeProvider === "oauth"
      ? { mode: "oauth", oauthProvider: ps.oauthProvider, networkProxy: ps.networkProxy }
      : {
          mode: "custom-openai-completions",
          customProvider: { baseUrl: ps.customProvider.baseUrl, apiKey: ps.customProvider.apiKey },
          networkProxy: ps.networkProxy
        };
    let result: Awaited<ReturnType<typeof window.lilto.listModels>>;
    try {
      result = await window.lilto.listModels(payload);
    } catch (error) {
      result = { ok: false, error: { code: "UNEXPECTED", message: error instanceof Error ? error.message : String(error) } };
    }
    // A newer fetch (by generation) or a changed dependency key supersedes this response.
    if (generation !== this._modelFetchGeneration || key !== this._modelFetchKey) return;
    if (result.ok) {
      this._models = result.models;
      this._modelListState = result.models.length > 0 ? "ready" : "empty";
      this._modelListMessage = result.models.length > 0 ? "" : "利用可能なモデルがありません";
    } else {
      this._models = [];
      this._modelListState = "error";
      this._modelListMessage = `${result.error.code}: ${result.error.message}`;
    }
  }

  private async _refetchProviderSettingsAfterUnknownResult() {
    this.providerSettings = await window.lilto.getProviderSettings();
    this._syncSendability();
    this._refreshModelList();
  }

  private async _onModelChange(e: CustomEvent<{ modelId: string }>) {
    const modelId = e.detail.modelId.trim();
    const currentId = this._activeProviderModelId().trim();
    if (!modelId || modelId === currentId) return;
    if (this._modelSaving || this.isSending) return;
    if (this.settingsOpen || this._settingsShowing) return;
    if (this._modelListState === "ready" && !this._models.some((model) => model.id === modelId)) return;

    this._modelSaving = true;
    const expectedActiveProvider = this.providerSettings.activeProvider;
    const task = window.lilto.saveProviderModel({ expectedActiveProvider, modelId });
    this._modelSaveInFlight = task;
    try {
      const result = await task;
      if (result.ok) {
        this.providerSettings = result.state;
        this._syncSendability();
      } else if (result.error.code === "PROVIDER_MISMATCH") {
        await this._refetchProviderSettingsAfterUnknownResult();
      }
    } catch {
      await this._refetchProviderSettingsAfterUnknownResult();
    } finally {
      if (this._modelSaveInFlight === task) this._modelSaveInFlight = null;
      this._modelSaving = false;
    }
  }

  private _onModelRetry() {
    this._refreshModelList(true);
  }

  private _canSend(): boolean {
    if (this.providerSettings.activeProvider === "oauth") {
      return (
        this.authState?.phase === "authenticated" &&
        this.authState?.provider === this.providerSettings.oauthProvider
      );
    }
    const cp = this.providerSettings.customProvider;
    return Boolean(cp.name.trim() && cp.baseUrl.trim());
  }

  private _statusText(): string {
    if (this.isSending || this.loopState.status === "running") {
      if (this.loopState.activeTools.length > 0) {
        return `ツール実行中 (${this.loopState.activeTools.length})`;
      }
      return "送信中...";
    }
    if (this.loopState.status === "failed") return "実行失敗";
    if (this._canSend()) return "待機中";
    return "プロバイダー設定が必要";
  }

  private _oauthProviderLabel(provider: OAuthProviderId): string {
    switch (provider) {
      case "openai-codex":
        return "OpenAI Codex";
      default:
        return provider;
    }
  }

  private _syncSendability() {
    // Triggers re-render by updating isSending (no-op needed; reactive props handle it)
    this.requestUpdate();
  }

  render() {
    return html`
      <lilt-top-bar
        statusText=${this._statusText()}
        .newSessionDisabled=${this._creatingConversation}
        .sidebarOpen=${this.sidebarOpen}
        .browserEnabled=${this.browserState?.enabled ?? true}
        .browserOpen=${this.browserOpen}
        @new-session=${this._onStartNewSession}
        @open-settings=${() => { void this._showSettings(); }}
        @toggle-sidebar=${this._onToggleSidebar}
        @toggle-browser=${() => { void this._setBrowserOpen(!this.browserOpen); }}
      ></lilt-top-bar>

      <div class="body ${this._isResizingSidebar ? "resizing" : ""} ${this._isResizingBrowser ? "resizing-browser" : ""}">
        <lilt-chat-history
          ?hidden=${!this.sidebarOpen}
          style=${this.sidebarOpen ? `width: ${this.sidebarWidth}px; min-width: ${this.sidebarWidth}px;` : ""}
          .sessions=${this.sessions}
          .schedules=${this.schedules}
          .activeSessionId=${this.activeSessionId}
          .runningSessionIds=${[...this._conversationRuns.keys()]}
          .busySessionIds=${this._busySessionIds}
          .pinningSessionIds=${this._pinningSessionIds}
          .actionError=${this._sessionActionError}
          .activityMode=${this.sidebarActivityMode}
          .activityPreviews=${this.activityPreviews}
          @toggle-activity=${() => { this.sidebarActivityMode = !this.sidebarActivityMode; }}
          @activity-preview-needed=${(event: CustomEvent<{ session: Session }>) => this._activityPreviewLoader?.request(event.detail.session)}
          @activity-preview-retry=${(event: CustomEvent<{ session: Session }>) => this._activityPreviewLoader?.request(event.detail.session, true)}
          @select-session=${this._onSelectSession}
          @rename-session=${this._onRenameSession}
          @archive-session=${(e: CustomEvent<{ sessionId: string }>) => this._onSessionAction("archive", e)}
          @delete-session=${(e: CustomEvent<{ sessionId: string }>) => this._onSessionAction("delete", e)}
          @set-session-pinned=${(e: CustomEvent<{ sessionId: string; isPinned: boolean }>) => void this._onSetSessionPinned(e.detail)}
          @dismiss-session-action-error=${() => { this._sessionActionError = ""; }}
        ></lilt-chat-history>
        ${this.sidebarOpen ? html`
          <button
            class="sidebar-resizer"
            type="button"
            title="サイドパネル幅を変更"
            aria-label="サイドパネル幅を変更"
            @pointerdown=${this._onSidebarResizeStart}
          ></button>
        ` : ""}

        <div class="main ${this.browserOpen ? "with-browser" : ""}">
          ${this.browserOpen && this.browserTooNarrow ? html`<div class="browser-narrow-notice" role="status">ウィンドウを広げてください（ブラウザを一時的に非表示にしています）</div>` : ""}
          <div class="stage">
            <lilt-message-list
              .messages=${this.messages}
              .conversationId=${this.activeSessionId ?? ""}
              .hasOlder=${Boolean(this._historyWindow.cursor("older"))}
              .hasNewer=${Boolean(this._historyWindow.cursor("newer"))}
              .historyLoading=${this._historyLoading}
              .historyError=${this._historyError}
              @load-history=${this._onLoadHistory}
              .showToolExecutionDetails=${this.providerSettings.chatSettings?.showToolExecutionDetails ?? false}
              @retry-message=${this._onRetryMessage}
              @choice-selected=${this._onChoiceSelected}
            ></lilt-message-list>
            <lilt-composer
              .disabled=${!this._canSend()}
              .isSending=${this.isSending}
              .enterToSend=${this.providerSettings.chatSettings?.enterToSend ?? false}
              .modelLabel=${this._modelLabel()}
              .modelOptions=${buildModelOptions(this._models, this._activeProviderModelId(), "モデル一覧を取得してください")}
              .modelId=${this._activeProviderModelId()}
              .modelListState=${this._modelListState}
              .modelListMessage=${this._modelListMessage}
              .modelSaving=${this._modelSaving}
              .modelPickerLocked=${this.settingsOpen || this._settingsShowing}
              @send-message=${this._onSendMessage}
              @abort-request=${this._onAbortRequest}
              @model-change=${this._onModelChange}
              @model-retry=${this._onModelRetry}
            ></lilt-composer>
          </div>
        </div>
        ${this.browserOpen && !this.browserTooNarrow ? html`
          <div
            class="browser-resizer"
            role="separator"
            tabindex="0"
            aria-orientation="vertical"
            aria-label="ブラウザ幅を変更"
            aria-valuenow=${this.browserEffectiveWidth}
            aria-valuemin=${BROWSER_PANEL_MIN_WIDTH}
            aria-valuemax=${BROWSER_PANEL_MAX_WIDTH}
            @pointerdown=${this._onBrowserResizeStart}
            @keydown=${this._onBrowserResizeKeydown}
          ></div>
          <lilt-browser-panel
            style=${`width: ${this.browserEffectiveWidth}px;`}
            .state=${this.browserState}
            .ownerLabel=${this._browserOwnerLabel()}
            @browser-navigate=${(e: CustomEvent<{ url: string }>) => { void window.lilto.browser.navigate(e.detail.url); }}
            @browser-back=${() => { void window.lilto.browser.back(); }}
            @browser-forward=${() => { void window.lilto.browser.forward(); }}
            @browser-reload=${() => { void window.lilto.browser.reload(); }}
            @browser-open-external=${() => { void window.lilto.browser.openExternal(); }}
            @browser-take-control=${() => { void window.lilto.browser.takeControl(); }}
            @browser-allow-agent=${() => { void window.lilto.browser.allowAgentControl(); }}
            @browser-close=${() => { void this._setBrowserOpen(false); }}
          ></lilt-browser-panel>
        ` : ""}
      </div>

      <lilt-settings-modal
        .open=${this.settingsOpen}
        .authState=${this.authState}
        .providerSettings=${this.providerSettings}
        @close-settings=${() => {
          this.settingsOpen = false;
          void this._loadSchedules();
        }}
        @provider-settings-changed=${this._onProviderSettingsChanged}
        @auth-state-updated=${this._onAuthStateUpdated}
      ></lilt-settings-modal>
      ${this.updateDialogOpen ? this._renderAppUpdateDialog() : ""}
    `;
  }

  private _notifiedUpdateVersion: string | undefined;

  private _onAppUpdateState(state: AppUpdateSnapshot) {
    if (this.updateState && state.revision < this.updateState.revision) return;
    this.updateState = state;
    if (state.status === "available" && state.source !== "manual" && state.targetVersion !== this._notifiedUpdateVersion) {
      this._notifiedUpdateVersion = state.targetVersion;
      void this._showUpdateDialog();
    }
  }

  private _renderAppUpdateDialog() {
    const state = this.updateState;
    const status = state?.status;
    const busy = status === "checking" || status === "downloading" || status === "preparing-install" || status === "installing";
    let message = "更新を確認しています…";
    if (status === "unsupported") message = "自動更新はWindowsのインストール版で利用できます。";
    else if (status === "idle") message = `最新バージョンです（${state.currentVersion}）。`;
    else if (status === "available") message = `最新版があります。更新しますか？（Lilt-o ${state.targetVersion}）`;
    else if (status === "downloading") message = `更新をダウンロードしています（${Math.floor(state.progress ?? 0)}%）。`;
    else if (status === "downloaded") message = `Lilt-o ${state.targetVersion} の準備ができました。再起動してインストールします。`;
    else if (status === "preparing-install") message = "実行中の処理を確認しています…";
    else if (status === "installing") message = "アプリを終了してインストールを開始しています…";
    else if (status === "error") message = state.message ?? "更新を完了できませんでした。";
    return html`<div class="update-backdrop">
      <section class="update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-title" @keydown=${this._onUpdateDialogKeydown}>
        <h2 id="update-title">Lilt-o の更新</h2>
        <p aria-live="polite">${message}</p>
        ${status === "downloading" ? html`<progress max="100" value=${state.progress ?? 0}></progress>` : ""}
        <div class="update-actions">
          ${status === "available" ? html`<button @click=${() => void window.lilto.downloadAppUpdate().catch(() => undefined)}>更新する</button>` : ""}
          ${status === "downloaded" ? html`<button ?disabled=${this._conversationRuns.size > 0} @click=${() => void this._installAppUpdate()}>再起動してインストール</button>` : ""}
          ${status === "error" ? html`<button @click=${() => void window.lilto.checkAppUpdate()}>再試行</button>` : ""}
          ${status === "idle" || status === "unsupported" ? html`<button @click=${() => void window.lilto.checkAppUpdate()}>更新を確認</button>` : ""}
          <button ?disabled=${status === "installing"} @click=${() => { this.updateDialogOpen = false; }}>${status === "available" || status === "downloaded" || status === "preparing-install" ? "後で" : "閉じる"}</button>
        </div>
        ${this._conversationRuns.size > 0 ? html`<p>処理が完了してからインストールしてください。</p>` : ""}
      </section>
    </div>`;
  }

  private async _installAppUpdate() {
    if (this._conversationRuns.size > 0) return;
    try {
      await window.lilto.installAppUpdate();
    } catch {
      void this._showUpdateDialog();
    }
  }

  private _onUpdateDialogKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (this.updateState?.status !== "installing") this.updateDialogOpen = false;
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = event.currentTarget as HTMLElement;
    const controls = [...dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    if (controls.length === 0) return;
    const active = this.renderRoot.activeElement;
    if (event.shiftKey && (active === controls[0] || active === dialog)) {
      event.preventDefault();
      controls[controls.length - 1].focus();
    } else if (!event.shiftKey && active === controls[controls.length - 1]) {
      event.preventDefault();
      controls[0].focus();
    }
  }

  /* ---------------------------------------------------------------- browser */

  private _browserPresentation() {
    return { open: this.browserOpen, occluded: this.settingsOpen || this.updateDialogOpen, resizing: this._browserResizing };
  }

  private async _hydrateBrowser() {
    this._unsubscribeBrowserListener = window.lilto.browser.onStateChanged((state) => this._applyBrowserState(state));
    const result = await window.lilto.browser.getState();
    if (result.ok) this._applyBrowserState(result.state);
  }

  /** Main owns the page state; the renderer only renders it and drops stale revisions. */
  private _browserIntentPending = false;

  private _applyBrowserState(state: BrowserPanelState) {
    const previous = this.browserState;
    if (previous && state.rendererEpoch === previous.rendererEpoch && state.revision < previous.revision) return;
    this.browserState = state;
    if (!previous || previous.rendererEpoch !== state.rendererEpoch || previous.layoutRevision !== state.layoutRevision) {
      this._browserLayout?.setSync(state.rendererEpoch, state.layoutRevision);
    }
    // While our own open/close request is in flight, Main's state may still describe the old intent.
    if (this._browserIntentPending) return;
    if (!state.enabled && this.browserOpen) {
      this.browserOpen = false;
    } else if (state.enabled && state.panelRequested && !this.browserOpen) {
      // Auto-open requested by Main (agent tool use with auto-open ON).
      this.browserOpen = true;
    }
  }

  private async _setBrowserOpen(open: boolean) {
    if (this.browserOpen === open) return;
    this._browserIntentPending = true;
    try {
      this.browserOpen = open;
      await this.updateComplete;
      const result = await window.lilto.browser.setPresentation(this._browserPresentation());
      this._browserIntentPending = false;
      if (result.ok) this._applyBrowserState(result.state);
    } finally {
      this._browserIntentPending = false;
    }
    this._browserLayout?.schedule();
  }

  /** Hide the native page before a dialog is drawn over it; draw only after Main acknowledged. */
  private async _hideBrowserForDialog() {
    if (!this.browserOpen) return;
    await window.lilto.browser.setPresentation({ open: true, occluded: true, resizing: false });
  }

  private async _showSettings() {
    this._settingsShowing = true;
    try {
      // Let a picker save in flight settle before Settings reads providerSettings, so they
      // never race over the same write.
      if (this._modelSaveInFlight) await this._modelSaveInFlight.catch(() => {});
      await this._hideBrowserForDialog();
      this.settingsOpen = true;
    } finally {
      this._settingsShowing = false;
    }
  }

  private async _showUpdateDialog() {
    await this._hideBrowserForDialog();
    this.updateDialogOpen = true;
  }

  private _recomputeBrowserLayout() {
    if (!this.browserOpen || !this._body) {
      if (this.browserEffectiveWidth !== 0) this.browserEffectiveWidth = 0;
      if (this.browserTooNarrow) this.browserTooNarrow = false;
      return;
    }
    const layout = resolvePanelLayout({
      bodyWidth: this._body.clientWidth,
      sidebarOpen: this.sidebarOpen,
      sidebarWidth: this.sidebarWidth,
      handleWidth: 6,
      preferredPanelWidth: this.browserPreferredWidth,
      panelMin: BROWSER_PANEL_MIN_WIDTH,
      panelMax: BROWSER_PANEL_MAX_WIDTH,
      chatMin: BROWSER_CHAT_MIN_WIDTH
    });
    if (layout.closeSidebar && this.sidebarOpen) this.sidebarOpen = false;
    if (layout.panelWidth !== this.browserEffectiveWidth) this.browserEffectiveWidth = layout.panelWidth;
    if (layout.tooNarrow !== this.browserTooNarrow) this.browserTooNarrow = layout.tooNarrow;
  }

  private _isResizingBrowser = false;
  private _onBrowserResize = (event: PointerEvent) => {
    if (!this._isResizingBrowser) return;
    const bodyRight = this._body.getBoundingClientRect().right;
    this.browserPreferredWidth = clampPreferredWidth(bodyRight - event.clientX);
  };
  private _stopBrowserResize = () => {
    if (!this._isResizingBrowser) return;
    this._isResizingBrowser = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    window.removeEventListener("pointermove", this._onBrowserResize);
    window.removeEventListener("pointerup", this._stopBrowserResize);
    savePreferredPanelWidth(this.browserPreferredWidth);
    this._browserResizing = false;
    void window.lilto.browser.setPresentation(this._browserPresentation());
  };

  private _onBrowserResizeStart(event: PointerEvent) {
    if (!this.browserOpen) return;
    event.preventDefault();
    this._isResizingBrowser = true;
    // Hide the native page while dragging so it cannot capture the pointer.
    this._browserResizing = true;
    void window.lilto.browser.setPresentation({ open: true, occluded: this.settingsOpen || this.updateDialogOpen, resizing: true });
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", this._onBrowserResize);
    window.addEventListener("pointerup", this._stopBrowserResize);
  }

  private _onBrowserResizeKeydown(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? BROWSER_PANEL_KEY_STEP : -BROWSER_PANEL_KEY_STEP;
    this.browserPreferredWidth = clampPreferredWidth(this.browserEffectiveWidth + delta);
    savePreferredPanelWidth(this.browserPreferredWidth);
  }

  private _browserOwnerLabel(): string {
    const state = this.browserState;
    const id = state?.owner?.kind === "agent" ? state.owner.conversationId : state?.lastOwnerConversationId ?? null;
    if (!id) return "";
    return this.sessions.find((session) => session.id === id)?.title ?? "";
  }

  private _onToggleSidebar() {
    this.sidebarOpen = !this.sidebarOpen;
    if (this.sidebarOpen) void this._loadSchedules();
  }

  private _onSidebarResizeStart(event: PointerEvent) {
    if (!this.sidebarOpen) return;
    event.preventDefault();
    this._isResizingSidebar = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", this._onSidebarResize);
    window.addEventListener("pointerup", this._stopSidebarResize);
  }

  private _onSelectSession(e: CustomEvent<Session>) {
    void this._openConversation(e.detail.id);
  }

  private async _openConversation(conversationId: string) {
    if (this._creatingConversation) return;
    const session = this.sessions.find((entry) =>
      entry.id === conversationId || entry.backendSessionId === conversationId
    ) ?? null;
    if (session && (this._sessionActions.isBusy(session.id) || this._sessionActions.isRemoved(session.id))) return;
    if (!session) {
      return;
    }
    if (session.id === this._currentSessionId) {
      return;
    }

    const navigationVersion = ++this._navigationVersion;
    const targetSessionId = session.id;
    this._saveCurrentSession();
    const nextSession = this._markSessionRead(targetSessionId)
      ?? this.sessions.find((entry) => entry.id === targetSessionId)
      ?? null;
    if (!nextSession) {
      return;
    }

    this.messages = [...nextSession.messages];
    this._activateSession(nextSession.id);
    if (this._conversationRuns.has(nextSession.id)) return;
    const loaded = await window.lilto.readConversation(nextSession.backendSessionId ?? nextSession.id);
    if (navigationVersion !== this._navigationVersion) return;
    const latestSession = this.sessions.find((entry) => entry.id === nextSession.id) ?? nextSession;
    if (loaded.ok) loaded.conversation.messages = loaded.conversation.messages.map((message) => ({ ...message, persisted: true }));
    const hydratedSession = loaded.ok
      ? this._mergeHydratedSession(this._normalizeSession(loaded.conversation), latestSession)
      : latestSession;
    this.sessions = this._sortSessions([
      { ...hydratedSession, hasUnread: false },
      ...this.sessions.filter((entry) => entry.id !== hydratedSession.id)
    ]);

    this._historyWindow.reset(loaded.ok ? this._normalizeSession(loaded.conversation) : undefined);
    this.messages = [...hydratedSession.messages];
    this._activateSession(nextSession.id);
    this._syncSelectedRun();
  }

  private async _onLoadHistory(event: CustomEvent<{ direction: HistoryDirection }>) {
    const direction = event.detail.direction;
    const cursor = this._historyWindow.cursor(direction);
    const conversationId = this._currentSessionId;
    if (!cursor || !conversationId || this._historyLoading) return;
    const version = this._navigationVersion;
    const historyRevision = this._historyWindow.revision;
    const request = this._historyRequest = {};
    this._historyLoading = true;
    this._historyError = "";
    try {
      const session = this.sessions.find((entry) => entry.id === conversationId);
      const result = await window.lilto.readConversation(session?.backendSessionId ?? conversationId, { cursor, direction });
      if (version !== this._navigationVersion || conversationId !== this._currentSessionId || historyRevision !== this._historyWindow.revision) return;
      if (!result.ok) throw new Error(result.error.message);
      const page = this._normalizeSession(result.conversation);
      page.messages = page.messages.map((message) => ({ ...message, persisted: true }));
      this._historyWindow.add(page, direction);
      const local = this.messages.filter((message) => !message.persisted || message.progress);
      const visibleIds = new Set(this._historyWindow.messages.map((message) => message.id));
      this.messages = this._mergeSessionMessages(this._historyWindow.messages,
        local.filter((message) => !message.persisted || visibleIds.has(message.id)));
      this.sessions = this.sessions.map((entry) => entry.id === conversationId ? { ...entry, messages: this.messages } : entry);
    } catch (error) {
      if (version === this._navigationVersion) this._historyError = `履歴を読み込めませんでした: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      if (this._historyRequest === request) {
        this._historyRequest = null;
        this._historyLoading = false;
      }
    }
  }

  private _onRenameSession(e: CustomEvent<{ sessionId: string; newTitle: string }>) {
    const { sessionId, newTitle } = e.detail;
    if (this._sessionActions.isBusy(sessionId) || this._sessionActions.isRemoved(sessionId)) return;
    void window.lilto.renameConversation(sessionId, newTitle).then((result) => {
      if (!result.ok) {
        return;
      }
      this.sessions = this.sessions.map((s) =>
        s.id === sessionId ? { ...s, title: newTitle } : s
      );
      this._saveSessions();
    });
  }

  private _onSessionAction(kind: SessionActionKind, e: CustomEvent<{ sessionId: string }>) {
    void this._sessionActions.run(kind, e.detail.sessionId);
  }

  private async _onSetSessionPinned({ sessionId, isPinned }: { sessionId: string; isPinned: boolean }) {
    if (this._pinningSessionIds.includes(sessionId) || isHeartbeatAssistantSessionId(sessionId)) return;
    const session = this.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    this._pinningSessionIds = [...this._pinningSessionIds, sessionId];
    try {
      const backendId = session.backendSessionId ?? session.id;
      const result = await window.lilto.setConversationPinned(backendId, isPinned);
      if (!result.ok) {
        this._sessionActionError = `「${session.title}」のピン状態を変更できません: ${result.error.message}（${result.error.code}）`;
        return;
      }
      // Update only the matching session by ID: late responses must not revive a removed conversation
      // or clobber title/body/updatedAt/hasUnread/selection/draft changes made in the meantime.
      this.sessions = this.sessions.map((s) => s.id === sessionId ? { ...s, isPinned: result.isPinned } : s);
    } finally {
      this._pinningSessionIds = this._pinningSessionIds.filter((id) => id !== sessionId);
    }
  }

  /** Shared post-processing for a successful archive/delete. */
  private _afterSessionRemoved(sessionId: string) {
    const wasCurrent = sessionId === this._currentSessionId;
    if (wasCurrent) ++this._navigationVersion;
    this.sessions = this.sessions.filter((session) => session.id !== sessionId);
    this._saveSessions();
    this._conversationLoopStates.delete(sessionId);
    this._conversationRuns.delete(sessionId);
    this._activityPreviewLoader?.invalidate(sessionId);
    if (wasCurrent) {
      this.messages = [];
      this.loopState = createInitialLoopState();
      this._activateSession(null);
    }
    // After deselecting: switchDraft saves the previous draft, so discarding must come last.
    this._composer.discardDraft(sessionId);
  }

  private _onAuthStateUpdated(e: CustomEvent<AuthState>) {
    this.authState = e.detail;
    this._syncSendability();
    this._refreshModelList();
  }

  private _onProviderSettingsChanged(e: CustomEvent<ProviderSettings>) {
    this.providerSettings = e.detail;
    this._syncSendability();
    this._refreshModelList();
  }

  private _activateSession(sessionId: string | null, migrate = false) {
    if (sessionId !== this._currentSessionId) {
      // Backend history can be fetched again. Keep only local notices/progress
      // for inactive sessions, and never discard an in-flight conversation.
      this.sessions = this.sessions.map((session) => session.id !== sessionId && !this._conversationRuns.has(session.id)
        && !isHeartbeatAssistantSessionId(session.id)
        ? { ...session, messages: session.messages.filter((message) => !message.persisted || message.progress).slice(-150) }
        : session);
      this._historyWindow.reset(this.sessions.find((session) => session.id === sessionId));
      this._historyRequest = null;
      this._historyLoading = false;
      this._historyError = "";
    }
    this._composer.switchDraft(sessionId, migrate);
    this._currentSessionId = sessionId;
    this.activeSessionId = sessionId;
    this._syncSelectedRun();
    if (sessionId) localStorage.setItem("lilto.composer-active-session.v1", sessionId);
    else localStorage.removeItem("lilto.composer-active-session.v1");
  }

  private _onStartNewSession() {
    if (this._creatingConversation) return;
    ++this._navigationVersion;
    this._saveCurrentSession();
    this.messages = [];
    this._activateSession(null);
  }

  private _onAbortRequest() {
    if (this._currentSessionId) void window.lilto.abortPrompt(this._currentSessionId);
  }

  private async _doSend(
    text: string,
    images: PromptImage[] = [],
    options?: { conversationIdOverride?: string; choiceOrigin?: { originMessageId: string; userMessageId: string } }
  ) {
    // _doSend always starts a new turn (steering goes through steerPrompt directly in
    // _onSendMessage), so waiting here guarantees Main reads providerSettings only after any
    // in-flight model save has settled, however the caller reached this point.
    if (this._modelSaveInFlight) await this._modelSaveInFlight.catch(() => {});
    const conversationId = options?.conversationIdOverride ?? this._currentSessionId;
    if (!conversationId) {
      this._addMessage("error", "UNEXPECTED: 会話セッションを開始できませんでした");
      return;
    }
    const choiceOrigin = options?.choiceOrigin;
    // A new turn being accepted (free input, retry, or a choice answer) invalidates any choice set
    // still "pending" in this conversation; a choice answer's own origin message is already
    // "selecting" by the time its caller gets here, so it is left untouched.
    this._expirePendingChoices(conversationId);

    const pendingMessageId = this._appendMessageToSession(conversationId, {
      id: this._nextMessageId(),
      role: "assistant",
      text: "実行開始を待っています...",
      pending: true
    });
    const run: ConversationRun = {
      conversationId, pendingAssistantMessageId: pendingMessageId, requestId: null,
      responseReceived: false, toolCallIds: new Set(), statusLines: [], thinkingText: "",
      toolProgress: [], pendingLabel: "", loopState: { ...createInitialLoopState(), status: "running" }
    };
    this._conversationRuns.set(conversationId, run);
    this._syncSelectedRun();

    let runFinished = false;
    // The run is "done" the moment its result is applied to state (so choice buttons/composer
    // become interactive immediately); the trailing history refresh is a background resync and
    // must not keep isSending/_conversationRuns stuck, or a fast click lands in that gap and the
    // isSending guard silently drops it (idempotent: finally below also calls this).
    const finishRun = () => {
      if (runFinished) return;
      runFinished = true;
      this._conversationLoopStates.set(conversationId, run.loopState);
      if (this._conversationRuns.get(conversationId) === run) this._conversationRuns.delete(conversationId);
      this._syncSelectedRun();
      void this._loadSchedules();
    };

    try {
      const activeSession = this.sessions.find((session) => session.id === conversationId) ?? null;
      const result = await window.lilto.submitPrompt(
        text,
        conversationId,
        activeSession?.backendSessionId ?? null,
        { images }
      );
      this._markForegroundResponseReceived(
        run,
        result.requestId,
        result.ok
          ? {
              conversationId,
              messageId: pendingMessageId,
              progress: this._buildProgress(run),
              toolCallIds: new Set(run.toolCallIds)
            }
          : null,
        result.ok ? "completed" : "failed",
        result.ok ? null : result.error?.message ?? null
      );
      if (result.ok) {
        this._updateSessionMessage(conversationId, pendingMessageId, {
          text: result.response.text,
          pending: false,
          progress: this._buildProgress(run),
          choiceButtons: result.response.choices?.length
            ? {
                displayText: result.response.displayText ?? result.response.text,
                choices: result.response.choices,
                state: "pending",
                responseId: result.response.responseId
              }
            : undefined
        });
        if (choiceOrigin) this._markChoiceOriginSettled(conversationId, choiceOrigin.originMessageId, "selected");
        finishRun();
        await this._refreshConversation(conversationId);
        await this.updateComplete;
        if (this._currentSessionId === conversationId) {
          this._composer?.focusInput();
        }
        return;
      }
      const error = result.error ?? { code: "UNKNOWN", message: "不明なエラー" };
      if (choiceOrigin) {
        this._removeSessionMessage(conversationId, choiceOrigin.userMessageId);
        this._removeSessionMessage(conversationId, pendingMessageId);
        this._markChoiceOriginSettled(conversationId, choiceOrigin.originMessageId, "failed");
        this._appendMessageToSession(conversationId, {
          id: this._nextMessageId(),
          role: "error",
          text: "選択による送信を確認できませんでした"
        });
        await this._refreshConversation(conversationId);
      } else if (error.code === "ABORTED") {
        this._updateSessionMessage(conversationId, pendingMessageId, {
          text: "",
          pending: false,
          progress: this._buildProgress(run)
        });
      } else {
        this._restoreConversationDraft(conversationId, text);
        this._composer.restoreImages(images, conversationId);
        this._removeSessionMessage(conversationId, pendingMessageId);
        this._appendMessageToSession(conversationId, {
          id: this._nextMessageId(),
          role: "error",
          text: `${error.code}: ${error.message}`
        });
        if (
          error.code === "AUTH_REQUIRED" ||
          error.code === "PROVIDER_CONFIG_REQUIRED" ||
          error.code === "WINDOWS_SANDBOX_SETUP_REQUIRED" ||
          error.code === "WINDOWS_SANDBOX_SETUP_FAILED" ||
          error.code === "WINDOWS_SANDBOX_UNSUPPORTED_MODE"
        ) {
          if (this._currentSessionId === conversationId) void this._showSettings();
        }
      }
    } catch (err) {
      this._markForegroundResponseReceived(run, undefined, null, "failed", String(err));
      this._removeSessionMessage(conversationId, pendingMessageId);
      if (choiceOrigin) {
        this._removeSessionMessage(conversationId, choiceOrigin.userMessageId);
        this._markChoiceOriginSettled(conversationId, choiceOrigin.originMessageId, "failed");
        this._appendMessageToSession(conversationId, {
          id: this._nextMessageId(),
          role: "error",
          text: "選択による送信を確認できませんでした"
        });
        await this._refreshConversation(conversationId);
      } else {
        this._restoreConversationDraft(conversationId, text);
        this._composer.restoreImages(images, conversationId);
        this._appendMessageToSession(conversationId, {
          id: this._nextMessageId(),
          role: "error",
          text: `UNEXPECTED: ${String(err)}`
        });
      }
    } finally {
      finishRun();
    }
  }

  private async _onSendMessage(e: CustomEvent<{ text: string; images?: PromptImage[] }>) {
    const text = e.detail.text;
    const images = e.detail.images ?? [];
    if (this._creatingConversation || (this._currentSessionId && this._sessionActions.isBusy(this._currentSessionId))) {
      this._composer.restoreDraft(text);
      this._composer.restoreImages(images);
      return;
    }
    if (this.isSending && (text.trim() || images.length)) {
      const conversationId = this._currentSessionId;
      const run = conversationId ? this._conversationRuns.get(conversationId) : undefined;
      if (!conversationId || !run) return;
      const messageId = this._appendMessageToSession(conversationId, {
        id: this._nextMessageId(), role: "user", text, images
      });
      // Keep the eventual answer after the additional user instructions.
      const movePendingLast = (messages: Message[]) => [
        ...messages.filter((message) => message.id !== run.pendingAssistantMessageId),
        ...messages.filter((message) => message.id === run.pendingAssistantMessageId)
      ];
      this._updateSession(conversationId, (session) => ({ ...session, messages: movePendingLast(session.messages) }));
      this.messages = movePendingLast(this.messages);
      try {
        const result = await window.lilto.steerPrompt(text, conversationId, images);
        if (!result.ok) throw new Error(result.error.message);
      } catch (error) {
        this._removeSessionMessage(conversationId, messageId);
        this._appendMessageToSession(conversationId, {
          id: this._nextMessageId(), role: "error", text: `追加指示を送信できませんでした: ${error instanceof Error ? error.message : String(error)}\n\n未送信の指示: ${text}`
        });
        this._restoreConversationDraft(conversationId, text);
        this._composer.restoreImages(images, conversationId);
      }
      return;
    }
    if (!this._canSend() || (!text && !images.length)) {
      if (!this._canSend()) {
        this._addMessage("system",
          this.providerSettings.activeProvider === "oauth"
            ? "Codex ChatGPT 認証が必要です。Settings から認証を開始してください。"
            : "API key を設定して保存してから送信してください。"
        );
        void this._showSettings();
      }
      return;
    }

    const title = text.slice(0, 40) + (text.length > 40 ? "…" : "") || "画像";
    ++this._navigationVersion;
    this._creatingConversation = true;
    this.requestUpdate();
    let conversationId: string | null;
    try {
      if (this._currentSessionId && this._isReadingHistory(this._currentSessionId)) {
        await this._refreshConversation(this._currentSessionId, true);
      }
      this._addMessage("user", text, undefined, images);
      conversationId = await this._ensureConversation(title);
    } finally {
      this._creatingConversation = false;
      this.requestUpdate();
    }
    if (!conversationId) {
      this._composer.restoreDraft(text);
      this._composer.restoreImages(images);
      return;
    }
    this._saveCurrentSession();
    await this._doSend(text, images);
  }

  private async _onRetryMessage(e: CustomEvent<{ messageId: string; text: string }>) {
    if (this.isSending) return;
    if (!this._canSend()) return;
    const { messageId, text } = e.detail;
    const idx = this.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) return;
    // Remove all messages from idx+1 onwards (clears the assistant response and any subsequent messages)
    this.messages = this.messages.slice(0, idx + 1);
    this._saveCurrentSession();
    await this._doSend(text, this.messages[idx]?.images);
  }

  private _onLoopEvent(event: AgentLoopEvent) {
    if (event.type === "session_bound" && event.conversationId) {
      this._bindBackendSession(event.conversationId, event.agentSessionId);
    }

    if (this._completedForegroundRequests.has(event.requestId)) {
      this._appendCompletedToolProgress(event, this._completedForegroundRequests.get(event.requestId) ?? null);
      return;
    }

    const run = event.type === "run_start" && event.conversationId
      ? this._conversationRuns.get(event.conversationId)
      : [...this._conversationRuns.values()].find((entry) => entry.requestId === event.requestId);
    if (!run || run.responseReceived) return;
    if (run.requestId && run.requestId !== event.requestId) return;
    run.loopState = reduceLoopState(run.loopState, event);
    this._appendProgressLineFromLoopEvent(event, run);
    this._syncSelectedRun();
  }

  private _markForegroundResponseReceived(
    run: ConversationRun,
    requestId?: string,
    completedResponse: CompletedForegroundResponse | null = null,
    status?: LoopState["status"],
    lastError?: string | null
  ) {
    run.responseReceived = true;
    const completedRequestId = requestId ?? run.loopState.requestId ?? run.requestId;
    if (status) {
      run.loopState = {
        ...run.loopState,
        requestId: completedRequestId,
        status,
        activeTools: [],
        lastError: lastError ?? null
      };
    }
    if (!completedRequestId) return;

    this._completedForegroundRequests.set(completedRequestId, completedResponse);
    if (this._completedForegroundRequests.size > 100) {
      const oldestRequestId = this._completedForegroundRequests.keys().next().value;
      if (oldestRequestId) this._completedForegroundRequests.delete(oldestRequestId);
    }
  }

  private _appendCompletedToolProgress(
    event: AgentLoopEvent,
    completedResponse: CompletedForegroundResponse | null
  ) {
    if (event.type !== "tool_execution_start" || !completedResponse) return;
    if (completedResponse.toolCallIds.has(event.toolCallId)) return;
    completedResponse.toolCallIds.add(event.toolCallId);

    const newTool: AssistantToolProgress = { toolName: event.toolName };
    const detail = this._formatToolArgs(event.args);
    if (detail) {
      newTool.detail = detail;
    }

    const progress = completedResponse.progress ?? { statusLines: [], tools: [] };
    completedResponse.progress = {
      ...progress,
      tools: [...progress.tools, newTool]
    };
    this._updateSessionMessage(completedResponse.conversationId, completedResponse.messageId, {
      progress: completedResponse.progress
    });
  }

  private _onSchedulerNotification(event: SchedulerNotificationEvent) {
    void this._loadSchedules();
    if (this._markSchedulerNotificationSeen(event)) {
      return;
    }

    if (event.id === HEARTBEAT_INTERNAL_SCHEDULE_ID || isHeartbeatAssistantSessionId(event.sessionId)) {
      const heartbeatSessionId = this._ensureHeartbeatSession(event.sessionId);
      this._appendMessageToSession(heartbeatSessionId, {
        id: this._nextMessageId(),
        role: "assistant",
        text: event.message
      });
      return;
    }

    const targetSession = this.sessions.find((session) =>
      session.backendSessionId === event.sessionId || session.id === event.sessionId
    );
    if (!targetSession) {
      return;
    }

    if (shouldRunConditionalSchedulerFollowUp(event)) {
      void this._runConditionalSchedulerFollowUp(targetSession.id, event);
      return;
    }

    const notificationText = event.followUpInstruction
      ? `${event.message}\n続きの処理: ${event.followUpInstruction}`
      : event.message;
    this._appendMessageToSession(targetSession.id, {
      id: this._nextMessageId(),
      role: "assistant",
      text: notificationText
    });

    if (event.followUpInstruction) {
      void this._runSchedulerFollowUp(targetSession.id, event);
    }
  }

  private async _runSchedulerFollowUp(conversationId: string, event: SchedulerNotificationEvent) {
    const pendingMessageId = this._appendMessageToSession(conversationId, {
      id: this._nextMessageId(),
      role: "assistant",
      text: "スケジュールに続く処理を実行中...",
      pending: true
    });

    try {
      const session = this.sessions.find((entry) => entry.id === conversationId) ?? null;
      const result = await window.lilto.submitPrompt(
        this._buildSchedulerFollowUpPrompt(event),
        conversationId,
          session?.backendSessionId ?? null,
          { freshContext: true }
      );
      if (result.ok) {
        this._updateSessionMessage(conversationId, pendingMessageId, {
          text: result.response.text,
          pending: false
        });
        return;
      }

      const error = result.error ?? { code: "UNKNOWN", message: "不明なエラー" };
      this._updateSessionMessage(conversationId, pendingMessageId, {
        role: "error",
        text: `${error.code}: ${error.message}`,
        pending: false
      });
    } catch (error) {
      this._updateSessionMessage(conversationId, pendingMessageId, {
        role: "error",
        text: `UNEXPECTED: ${String(error)}`,
        pending: false
      });
    }
  }

  private async _runConditionalSchedulerFollowUp(conversationId: string, event: SchedulerNotificationEvent) {
    const session = this.sessions.find((entry) => entry.id === conversationId) ?? null;

    try {
      const result = await window.lilto.submitPrompt(
        buildConditionalSchedulerFollowUpPrompt(event),
        conversationId,
        session?.backendSessionId ?? null,
          { silent: true, freshContext: true }
      );
      if (result.ok) {
        const decision = parseSchedulerNotificationDecision(result.response.text);
        if (!decision) {
          await this._notifySchedulerDecision(conversationId, {
            shouldNotify: true,
            userMessage: result.response.text.trim() || event.message
          });
          return;
        }
        await this._notifySchedulerDecision(conversationId, decision);
        return;
      }

      const error = result.error ?? { code: "UNKNOWN", message: "不明なエラー" };
      await this._notifySchedulerDecision(conversationId, {
        shouldNotify: true,
        role: "error",
        userMessage: `${error.code}: ${error.message}`
      });
    } catch (error) {
      await this._notifySchedulerDecision(conversationId, {
        shouldNotify: true,
        role: "error",
        userMessage: `UNEXPECTED: ${String(error)}`
      });
    }
  }

  private _buildSchedulerFollowUpPrompt(event: SchedulerNotificationEvent): string {
    return [
      "以下はこの会話で発火した scheduler 通知です。",
      `通知文言: ${event.message}`,
      `続きの処理: ${event.followUpInstruction ?? ""}`,
      "通知文言はすでにユーザーへ表示されています。",
      "まず必要なら一言だけ何をするかを伝え、その後に続きの処理をこの会話で実行してください。"
    ].join("\n");
  }

  private async _notifySchedulerDecision(
    conversationId: string,
    decision: { shouldNotify: boolean; userMessage: string; role?: "assistant" | "error" }
  ) {
    if (!decision.shouldNotify) {
      return;
    }

    const userMessage = decision.userMessage.trim();
    if (!userMessage) {
      return;
    }

    this._appendMessageToSession(conversationId, {
      id: this._nextMessageId(),
      role: decision.role ?? "assistant",
      text: userMessage
    });
    await window.lilto.showSchedulerNotification(userMessage, conversationId);
  }

  private _markSchedulerNotificationSeen(event: SchedulerNotificationEvent): boolean {
    const key = `${event.id}:${event.sessionId}:${event.firedAt}`;
    if (this._seenSchedulerNotifications.has(key)) {
      return true;
    }

    this._seenSchedulerNotifications.set(key, Date.now());
    if (this._seenSchedulerNotifications.size > 200) {
      const staleKeys = [...this._seenSchedulerNotifications.entries()]
        .sort((left, right) => left[1] - right[1])
        .slice(0, this._seenSchedulerNotifications.size - 200)
        .map(([staleKey]) => staleKey);
      for (const staleKey of staleKeys) {
        this._seenSchedulerNotifications.delete(staleKey);
      }
    }
    return false;
  }

  private _appendProgressLineFromLoopEvent(event: AgentLoopEvent, run: ConversationRun) {
    if (!run.pendingAssistantMessageId || !run.conversationId) return;

    let changed = false;
    switch (event.type) {
      case "run_start":
        run.requestId = event.requestId;
        this._attachRequestIdToPendingMessage(event.requestId, run);
        changed = true;
        break;
      case "session_bound":
        changed = false;
        break;
      case "thinking_start":
        if (run.statusLines.length === 0 || run.statusLines[run.statusLines.length - 1] !== "考え中...") {
          run.statusLines = [...run.statusLines, "考え中..."];
          changed = true;
        }
        break;
      case "thinking_delta":
        if (event.delta) {
          run.pendingLabel += event.delta;
          changed = true;
        }
        break;
      case "thinking_end":
        {
          const nextStatusLines = run.statusLines.filter((line) => line !== "考え中...");
          if (nextStatusLines.length !== run.statusLines.length) {
            run.statusLines = nextStatusLines;
            changed = true;
          } else {
            changed = false;
          }
        }
        break;
      case "text_delta":
        if (event.delta) {
          run.pendingLabel += event.delta;
          changed = true;
        }
        break;
      case "tool_execution_start":
        {
          if (run.toolCallIds.has(event.toolCallId)) {
            changed = false;
            break;
          }
          run.toolCallIds.add(event.toolCallId);

          const newTool: AssistantToolProgress = { toolName: event.toolName };
          const detail = this._formatToolArgs(event.args);
          if (detail) {
            newTool.detail = detail;
          }
          const label = run.pendingLabel.trim();
          if (label) {
            newTool.label = label;
          }
          run.pendingLabel = "";
          run.toolProgress = [...run.toolProgress, newTool];
          changed = true;
        }
        break;
      case "tool_execution_end":
        changed = false;
        break;
      case "run_end":
        if (event.status === "aborted") {
          run.statusLines = [...run.statusLines, "中断しました"];
          changed = true;
        } else if (event.status === "failed") {
          run.statusLines = [...run.statusLines, `実行失敗: ${event.errorMessage ?? "不明なエラー"}`];
          changed = true;
        }
        break;
      default:
        changed = false;
    }

    if (!changed) return;

    this._updateSessionMessage(run.conversationId, run.pendingAssistantMessageId, {
      text: "実行中...",
      pending: true,
      progress: this._buildProgress(run)
    });
  }

  private _buildProgress(run: ConversationRun): AssistantProgress | undefined {
    const hasStatus = run.statusLines.length > 0;
    const hasThinking = run.thinkingText.trim().length > 0;
    const hasTools = run.toolProgress.length > 0;
    const hasPendingLabel = run.pendingLabel.trim().length > 0;

    if (!hasStatus && !hasThinking && !hasTools && !hasPendingLabel) return undefined;

    return {
      statusLines: [...run.statusLines],
      thinkingText: hasThinking ? run.thinkingText : undefined,
      tools: [...run.toolProgress],
      pendingLabel: hasPendingLabel ? run.pendingLabel : undefined
    };
  }

  private _formatToolArgs(args: unknown): string {
    if (!args || typeof args !== "object") return "";
    const argRecord = args as Record<string, unknown>;
    const command = argRecord.command;
    if (typeof command === "string" && command.trim()) {
      return command;
    }
    const summaryCandidates = ["command", "query", "path", "url", "pattern", "tool", "fn"];
    for (const key of summaryCandidates) {
      const value = argRecord[key];
      if (typeof value === "string" && value.trim()) {
        return `${key}=${value}`;
      }
    }
    const preview = JSON.stringify(argRecord);
    if (!preview || preview === "{}") return "";
    return preview.length > 120 ? `${preview.slice(0, 117)}...` : preview;
  }

  private _addMessage(role: Message["role"], text: string, progress?: AssistantProgress, images?: PromptImage[]): string {
    const msg: Message = {
      id: this._nextMessageId(),
      createdAt: Date.now(),
      requestId: undefined,
      role,
      text,
      images,
      progress
    };
    this.messages = [...this.messages, msg];
    return msg.id;
  }

  private _addPendingMessage(role: Message["role"], text: string, progress?: AssistantProgress): string {
    const msg: Message = {
      id: this._nextMessageId(),
      createdAt: Date.now(),
      requestId: undefined,
      role,
      text,
      pending: true,
      progress
    };
    this.messages = [...this.messages, msg];
    return msg.id;
  }

  private _attachRequestIdToPendingMessage(requestId: string, run: ConversationRun) {
    if (!run.pendingAssistantMessageId || !run.conversationId) return;
    this._updateSessionMessage(run.conversationId, run.pendingAssistantMessageId, { requestId });
  }

  private _nextMessageId(): string {
    this._messageSeq += 1;
    return `msg-${this._messageSeq}`;
  }

  private _resolvePendingMessage(messageId: string, text: string, progress?: AssistantProgress) {
    this.messages = this.messages.map((m) =>
      m.id === messageId ? { ...m, text, pending: false, progress } : m
    );
  }

  private _updatePendingMessage(messageId: string, text: string, progress?: AssistantProgress) {
    this.messages = this.messages.map((m) =>
      m.id === messageId ? { ...m, text, pending: true, progress } : m
    );
  }

  private _removePendingMessage(messageId: string) {
    this.messages = this.messages.filter((message) => message.id !== messageId);
  }

  private _appendMessageToSession(sessionId: string, message: Omit<Message, "createdAt"> & { createdAt?: number }): string {
    const normalizedMessage = this._normalizeMessage(message, Date.now());
    const shouldMarkUnread = this._shouldMarkSessionUnread(sessionId, normalizedMessage.role);
    this._updateSession(sessionId, (session) => ({
      ...session,
      messages: [...session.messages, normalizedMessage],
      updatedAt: Date.now(),
      hasUnread: shouldMarkUnread ? true : session.hasUnread
    }));

    if (this._currentSessionId === sessionId) {
      this.messages = [...this.messages, normalizedMessage];
    }

    return normalizedMessage.id;
  }

  private _updateSessionMessage(sessionId: string, messageId: string, patch: Partial<Message>) {
    this._updateSession(sessionId, (session) => {
      let nextRole: Message["role"] | null = null;
      const messages = session.messages.map((message) => {
        if (message.id !== messageId) {
          return message;
        }
        const nextMessage = { ...message, ...patch };
        nextRole = nextMessage.role;
        return nextMessage;
      });

      const shouldTouch = this._shouldTouchSessionForMessagePatch(patch);
      const shouldMarkUnread = nextRole ? this._shouldMarkSessionUnread(sessionId, nextRole) && shouldTouch : false;

      return {
        ...session,
        messages,
        updatedAt: shouldTouch ? Date.now() : session.updatedAt,
        hasUnread: shouldMarkUnread ? true : session.hasUnread
      };
    });

    if (this._currentSessionId === sessionId) {
      this.messages = this.messages.map((message) =>
        message.id === messageId ? { ...message, ...patch } : message
      );
    }
  }

  private _expirePendingChoices(sessionId: string) {
    const expire = (messages: Message[]) => messages.map((message) =>
      message.choiceButtons?.state === "pending"
        ? { ...message, choiceButtons: { ...message.choiceButtons, state: "expired" as const } }
        : message);
    this._updateSession(sessionId, (session) => ({ ...session, messages: expire(session.messages) }));
    if (this._currentSessionId === sessionId) {
      this.messages = expire(this.messages);
    }
  }

  private _markChoiceOriginSettled(sessionId: string, messageId: string, state: "selected" | "failed") {
    const message = (this.sessions.find((session) => session.id === sessionId)?.messages ?? [])
      .find((entry) => entry.id === messageId);
    if (!message?.choiceButtons) return;
    this._updateSessionMessage(sessionId, messageId, { choiceButtons: { ...message.choiceButtons, state } });
  }

  private async _onChoiceSelected(e: CustomEvent<{ conversationId: string; messageId: string; index: number }>) {
    const { conversationId, messageId, index } = e.detail;
    if (this._currentSessionId !== conversationId) return;
    if (this._creatingConversation || this._sessionActions.isBusy(conversationId) || this.isSending) return;
    if (!this._canSend()) return;
    const message = this.messages.find((entry) => entry.id === messageId);
    const choiceButtons = message?.choiceButtons;
    if (!choiceButtons || choiceButtons.state !== "pending") return;
    const label = choiceButtons.choices[index];
    if (typeof label !== "string") return;
    this._updateSessionMessage(conversationId, messageId, {
      choiceButtons: { ...choiceButtons, state: "selecting", selectedChoiceIndex: index }
    });
    const userMessageId = this._appendMessageToSession(conversationId, {
      id: this._nextMessageId(), role: "user", text: label, images: []
    });
    this._saveCurrentSession();
    await this._doSend(label, [], { conversationIdOverride: conversationId, choiceOrigin: { originMessageId: messageId, userMessageId } });
  }

  private _removeSessionMessage(sessionId: string, messageId: string) {
    this._updateSession(sessionId, (session) => ({
      ...session,
      messages: session.messages.filter((message) => message.id !== messageId),
      updatedAt: Date.now()
    }));

    if (this._currentSessionId === sessionId) {
      this._removePendingMessage(messageId);
    }
  }

  private _bindBackendSession(conversationId: string, backendSessionId: string) {
    let updated = false;
    this.sessions = this.sessions.map((session) => {
      if (session.id !== conversationId || session.backendSessionId === backendSessionId) {
        return session;
      }
      updated = true;
      return { ...session, backendSessionId };
    });
    if (updated) {
      this._saveSessions();
    }
  }

  private _ensureHeartbeatSession(requestedSessionId?: string): string {
    const sessionId =
      requestedSessionId && isHeartbeatAssistantSessionId(requestedSessionId)
        ? requestedSessionId
        : HEARTBEAT_ASSISTANT_SESSION_ID;
    const existing = this.sessions.find((session) => session.id === sessionId);
    if (existing) {
      return existing.id;
    }

    const dateKey = heartbeatSessionDateKeyFromSessionId(sessionId);

    const session: Session = {
      id: sessionId,
      title: dateKey ? buildHeartbeatAssistantSessionTitle(dateKey) : "Heartbeat assistant",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      hasUnread: false,
      messages: []
    };
    this.sessions = [session, ...this.sessions];
    this._saveSessions();
    return session.id;
  }
}
