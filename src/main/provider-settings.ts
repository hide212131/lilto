import fs from "node:fs";
import path from "node:path";
import { createLogger, type Logger } from "./logger";
import {
  type ActiveProvider,
  type BrowserSettings,
  type ChatSettings,
  type CustomProviderSettings,
  DEFAULT_BROWSER_SETTINGS,
  DEFAULT_CHAT_SETTINGS,
  DEFAULT_HEARTBEAT_SETTINGS,
  DEFAULT_WINDOWS_SANDBOX_SETTINGS,
  type HeartbeatSettings,
  type NetworkProxySettings,
  OAUTH_PROVIDER_IDS,
  type OAuthProviderId,
  type WindowsSandboxMode,
  type WindowsSandboxSettings,
  type ProviderSettings
} from "../shared/provider-settings";

export type {
  ActiveProvider,
  BrowserSettings,
  ChatSettings,
  CustomProviderSettings,
  HeartbeatSettings,
  NetworkProxySettings,
  OAuthProviderId,
  WindowsSandboxMode,
  WindowsSandboxSettings,
  ProviderSettings
} from "../shared/provider-settings";

export type ProviderSettingsSaveResult =
  | { ok: true; state: ProviderSettings }
  | { ok: false; error: { code: "INVALID_PROVIDER_SETTINGS"; message: string } };

export type ProviderSettingsSaveModelResult =
  | { ok: true; state: ProviderSettings }
  | {
      ok: false;
      error: {
        code: "INVALID_MODEL_ID" | "PROVIDER_MISMATCH" | "MODEL_PERSIST_FAILED";
        message: string;
      };
    };

const DEFAULT_MODEL_ID = "";
const PROVIDER_SETTINGS_PATH_ENV = "LILTO_PROVIDER_SETTINGS_PATH";

function defaultProviderSettingsPath(): string {
  const fromEnv = process.env[PROVIDER_SETTINGS_PATH_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim()) {
    return path.resolve(fromEnv.trim());
  }
  return path.join(process.cwd(), ".lilto-provider-settings.json");
}

function hasProxyEnvironment(): boolean {
  const vars = [process.env.HTTP_PROXY, process.env.http_proxy, process.env.HTTPS_PROXY, process.env.https_proxy];
  return vars.some((value) => typeof value === "string" && value.trim().length > 0);
}

function defaultGlobalShortcut(): string {
  return process.platform === "darwin" ? "Command+L" : "Alt+L";
}

function createDefaultSettings(): ProviderSettings {
  return {
    activeProvider: "oauth",
    oauthProvider: "openai-codex",
    oauthModelId: DEFAULT_MODEL_ID,
    customProvider: {
      name: "OpenAI API Key",
      baseUrl: "",
      apiKey: "",
      modelId: DEFAULT_MODEL_ID
    },
    networkProxy: { useProxy: hasProxyEnvironment() },
    windowsSandbox: { ...DEFAULT_WINDOWS_SANDBOX_SETTINGS },
    chatSettings: { ...DEFAULT_CHAT_SETTINGS, globalShortcut: defaultGlobalShortcut() },
    heartbeatSettings: { ...DEFAULT_HEARTBEAT_SETTINGS },
    browserSettings: { ...DEFAULT_BROWSER_SETTINGS },
    updatedAt: Date.now()
  };
}

function toTrimmedString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function normalizeActiveProvider(value: unknown): ActiveProvider {
  return value === "custom-openai-completions" ? "custom-openai-completions" : "oauth";
}

function normalizeOAuthProvider(value: unknown): OAuthProviderId {
  if (typeof value !== "string") {
    return "openai-codex";
  }
  return OAUTH_PROVIDER_IDS.includes(value as OAuthProviderId) ? (value as OAuthProviderId) : "openai-codex";
}

function normalizeChatSettings(value: unknown): ChatSettings {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    enterToSend: typeof record.enterToSend === "boolean" ? record.enterToSend : DEFAULT_CHAT_SETTINGS.enterToSend,
    globalShortcut: typeof record.globalShortcut === "string" ? record.globalShortcut : defaultGlobalShortcut(),
    showToolExecutionDetails:
      typeof record.showToolExecutionDetails === "boolean"
        ? record.showToolExecutionDetails
        : DEFAULT_CHAT_SETTINGS.showToolExecutionDetails
  };
}

