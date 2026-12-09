import { LitElement, html, css, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { marked } from "marked";
import type { AssistantToolProgress, Message } from "../types.js";
import { formatMessageTimestamp } from "../../shared/format-message-timestamp.js";

const MASCOT_URL = "./mascot.png";

@customElement("lilt-message-list")
export class LiltMessageList extends LitElement {
  @property({ type: Array }) messages: Message[] = [];
  @property({ type: Boolean }) showToolExecutionDetails = false;
  @property() conversationId = "";
  @property({ type: Boolean }) hasOlder = false;
  @property({ type: Boolean }) hasNewer = false;
  @property({ type: Boolean }) historyLoading = false;
  @property() historyError = "";
  private _stickToBottom = true;
  private _lastScrollTop = 0;
  private _restoringScroll = false;
  private _anchor: { id: string; offset: number } | null = null;
  private _resetScroll = false;
  private static readonly THINKING_PREVIEW_LINES = 24;
  private static readonly TOOL_PREVIEW_LINES = 16;
  private _expandedThinkingById = new Set<string>();
  private _expandedThinkingMoreById = new Set<string>();

  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      --message-bubble-max-width: min(52rem, calc(100vw - 220px));
    }
    .chat {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 16px 8px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      align-items: stretch;
    }
    .history-control {
      align-self: center;
      flex-shrink: 0;
      padding: 8px 16px;
      border: 1px solid var(--line, #dddddf);
      border-radius: 8px;
      background: var(--surface, #fff);
      color: var(--text, #1f2328);
      cursor: pointer;
    }
    .history-error { color: #b91c1c; font-size: 13px; }
    .msg {
      width: calc(100% - 32px);
      box-sizing: border-box;
      padding: 10px 14px;
      border-radius: 10px;
      line-height: 1.5;
      font-size: 14px;
      font-family: "Hiragino Sans", "Yu Gothic", sans-serif;
    }
    .message-image { display: block; max-width: min(280px, 100%); max-height: 240px; border-radius: 10px; margin: 4px 0 8px; object-fit: contain; }
    .msg-user {
      margin-left: auto;
      margin-right: 0;
      align-self: flex-end;
      background: #faf6f2;
      border: 1px solid #f0d8c5;
      width: fit-content;
      max-width: var(--message-bubble-max-width);
    }
    .msg-assistant {
      margin-right: auto;
      background: #ffffff;
      border: 1px solid #e5e7eb;
      white-space: normal;
    }
    .msg-system {
      margin-right: auto;
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      color: #374151;
    }
    .msg-error {
      margin-right: auto;
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #7f1d1d;
    }
    .msg-pending {
      opacity: 0.8;
    }
    .msg-wrapper {
      display: contents;
    }
    .msg-wrapper-user {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      align-self: flex-end;
      gap: 4px;
      width: fit-content;
      max-width: 100%;
      margin-left: auto;
    }
    .msg-wrapper-error {
      display: flex;
      justify-content: flex-start;
      align-self: flex-start;
      max-width: 100%;
    }
    .msg-shell {
      position: relative;
      display: inline-flex;
      width: fit-content;
      min-width: 0;
      max-width: 100%;
    }
    .msg-shell-user {
      align-self: flex-end;
    }
    .msg-shell-error {
      max-width: var(--message-bubble-max-width);
    }
    .assistant-main {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      flex: 0 1 auto;
      min-width: 0;
      max-width: var(--message-bubble-max-width);
    }
    .msg-timestamp {
      position: absolute;
      font-size: 11px;
      line-height: 1.2;
      color: #9ca3af;
      white-space: nowrap;
      user-select: none;
      bottom: 0;
    }
    .msg-shell-user .msg-timestamp {
      right: calc(100% + 8px);
    }
    .msg-shell-assistant .msg-timestamp,
    .msg-shell-error .msg-timestamp {
      left: calc(100% + 8px);
    }
    .msg-actions {
      display: flex;
      gap: 4px;
      opacity: 0;
      transition: opacity 0.15s;
    }
    .msg-wrapper-user:hover .msg-actions,
    .assistant-row:hover .msg-actions {
      opacity: 1;
    }
    .msg-actions-assistant {
      margin-top: 4px;
      justify-content: flex-start;
    }
    .action-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      border: 1px solid #e5e7eb;
      border-radius: 6px;
      background: #ffffff;
      cursor: pointer;
      color: #6b7280;
      padding: 0;
      transition: background 0.1s, color 0.1s;
    }
    .action-btn:hover {
      background: #f3f4f6;
      color: #111827;
    }
    .action-btn svg {
      width: 14px;
      height: 14px;
      flex-shrink: 0;
    }
    .assistant-progress {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-bottom: 8px;
    }
    .assistant-status {
      font-size: 12px;
      color: #4b5563;
      line-height: 1.4;
      white-space: pre-wrap;
    }
    .tool-label {
      font-size: 13px;
      color: #6b7280;
      font-style: italic;
      line-height: 1.4;
      white-space: pre-wrap;
    }
    .thinking-block {
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      background: #f9fafb;
      overflow: hidden;
    }
    .thinking-summary {
      cursor: pointer;
      list-style: none;
      font-size: 12px;
      color: #4b5563;
      padding: 8px 10px;
      user-select: none;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .thinking-summary.pending {
      background: linear-gradient(90deg, #6b7280 0%, #111827 50%, #6b7280 100%);
      background-size: 200% 100%;
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
      animation: thinking-shimmer 2s ease-in-out infinite;
    }
    .thinking-main {
      border-top: 1px solid #e5e7eb;
    }
    .thinking-body {
      margin: 0;
      padding: 10px;
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
      color: #374151;
      max-height: 180px;
      overflow: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    }
    .thinking-more,
    .tool-more {
      border-top: 1px solid #e5e7eb;
      background: #fff;
    }
    .thinking-more > summary,
    .tool-more > summary {
      cursor: pointer;
      list-style: none;
      font-size: 12px;
      color: #4b5563;
      padding: 8px 10px;
      user-select: none;
    }
    .tool-block {
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      overflow: hidden;
      background: #ffffff;
    }
    .tool-disclosure {
      align-self: flex-start;
      min-width: 0;
      max-width: 100%;
    }
    .tool-disclosure > summary {
      display: block;
      width: fit-content;
      min-height: 20px;
      border-radius: 5px;
      color: #9ca3af;
      cursor: pointer;
      list-style: none;
      transition: background 0.12s, color 0.12s, opacity 0.12s;
    }
    .tool-disclosure > summary::-webkit-details-marker {
      display: none;
    }
    .tool-disclosure > summary:hover,
    .tool-disclosure[open] > summary {
      background: #f3f4f6;
      color: #6b7280;
      opacity: 1;
    }
    .tool-disclosure > summary svg {
      width: 13px;
      height: 13px;
      padding: 3px;
      vertical-align: middle;
    }
    .tool-details {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: 4px;
    }
    .tool-header {
      font-size: 12px;
      color: #374151;
      padding: 7px 10px;
      background: #f9fafb;
      border-bottom: 1px solid #e5e7eb;
      font-weight: 600;
    }
    .tool-console {
      margin: 0;
      padding: 6px 10px;
      font-size: 12px;
      line-height: 1.45;
      white-space: pre-wrap;
      color: #111827;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
      max-height: 180px;
      overflow: auto;
      background: #ffffff;
    }
    .tool-console-compact {
      padding-top: 2px;
      padding-bottom: 2px;
      line-height: 1.25;
    }
    .assistant-answer {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px dashed #e5e7eb;
    }
    .markdown {
      line-height: 1.6;
    }
    .markdown p {
      margin: 0 0 8px;
    }
    .markdown p:last-child {
      margin-bottom: 0;
    }
    .markdown h1, .markdown h2, .markdown h3,
    .markdown h4, .markdown h5, .markdown h6 {
      margin: 12px 0 6px;
      font-weight: 600;
      line-height: 1.3;
    }
    .markdown h1 { font-size: 1.4em; }
    .markdown h2 { font-size: 1.2em; }
    .markdown h3 { font-size: 1.05em; }
    .markdown ul, .markdown ol {
      margin: 0 0 8px;
      padding-left: 20px;
    }
    .markdown li {
      margin-bottom: 2px;
    }
    .markdown code {
      background: #f3f4f6;
      border: 1px solid #e5e7eb;
      border-radius: 3px;
      padding: 1px 4px;
      font-size: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    }
    .markdown pre {
      background: #f3f4f6;
      border: 1px solid #e5e7eb;
      border-radius: 6px;
      padding: 10px;
      overflow-x: auto;
      margin: 0 0 8px;
    }
    .markdown pre code {
      background: none;
      border: none;
      padding: 0;
      font-size: 12px;
    }
    .markdown blockquote {
      margin: 0 0 8px;
      padding: 4px 12px;
      border-left: 3px solid #d1d5db;
      color: #6b7280;
    }
    .markdown a {
      color: #2563eb;
      text-decoration: underline;
    }
    .markdown table {
      border-collapse: collapse;
      margin-bottom: 8px;
      width: 100%;
    }
    .markdown th, .markdown td {
      border: 1px solid #e5e7eb;
      padding: 4px 8px;
    }
    .markdown th {
      background: #f9fafb;
      font-weight: 600;
    }
    .markdown hr {
      border: none;
      border-top: 1px solid #e5e7eb;
      margin: 8px 0;
    }
    @keyframes thinking-shimmer {
      0% {
        background-position: -200% 0;
      }
      100% {
        background-position: 200% 0;
      }
    }
    @media (max-width: 720px) {
      :host {
        --message-bubble-max-width: calc(100vw - 128px);
      }
      .msg {
        width: calc(100% - 8px);
      }
      .assistant-row {
        gap: 8px;
      }
      .msg-timestamp {
        font-size: 10px;
      }
    }
    .assistant-row {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      width: 100%;
      max-width: 100%;
      margin-right: auto;
    }
    .mascot-avatar {
      flex-shrink: 0;
      width: 44px;
      height: 48px;
      margin-top: 2px;
    }
    .mascot-avatar img {
      width: 44px;
      height: 48px;
      object-fit: contain;
    }
    .mascot-avatar.talking img {
      animation: mascot-talk 0.4s ease-in-out infinite alternate;
      transform-origin: 50% 100%;
    }
    @keyframes mascot-talk {
      0%   { transform: scaleY(1) translateY(0); }
      100% { transform: scaleY(1.06) translateY(-2px); }
    }
    .assistant-row .msg-assistant {
      flex: 0 1 auto;
      min-width: 0;
      width: fit-content;
      max-width: 100%;
    }
    .msg-shell-error .msg-error {
      flex: 0 1 auto;
      min-width: 0;
      width: fit-content;
      max-width: 100%;
    }
    .choice-buttons {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 6px;
      max-width: var(--message-bubble-max-width);
    }
    .choice-button {
      min-height: 44px;
      padding: 8px 16px;
      border: 1px solid #d8c5b0;
      border-radius: 10px;
      background: #ffffff;
      color: #1f2328;
      font-size: 14px;
      cursor: pointer;
      transition: background 0.1s, opacity 0.1s;
    }
    .choice-button:hover:not(:disabled) {
      background: #faf6f2;
    }
    .choice-button:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }
    .choice-button:disabled {
      cursor: default;
      opacity: 0.6;
    }
    .choice-button-selected {
      border-color: #2563eb;
      background: #eff6ff;
      opacity: 1;
    }
    .choice-status {
      margin-top: 4px;
      font-size: 12px;
      color: #6b7280;
    }
    .choice-status-failed {
      color: #b91c1c;
    }
  `;

  protected willUpdate(changed: PropertyValues) {
    this._resetScroll = changed.has("conversationId");
    if (this._resetScroll) this._stickToBottom = true;
    const chat = this.renderRoot.querySelector<HTMLElement>(".chat");
    this._anchor = null;
    if (chat && !this._resetScroll && (!this._stickToBottom || this.hasNewer)) {
      const top = chat.getBoundingClientRect().top;
      const visible = [...chat.querySelectorAll<HTMLElement>("[data-message-id]")]
        .find((element) => element.getBoundingClientRect().bottom > top);
      if (visible) this._anchor = { id: visible.dataset.messageId!, offset: visible.getBoundingClientRect().top - top };
    }
  }

  updated() {
    const keys = new Set(this.messages.map((message) => this._stateKeyForMessage(message)));
    for (const key of this._expandedThinkingById) if (!keys.has(key)) this._expandedThinkingById.delete(key);
    for (const key of this._expandedThinkingMoreById) if (!keys.has(key)) this._expandedThinkingMoreById.delete(key);
    const chat = this.renderRoot.querySelector<HTMLElement>(".chat");
    if (!chat) return;
    this._restoringScroll = true;
    if (this._resetScroll || (this._stickToBottom && !this.hasNewer)) {
      chat.scrollTop = chat.scrollHeight;
    } else if (this._anchor) {
      const anchor = [...chat.querySelectorAll<HTMLElement>("[data-message-id]")]
        .find((element) => element.dataset.messageId === this._anchor!.id);
      if (anchor) chat.scrollTop += anchor.getBoundingClientRect().top - chat.getBoundingClientRect().top - this._anchor.offset;
    }
    this._lastScrollTop = chat.scrollTop;
    requestAnimationFrame(() => { this._restoringScroll = false; });
  }

  get isFollowingLatest() {
    return this._stickToBottom && !this.hasNewer;
  }

  followLatest() {
    this._stickToBottom = true;
    this.requestUpdate();
  }

  private _loadHistory(direction: "older" | "newer") {
    if (this.historyLoading) return;
    // A page insertion must preserve the visible message, including at the
    // old bottom when loading newer history after evicting recent pages.
    this._stickToBottom = false;
    this.dispatchEvent(new CustomEvent("load-history", { detail: { direction }, bubbles: true, composed: true }));
  }

  private _onScroll(event: Event) {
    if (this._restoringScroll) return;
    const chat = event.currentTarget as HTMLElement;
    const upwards = chat.scrollTop < this._lastScrollTop;
    const downwards = chat.scrollTop > this._lastScrollTop;
    this._lastScrollTop = chat.scrollTop;
    const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
    this._stickToBottom = atBottom && !this.hasNewer;
    if (!this.historyError && upwards && chat.scrollTop < 80 && this.hasOlder) this._loadHistory("older");
    else if (!this.historyError && downwards && atBottom && this.hasNewer) this._loadHistory("newer");
  }

  private _handleThinkingToggle(messageId: string, event: Event) {
    const details = event.currentTarget as HTMLDetailsElement;
    if (details.open) {
      this._expandedThinkingById.add(messageId);
      return;
    }
    this._expandedThinkingById.delete(messageId);
  }

  private _handleThinkingMoreToggle(messageId: string, event: Event) {
    const details = event.currentTarget as HTMLDetailsElement;
    if (details.open) {
      this._expandedThinkingMoreById.add(messageId);
      return;
    }
    this._expandedThinkingMoreById.delete(messageId);
  }

  private _stateKeyForMessage(message: Message): string {
    return message.requestId ? `req:${message.requestId}` : `msg:${message.id}`;
  }

  private _renderMarkdown(text: string) {
    const html = marked.parse(text, { async: false, breaks: true }) as string;
    return unsafeHTML(`<div class="markdown">${html}</div>`);
  }

  private _handleChatClick(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    const link = target.closest("a");
    if (!(link instanceof HTMLAnchorElement)) {
      return;
    }

    const href = link.getAttribute("href");
    if (!href) {
      return;
    }

    let resolvedUrl: URL;
    try {
      resolvedUrl = new URL(href, window.location.href);
    } catch {
      return;
    }

    if (resolvedUrl.protocol !== "http:" && resolvedUrl.protocol !== "https:") {
      return;
    }

    event.preventDefault();
    void window.lilto.openExternalUrl(resolvedUrl.toString());
  }

  private _renderAssistantBody(message: Message) {
    const bodyText = message.choiceButtons ? message.choiceButtons.displayText : message.text;
    const progress = message.progress;
    if (!progress) {
      return bodyText ? this._renderMarkdown(bodyText) : html``;
    }

    const thinkingLines = progress.thinkingText ? progress.thinkingText.split("\n") : [];
    const thinkingPreview = thinkingLines.slice(0, LiltMessageList.THINKING_PREVIEW_LINES).join("\n");
    const thinkingRest = thinkingLines.slice(LiltMessageList.THINKING_PREVIEW_LINES).join("\n");
    const hasThinkingRest = thinkingLines.length > LiltMessageList.THINKING_PREVIEW_LINES;

    const hasAnswer =
      Boolean(bodyText?.trim()) &&
      bodyText !== "実行開始を待っています..." &&
      bodyText !== "実行中...";

    const hasVisibleProgress =
      progress.statusLines.length > 0 ||
      Boolean(progress.thinkingText) ||
      progress.tools.length > 0 ||
      Boolean(message.pending && progress.pendingLabel);

    const stateKey = this._stateKeyForMessage(message);
    // A commentary starts a group; subsequent commands share its disclosure
    // until the agent supplies the next commentary.
    const toolGroups: { label?: string; tools: AssistantToolProgress[] }[] = [];
    for (const tool of progress.tools) {
      if (tool.label?.trim() || toolGroups.length === 0) {
        toolGroups.push({ label: tool.label, tools: [] });
      }
      toolGroups[toolGroups.length - 1].tools.push(tool);
    }

    return html`
      ${hasVisibleProgress ? html`<div class="assistant-progress">
        ${progress.statusLines.length > 0
          ? html`<div class="assistant-status">${progress.statusLines.join("\n")}</div>`
          : ""}

        ${progress.thinkingText
          ? html`
              <details
                class="thinking-block"
                .open=${message.pending || this._expandedThinkingById.has(stateKey)}
                @toggle=${(event: Event) => this._handleThinkingToggle(stateKey, event)}
              >
                <summary class="thinking-summary ${message.pending ? "pending" : ""}">Thinking...</summary>
                <div class="thinking-main">
                  <pre class="thinking-body">${thinkingPreview}</pre>
                  ${hasThinkingRest
                    ? html`
                        <details
                          class="thinking-more"
                          .open=${this._expandedThinkingMoreById.has(stateKey)}
                          @toggle=${(event: Event) => this._handleThinkingMoreToggle(stateKey, event)}
                        >
                          <summary>残り ${thinkingLines.length - LiltMessageList.THINKING_PREVIEW_LINES} 行を表示</summary>
                          <pre class="thinking-body">${thinkingRest}</pre>
                        </details>
                      `
                    : ""}
                </div>
              </details>
            `
          : ""}

        ${toolGroups.map((group) => html`
          <details class="tool-disclosure" .open=${this.showToolExecutionDetails}>
            <summary title="コマンド詳細を表示" aria-label="コマンド詳細を表示">
              ${group.label ? html`<span class="tool-label">${group.label}</span>` : ""}
              ${this._terminalIcon()}
            </summary>
            <div class="tool-details">
              ${group.tools.map((tool) => {
                const commandText = tool.detail ? `> ${tool.detail}` : "(詳細なし)";
                const toolLines = commandText.split("\n");
                const toolPreview = toolLines.slice(0, LiltMessageList.TOOL_PREVIEW_LINES).join("\n");
                const toolRest = toolLines.slice(LiltMessageList.TOOL_PREVIEW_LINES).join("\n");
                const hasToolRest = toolLines.length > LiltMessageList.TOOL_PREVIEW_LINES;
                const isCompact = toolLines.length <= 1;

                return html`
                    <div class="tool-block">
                      <div class="tool-header">Running command: ${tool.toolName}</div>
                      <pre class="tool-console ${isCompact ? "tool-console-compact" : ""}">${toolPreview}</pre>
                      ${hasToolRest
                        ? html`
                            <details class="tool-more">
                              <summary>残り ${toolLines.length - LiltMessageList.TOOL_PREVIEW_LINES} 行を表示</summary>
                              <pre class="tool-console ${toolRest.includes("\n") ? "" : "tool-console-compact"}">${toolRest}</pre>
                            </details>
                          `
                        : ""}
                    </div>
                `;
              })}
            </div>
          </details>
        `)}

        ${message.pending && progress.pendingLabel ? html`<div class="tool-label">${progress.pendingLabel}</div>` : ""}
      </div>` : ""}
      ${hasAnswer ? html`<div class="${hasVisibleProgress ? "assistant-answer" : ""}">${this._renderMarkdown(bodyText!)}</div>` : ""}
    `;
  }

  private _onChoiceClick(message: Message, index: number) {
    this.dispatchEvent(new CustomEvent("choice-selected", {
      detail: { conversationId: this.conversationId, messageId: message.id, index },
      bubbles: true,
      composed: true
    }));
  }

  private _renderChoiceButtons(message: Message) {
    const choiceButtons = message.choiceButtons;
    if (!choiceButtons) {
      return html``;
    }
    const state = choiceButtons.state;
    const clickable = state === "pending";
    return html`
      <div class="choice-buttons" role="group" aria-label="選択肢">
        ${choiceButtons.choices.map((label, index) => html`
          <button
            type="button"
            class="choice-button ${state === "selected" && choiceButtons.selectedChoiceIndex === index ? "choice-button-selected" : ""}"
            ?disabled=${!clickable}
            @click=${() => this._onChoiceClick(message, index)}
          >${label}${state === "selected" && choiceButtons.selectedChoiceIndex === index ? " (選択済み)" : ""}</button>
        `)}
      </div>
      ${state === "selecting" ? html`<div class="choice-status">送信中...</div>` : ""}
      ${state === "failed" ? html`<div class="choice-status choice-status-failed">選択による送信を確認できませんでした</div>` : ""}
      ${!choiceButtons.state ? html`<div class="choice-status">この候補は読み取り専用です</div>` : ""}
    `;
  }

  private _copyIcon() {
    return html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="5" y="5" width="8" height="9" rx="1.5"/>
      <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11"/>
    </svg>`;
  }

  private _terminalIcon() {
    return html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2"/>
      <path d="m4.5 6 2 1.7-2 1.7M8.5 9.4h3"/>
    </svg>`;
  }

  private _reloadIcon() {
    return html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M13.5 8A5.5 5.5 0 1 1 10 3.04"/>
      <polyline points="10 1 10 4 13 4"/>
    </svg>`;
  }

  private _copyText(text: string) {
    void navigator.clipboard.writeText(text);
  }

  private _retryMessage(message: Message) {
    this.dispatchEvent(new CustomEvent("retry-message", {
      detail: { messageId: message.id, text: message.text },
      bubbles: true,
      composed: true
    }));
  }

  private _renderMessageTimestamp(message: Message, side: "user" | "assistant" | "error") {
    return html`<div class="msg-timestamp msg-timestamp-${side}">${formatMessageTimestamp(message.createdAt)}</div>`;
  }

  render() {
    return html`
      <div class="chat" aria-live="polite" @click=${this._handleChatClick} @scroll=${this._onScroll}>
        ${this.hasOlder ? html`<button class="history-control history-older" ?disabled=${this.historyLoading} @click=${() => this._loadHistory("older")}>${this.historyLoading ? "読み込み中…" : "以前の履歴を読み込む"}</button>` : ""}
        ${this.historyError ? html`<div class="history-error" role="alert">${this.historyError}</div>` : ""}
        ${this.messages.map(
          (m) => m.role === "assistant"
            ? html`
                <div class="assistant-row" data-message-id=${m.id}>
                  <div class="mascot-avatar ${m.pending ? "talking" : ""}">
                    <img src=${MASCOT_URL} alt="" aria-hidden="true" draggable="false"/>
                  </div>
                  <div class="assistant-main">
                    <div class="msg-shell msg-shell-assistant">
                      <div class="msg msg-assistant ${m.pending ? "msg-pending" : ""}">${this._renderAssistantBody(m)}</div>
                      ${this._renderMessageTimestamp(m, "assistant")}
                    </div>
                    ${!m.pending ? this._renderChoiceButtons(m) : ""}
                    ${!m.pending && m.text ? html`
                      <div class="msg-actions msg-actions-assistant">
                        <button class="action-btn" title="コピー" @click=${() => this._copyText(m.text ?? "")}>
                          ${this._copyIcon()}
                        </button>
                      </div>
                    ` : ""}
                  </div>
                </div>
              `
            : m.role === "user"
              ? html`
                  <div class="msg-wrapper-user" data-message-id=${m.id}>
                    <div class="msg-shell msg-shell-user">
                      ${this._renderMessageTimestamp(m, "user")}
                      <div class="msg msg-user ${m.pending ? "msg-pending" : ""}">${m.images?.map((image) => html`<img class="message-image" src=${image.dataUrl} alt=${image.name} loading="lazy" />`)}${this._renderMarkdown(m.text ?? "")}</div>
                    </div>
                    <div class="msg-actions">
                      <button class="action-btn" title="再送信" @click=${() => this._retryMessage(m)}>
                        ${this._reloadIcon()}
                      </button>
                      <button class="action-btn" title="コピー" @click=${() => this._copyText(m.text ?? "")}>
                        ${this._copyIcon()}
                      </button>
                    </div>
                  </div>
                `
              : m.role === "error"
                ? html`
                    <div class="msg-wrapper-error" data-message-id=${m.id}>
                      <div class="msg-shell msg-shell-error">
                        <div class="msg msg-error ${m.pending ? "msg-pending" : ""}">${m.images?.map((image) => html`<img class="message-image" src=${image.dataUrl} alt=${image.name} loading="lazy" />`)}${this._renderMarkdown(m.text ?? "")}</div>
                        ${this._renderMessageTimestamp(m, "error")}
                      </div>
                    </div>
                  `
              : html`<div data-message-id=${m.id} class="msg msg-${m.role} ${m.pending ? "msg-pending" : ""}">${m.images?.map((image) => html`<img class="message-image" src=${image.dataUrl} alt=${image.name} loading="lazy" />`)}${this._renderMarkdown(m.text ?? "")}</div>`
        )}
        ${this.hasNewer ? html`<button class="history-control history-newer" ?disabled=${this.historyLoading} @click=${() => this._loadHistory("newer")}>${this.historyLoading ? "読み込み中…" : "新しい履歴を読み込む"}</button>` : ""}
      </div>
    `;
  }
}
