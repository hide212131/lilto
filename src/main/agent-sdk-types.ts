import type { PromptImage } from "../shared/prompt-images";
import type { BrowserInstructionUpdate, BrowserMcpLaunch } from "./agent-sdk-config";
export type CodexConfig = Record<string, unknown>;

export type SessionThreadOptions = {
  sandboxMode: "danger-full-access" | "workspace-write";
  config?: CodexConfig;
};

export type AgentError = {
  code: string;
  message: string;
  details: string | null;
  retryable: boolean;
};

/** Identifies the backend item a set of choice buttons answers, for history reconciliation (Issue #58). */
export type ChoiceResponseId = { conversationId?: string; threadId: string; itemId: string };

type AgentSuccess = {
  ok: true;
  text: string;
  /** Present only for a persistent dialog turn whose final reply ends with a valid lilto-choices block. */
  choices?: string[];
  /** `text` with the lilto-choices block removed, for display next to `choices`. */
  displayText?: string;
  responseId?: ChoiceResponseId;
};
type AgentFailure = { ok: false; error: AgentError };
export type AgentResult = AgentSuccess | AgentFailure;

export type RuntimeModel = {
  id: string;
  baseUrl?: string;
};

/**
 * Browser context of one managed (regular conversation) run. Absent = the run is outside this feature.
 * `update` is the state lilto must have announced to the thread; `launch` is the run-scoped capability and
 * exists only while the browser is ON, so cached threads never hold a token.
 */
/**
 * `instructionScope: "turn"` marks a capability issued for a single turn on a brand-new auxiliary thread (a
 * targeted scheduler follow-up): the App Server adapter must not touch the persistent instruction store, must
 * always send the update, and must not reuse this across turns.
 */
export type BrowserRunOptions = { update: BrowserInstructionUpdate; launch?: BrowserMcpLaunch; instructionScope?: "turn" };

export type RunStreamedOptions = { signal?: AbortSignal; images?: PromptImage[]; browserRun?: BrowserRunOptions };

export type Thread = {
  id: string | null;
  steer?(input: string, images?: PromptImage[]): Promise<void>;
  runStreamed(input: string, options?: RunStreamedOptions): Promise<{ events: AsyncGenerator<ThreadEvent> }>;
};

export type ThreadEvent =
  | { type: "thread.started"; thread_id: string }
  | { type: "turn.failed"; error: { message: string } }
  | { type: "error"; message: string }
  | { type: "item.started" | "item.updated" | "item.completed"; item: ThreadItem }
  | { type: string };

export type ThreadItem =
  | { id: string; type: "reasoning"; text: string }
  | { id: string; type: "agent_message"; text: string; phase?: string }
  | { id: string; type: "command_execution"; command: string; status: "in_progress" | "completed" | "failed" }
  | { id: string; type: "mcp_tool_call"; tool: string; server: string; arguments: unknown; status: "in_progress" | "completed" | "failed" }
  | { id: string; type: "error"; message?: string; text?: string; error?: { message?: string; code?: string } }
  | { id: string; type: string };