function normalizeHeartbeatSettings(value: unknown): HeartbeatSettings {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const intervalMinutes =
    typeof record.intervalMinutes === "number" && Number.isFinite(record.intervalMinutes)
      ? Math.max(1, Math.min(24 * 60, Math.round(record.intervalMinutes)))
      : DEFAULT_HEARTBEAT_SETTINGS.intervalMinutes;
  return {
    enabled:
      typeof record.enabled === "boolean" ? record.enabled : DEFAULT_HEARTBEAT_SETTINGS.enabled,
    filePath: toTrimmedString(record.filePath),
    intervalMinutes,
    showDesktopNotifications:
      typeof record.showDesktopNotifications === "boolean"
        ? record.showDesktopNotifications
        : DEFAULT_HEARTBEAT_SETTINGS.showDesktopNotifications
  };
}

function normalizeBrowserSettings(value: unknown): BrowserSettings {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : DEFAULT_BROWSER_SETTINGS.enabled,
    autoOpenOnToolUse:
      typeof record.autoOpenOnToolUse === "boolean"
        ? record.autoOpenOnToolUse
        : DEFAULT_BROWSER_SETTINGS.autoOpenOnToolUse,
    // Existing installs have no evaluateEnabled: they must NOT gain the new execution permission.
    evaluateEnabled:
      typeof record.evaluateEnabled === "boolean"
        ? record.evaluateEnabled
        : DEFAULT_BROWSER_SETTINGS.evaluateEnabled
  };
}

function normalizeWindowsSandboxMode(value: unknown): WindowsSandboxMode {
  if (value === "elevated" || value === "unelevated") {
    return value;
  }
  return "off";
}

function normalizeWindowsSandboxSettings(value: unknown): WindowsSandboxSettings {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    mode: normalizeWindowsSandboxMode(record.mode),
    privateDesktop:
      typeof record.privateDesktop === "boolean"
        ? record.privateDesktop
        : DEFAULT_WINDOWS_SANDBOX_SETTINGS.privateDesktop
  };
}

function normalizeSettings(value: unknown): ProviderSettings {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const activeProvider = normalizeActiveProvider(record.activeProvider);
  const custom =
    record.customProvider && typeof record.customProvider === "object"
      ? (record.customProvider as Record<string, unknown>)
      : {};
  const proxy =
    record.networkProxy && typeof record.networkProxy === "object"
      ? (record.networkProxy as Record<string, unknown>)
      : {};
  const defaultUseProxy = hasProxyEnvironment();
  const useProxy = typeof proxy.useProxy === "boolean" ? proxy.useProxy : defaultUseProxy;
  const rawModelId = toTrimmedString(custom.modelId, DEFAULT_MODEL_ID);
  const rawOauthModelId = toTrimmedString(record.oauthModelId, rawModelId);

  return {
    activeProvider,
    oauthProvider: normalizeOAuthProvider(record.oauthProvider),
    oauthModelId: rawOauthModelId,
    customProvider: {
      name: toTrimmedString(custom.name),
      baseUrl: toTrimmedString(custom.baseUrl),
      apiKey: typeof custom.apiKey === "string" ? custom.apiKey : "",
      modelId: rawModelId
    },
    networkProxy: {
      useProxy
    },
    windowsSandbox: normalizeWindowsSandboxSettings(record.windowsSandbox),
    chatSettings: normalizeChatSettings(record.chatSettings),
    heartbeatSettings: normalizeHeartbeatSettings(record.heartbeatSettings),
    browserSettings: normalizeBrowserSettings(record.browserSettings),
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : Date.now()
  };
}

function isValidSavePayload(payload: unknown): payload is {
  activeProvider: ActiveProvider;
  oauthProvider?: OAuthProviderId;
  oauthModelId?: string;
  customProvider: CustomProviderSettings;
  networkProxy?: NetworkProxySettings;
  windowsSandbox?: WindowsSandboxSettings;
  chatSettings?: ChatSettings;
  heartbeatSettings?: HeartbeatSettings;
  browserSettings?: BrowserSettings;
} {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as Record<string, unknown>;
  if (
    record.activeProvider !== "oauth" &&
    record.activeProvider !== "custom-openai-completions"
  ) {
    return false;
  }
  if (record.oauthProvider !== undefined && !OAUTH_PROVIDER_IDS.includes(record.oauthProvider as OAuthProviderId)) {
    return false;
  }
  if (record.oauthModelId !== undefined && typeof record.oauthModelId !== "string") {
    return false;
  }
  if (!record.customProvider || typeof record.customProvider !== "object") {
    return false;
  }

  const custom = record.customProvider as Record<string, unknown>;
  const customValid =
    typeof custom.name === "string" &&
    typeof custom.baseUrl === "string" &&
    typeof custom.apiKey === "string" &&
    typeof custom.modelId === "string";
  if (!customValid) return false;

  if (record.networkProxy !== undefined) {
    if (!record.networkProxy || typeof record.networkProxy !== "object") return false;
    const proxy = record.networkProxy as Record<string, unknown>;
    if (typeof proxy.useProxy !== "boolean") return false;
  }

  if (record.windowsSandbox !== undefined) {
    if (!record.windowsSandbox || typeof record.windowsSandbox !== "object") return false;
    const sandbox = record.windowsSandbox as Record<string, unknown>;
    if (sandbox.mode !== undefined && sandbox.mode !== "off" && sandbox.mode !== "unelevated" && sandbox.mode !== "elevated") {
      return false;
    }
    if (sandbox.privateDesktop !== undefined && typeof sandbox.privateDesktop !== "boolean") {
      return false;
    }
  }

  if (record.chatSettings !== undefined) {
    if (!record.chatSettings || typeof record.chatSettings !== "object") return false;
    const chat = record.chatSettings as Record<string, unknown>;
    if (typeof chat.enterToSend !== "boolean") return false;
    if (chat.globalShortcut !== undefined && typeof chat.globalShortcut !== "string") return false;
    if (chat.showToolExecutionDetails !== undefined && typeof chat.showToolExecutionDetails !== "boolean") return false;
  }

  if (record.heartbeatSettings !== undefined) {
    if (!record.heartbeatSettings || typeof record.heartbeatSettings !== "object") return false;
    const heartbeat = record.heartbeatSettings as Record<string, unknown>;
    if (heartbeat.enabled !== undefined && typeof heartbeat.enabled !== "boolean") return false;
    if (heartbeat.filePath !== undefined && typeof heartbeat.filePath !== "string") return false;
    if (
      heartbeat.intervalMinutes !== undefined &&
      (typeof heartbeat.intervalMinutes !== "number" || !Number.isFinite(heartbeat.intervalMinutes))
    ) {
      return false;
    }
    if (
      heartbeat.showDesktopNotifications !== undefined &&
      typeof heartbeat.showDesktopNotifications !== "boolean"
    ) {
      return false;
    }
  }

  if (record.browserSettings !== undefined) {
    if (!record.browserSettings || typeof record.browserSettings !== "object" || Array.isArray(record.browserSettings)) {
      return false;
    }
    const browser = record.browserSettings as Record<string, unknown>;
    if (typeof browser.enabled !== "boolean" || typeof browser.autoOpenOnToolUse !== "boolean") return false;
    // Optional for older callers (then the current value is kept), but never null / non-boolean.
    if (browser.evaluateEnabled !== undefined && typeof browser.evaluateEnabled !== "boolean") return false;
  }

  return true;
}

export class ProviderSettingsService {
  private readonly logger: Logger;
  private readonly storagePath: string;
  private state: ProviderSettings = createDefaultSettings();

  constructor({
    logger = createLogger("providers"),
    storagePath = defaultProviderSettingsPath()
  }: {
    logger?: Logger;
    storagePath?: string;
  } = {}) {
    this.logger = logger;
    this.storagePath = storagePath;
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.storagePath)) {
      return;
    }
    try {
      const raw = fs.readFileSync(this.storagePath, "utf8");
      this.state = normalizeSettings(JSON.parse(raw));
    } catch (error) {
      this.logger.error("providers_load_failed", { error: String(error) });
      this.state = createDefaultSettings();
    }
  }

  private persist(): void {
    fs.writeFileSync(this.storagePath, JSON.stringify(this.state, null, 2), "utf8");
  }

  /** Writes to a temp file in the same directory and renames it over the target, so a failure never leaves a partial file. */
  private persistAtomic(next: ProviderSettings): void {
    const dir = path.dirname(this.storagePath);
    const tmpPath = path.join(dir, `.${path.basename(this.storagePath)}.${process.pid}.${Date.now()}.tmp`);
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmpPath, this.storagePath);
  }

  getState(): ProviderSettings {
    return {
      ...this.state,
      customProvider: { ...this.state.customProvider },
      networkProxy: { ...this.state.networkProxy },
      windowsSandbox: { ...this.state.windowsSandbox },
      chatSettings: { ...this.state.chatSettings },
      heartbeatSettings: { ...this.state.heartbeatSettings },
      browserSettings: { ...this.state.browserSettings }
    };
  }

  /** Validate and normalize a save payload without persisting or mutating state. */
  preview(payload: unknown): ProviderSettingsSaveResult {
    if (!isValidSavePayload(payload)) {
      return {
        ok: false,
        error: {
          code: "INVALID_PROVIDER_SETTINGS",
          message: "provider settings の形式が不正です"
        }
      };
    }

    const record = payload as Record<string, unknown>;
    const browserSettings = record.browserSettings as Record<string, unknown> | undefined;
    const normalized = normalizeSettings(
      browserSettings === undefined
        ? { ...record, browserSettings: this.state.browserSettings }
        : browserSettings.evaluateEnabled === undefined
          ? { ...record, browserSettings: { ...browserSettings, evaluateEnabled: this.state.browserSettings.evaluateEnabled } }
          : payload
    );
    return { ok: true, state: normalized };
  }

  save(payload: unknown): ProviderSettingsSaveResult {
    const preview = this.preview(payload);
    if (!preview.ok) return preview;

    this.state = preview.state;
    this.state.updatedAt = Date.now();
    this.persist();

    return { ok: true, state: this.getState() };
  }

  /**
   * Updates only the active provider's model field. Validates against the current state at call
   * time (so a stale `expectedActiveProvider` after a provider switch is rejected as a conflict),
   * persists atomically, and only then publishes the new in-memory state. Unlike save(), this
   * never mutates this.state before the write succeeds.
   */
  saveModel(payload: { expectedActiveProvider: ActiveProvider; modelId: string }): ProviderSettingsSaveModelResult {
    const modelId = payload.modelId.trim();
    if (!modelId) {
      return {
        ok: false,
        error: { code: "INVALID_MODEL_ID", message: "modelId は空にできません" }
      };
    }
    if (payload.expectedActiveProvider !== this.state.activeProvider) {
      return {
        ok: false,
        error: {
          code: "PROVIDER_MISMATCH",
          message: "アクティブなプロバイダが変更されたため、モデルを保存できませんでした"
        }
      };
    }

    const next: ProviderSettings = {
      ...this.state,
      customProvider: { ...this.state.customProvider },
      networkProxy: { ...this.state.networkProxy },
      windowsSandbox: { ...this.state.windowsSandbox },
      chatSettings: { ...this.state.chatSettings },
      heartbeatSettings: { ...this.state.heartbeatSettings },
      browserSettings: { ...this.state.browserSettings },
      updatedAt: Date.now()
    };
    if (next.activeProvider === "custom-openai-completions") {
      next.customProvider.modelId = modelId;
    } else {
      next.oauthModelId = modelId;
    }

    try {
      this.persistAtomic(next);
    } catch (error) {
      return {
        ok: false,
        error: {
          code: "MODEL_PERSIST_FAILED",
          message: `モデルを保存できませんでした: ${error instanceof Error ? error.message : String(error)}`
        }
      };
    }

    this.state = next;
    return { ok: true, state: this.getState() };
  }
}

export function isCustomProviderReady(settings: ProviderSettings): boolean {
  return Boolean(
    (settings.customProvider.apiKey.trim() || settings.customProvider.baseUrl.trim()) &&
    settings.customProvider.modelId.trim()
  );
}
