import { MAX_PROMPT_IMAGES, MAX_IMAGE_BYTES, type PromptImage } from "../../shared/prompt-images.js";
import { LitElement, html, css } from "lit";
import { live } from "lit/directives/live.js";
import { customElement, property, query, state } from "lit/decorators.js";
import { AudioRecorder } from "../audio-recorder.js";
import type { ModelOption } from "../model-options.js";

export type ModelListState = "pending" | "loading" | "ready" | "empty" | "error";

@customElement("lilt-composer")
export class LiltComposer extends LitElement {
  @property({ type: Boolean }) disabled = false;
  @property({ type: Boolean }) isSending = false;
  @property({ type: Boolean }) enterToSend = false;

  /** e.g. "モデル · ChatGPT Login" or "モデル · <カスタム名 / API Key>" */
  @property({ type: String }) modelLabel = "";
  @property({ type: Array }) modelOptions: ModelOption[] = [];
  @property({ type: String }) modelId = "";
  @property({ type: String }) modelListState: ModelListState = "pending";
  @property({ type: String }) modelListMessage = "";
  /** True while the picker's own saved selection is in flight; blocks starting a new turn. */
  @property({ type: Boolean }) modelSaving = false;
  /** True while Settings is open or about to open; the picker and the modal must not write concurrently. */
  @property({ type: Boolean }) modelPickerLocked = false;

  @state() private _images: PromptImage[] = [];
  @state() private _imageError = "";
  @state() private _readingImages = false;
  private _imageDrafts = new Map<string | null, PromptImage[]>();

  restoreImages(images: PromptImage[], sessionId = this._draftSessionId) {
    const current = sessionId === this._draftSessionId ? this._images : this._imageDrafts.get(sessionId) ?? [];
    const restored = [...images, ...current];
    if (sessionId === this._draftSessionId) this._images = restored;
    this._imageDrafts.set(sessionId, restored);
  }

  private _onPaste(event: ClipboardEvent) {
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile()).filter((file): file is File => file !== null);
    if (!files.length || this.disabled) return;
    event.preventDefault();
    void this._addImages(files);
  }

  private async _addImages(files: File[]) {
    if (this._readingImages) return;
    const sessionId = this._draftSessionId;
    this._readingImages = true;
    this._imageError = "";
    try {
      for (const file of files) {
        if ((sessionId === this._draftSessionId ? this._images : this._imageDrafts.get(sessionId) ?? []).length >= MAX_PROMPT_IMAGES) throw new Error("画像は最大4枚まで添付できます。");
        if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error("PNG / JPEG / WebP / GIF の画像を選んでください。");
        if (file.size > MAX_IMAGE_BYTES) throw new Error("画像は1枚5MBまでです。");
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("画像を読み込めませんでした。"));
          reader.readAsDataURL(file);
        });
        const current = sessionId === this._draftSessionId ? this._images : this._imageDrafts.get(sessionId) ?? [];
        const next = [...current, { name: file.name.slice(0, 255), dataUrl }];
        if (sessionId === this._draftSessionId) this._images = next;
        this._imageDrafts.set(sessionId, next);
      }
    } catch (error) {
      this._imageError = error instanceof Error ? error.message : String(error);
    } finally { this._readingImages = false; }
  }

  @state() private _dictationStatus = "";
  @state() private _dictationStatusKind: "idle" | "active" | "error" = "idle";
  @state() private _isRecording = false;
  @state() private _isTranscribing = false;
  @state() private _recordingLevel = 0;

  @query("textarea") private _textarea!: HTMLTextAreaElement;

  private _draftSessionId: string | null = null;

  private _draftKey(sessionId = this._draftSessionId): string {
    return `lilto.composer-draft.v1:${sessionId ?? "new"}`;
  }

  private _saveDraft() {
    try {
      const text = this.getDraftText();
      if (text) localStorage.setItem(this._draftKey(), text);
      else localStorage.removeItem(this._draftKey());
    } catch (error) {
      console.error("下書きを保存できませんでした", error);
    }
  }

  switchDraft(sessionId: string | null, migrate = false) {
    if (sessionId === this._draftSessionId) return;
    const text = this.getDraftText();
    this._imageDrafts.set(this._draftSessionId, this._images);
    this._images = migrate ? this._images : (this._imageDrafts.get(sessionId) ?? []);
    this._imageError = "";
    this._saveDraft();
    if (migrate) localStorage.removeItem(this._draftKey());
    this._draftSessionId = sessionId;
    if (!migrate) this._lastSentText = "";
    this._isComposing = false;
    void this._cancelRecording();
    this._textarea.value = migrate ? text : (localStorage.getItem(this._draftKey()) ?? "");
    this._saveDraft();
  }

  protected firstUpdated() {
    this._textarea.value = localStorage.getItem(this._draftKey()) ?? "";
  }

  /** Discards a removed conversation's saved drafts. Call after it is deselected, or switchDraft re-saves it. */
  discardDraft(sessionId: string) {
    this._imageDrafts.delete(sessionId);
    if (sessionId === this._draftSessionId) {
      this._images = [];
      this._textarea.value = "";
    }
    localStorage.removeItem(this._draftKey(sessionId));
  }

  getDraftText(): string {
    return this._textarea?.value ?? "";
  }

  restoreDraft(text: string, sessionId = this._draftSessionId) {
    if (sessionId !== this._draftSessionId) {
      const key = this._draftKey(sessionId);
      const draft = localStorage.getItem(key) ?? "";
      localStorage.setItem(key, draft ? `${text}\n${draft}` : text);
      return;
    }
    const draft = this.getDraftText();
    this._textarea.value = draft ? `${text}\n${draft}` : text;
    this._saveDraft();
    this.focusInput();
  }
  @query(".btn-dictation") private _dictationButton!: HTMLButtonElement;

  private _isComposing = false;
  private _compositionEndAt = 0;
  private _lastSentText = "";
  private _recorder: AudioRecorder | null = null;
  private readonly _platform = window.lilto.getPlatform();

  static styles = css`
    :host {
      display: block;
    }
    .composer-wrap {
      margin: 6px 0 12px;
      padding: 0 0 10px;
      display: flex;
      justify-content: center;
    }
    .composer {
      background: var(--surface, #ffffff);
      border: 1px solid var(--line, #dddddf);
      border-radius: 14px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      width: min(700px, calc(100% - 8px));
      box-shadow: 0 1px 0 rgba(17, 24, 39, 0.03);
    }
    .attachments { display: flex; gap: 10px; flex-wrap: wrap; }
    .attachment { position: relative; margin: 4px; }
    .attachment img { width: 80px; height: 80px; object-fit: cover; border-radius: 10px; border: 1px solid var(--line, #ddd); }
    .attachment button { position: absolute; right: -6px; top: -6px; width: 24px; height: 24px; padding: 0; }
    .image-error { color: #b91c1c; font-size: 13px; }
    .btn-attach { background: transparent; color: var(--text, #1f2328); border-color: var(--line, #ddd); padding: 8px 12px; font-size: 18px; }
    button:focus-visible { outline: 2px solid #2563eb; outline-offset: 3px; }
    textarea {
      width: 100%;
      min-height: 56px;
      max-height: 160px;
      border: 0;
      outline: none;
      font-size: 16px;
      line-height: 1.4;
      resize: vertical;
      background: transparent;
      color: var(--text, #1f2328);
      font-family: "Hiragino Sans", "Yu Gothic", sans-serif;
      box-sizing: border-box;
    }
    textarea::placeholder {
      color: #9ca3af;
    }
    textarea:disabled {
      cursor: not-allowed;
      opacity: 0.5;
    }
    .actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .hint {
      font-size: 14px;
      color: var(--muted, #6b7280);
      white-space: nowrap;
    }
    .left-block {
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 10px;
      flex-wrap: nowrap;
      min-width: 0;
      flex: 1 1 220px;
    }
    @media (max-width: 600px) {
      .left-block {
        flex-wrap: wrap;
      }
      .hint-block {
        flex-basis: 100%;
      }
    }
    .hint-block {
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 10px;
      flex-wrap: nowrap;
      min-width: 0;
      flex: 0 0 auto;
    }
    .model-row {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1 1 auto;
      flex-wrap: nowrap;
      font-size: 13px;
      color: var(--muted, #6b7280);
    }
    .model-label {
      white-space: nowrap;
      flex-shrink: 0;
    }
    .model-select {
      max-width: 180px;
      min-width: 96px;
      flex: 0 1 180px;
      font-family: "Hiragino Sans", "Yu Gothic", sans-serif;
      font-size: 13px;
      background: var(--surface, #ffffff);
      color: var(--text, #1f2328);
      border: 1px solid var(--line, #d1d5db);
      border-radius: 6px;
      padding: 3px 6px;
    }
    .model-select:disabled {
      cursor: not-allowed;
      opacity: 0.6;
    }
    .model-status {
      font-size: 12px;
      color: var(--muted, #6b7280);
      flex: 0 1 auto;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .model-status.error {
      color: #b91c1c;
    }
    .model-retry {
      white-space: nowrap;
      flex-shrink: 0;
      background: transparent;
      color: var(--accent, #111827);
      border: 1px solid var(--line, #d1d5db);
      border-radius: 999px;
      padding: 2px 10px;
      font-size: 12px;
      font-weight: 600;
    }
    .dictation-status {
      font-size: 13px;
      color: var(--muted, #6b7280);
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .dictation-status[data-kind="idle"] {
      flex: 0 0 auto;
      width: 0;
      overflow: hidden;
      white-space: nowrap;
    }
    .dictation-status[data-kind="active"] {
      min-height: 20px;
      color: #0f766e;
      font-weight: 600;
    }
    .dictation-status[data-kind="error"] {
      min-height: 20px;
      color: #b91c1c;
    }
    .meter {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      height: 18px;
      flex-shrink: 0;
    }
    .meter-bar {
      width: 3px;
      border-radius: 999px;
      background: currentColor;
      opacity: 0.3;
      transition: height 0.08s linear, opacity 0.08s linear;
    }
    .btn-group {
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    button {
      background: var(--accent, #111827);
      color: #fff;
      border: 1px solid var(--accent, #111827);
      border-radius: 999px;
      padding: 8px 14px;
      font-weight: 600;
      cursor: pointer;
      font-family: "Hiragino Sans", "Yu Gothic", sans-serif;
    }
    button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .btn-abort {
      background: #dc2626;
      border-color: #dc2626;
    }
    .btn-dictation {
      min-width: 42px;
      padding: 8px 12px;
      background: #fff;
      color: var(--accent, #111827);
      border-color: var(--line, #d1d5db);
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .btn-dictation[data-active="true"] {
      background: #ecfeff;
      border-color: #0f766e;
      color: #0f766e;
    }
    .btn-dictation svg {
      width: 18px;
      height: 18px;
      display: block;
    }
  `;

  render() {
    const hint = this.enterToSend ? "Enter で送信 / Shift+Enter で改行" : "Cmd/Ctrl + Enter で送信";
    const active = this._isRecording || this._isTranscribing;
    return html`
      <div class="composer-wrap">
        <div class="composer">
          ${this._images.length ? html`<div class="attachments" aria-label="添付画像">
            ${this._images.map((image, index) => html`<figure class="attachment">
              <img src=${image.dataUrl} alt=${image.name} />
              <button aria-label=${`画像 ${index + 1} を削除`} title="添付を削除" @click=${() => { this._images = this._images.filter((_, i) => i !== index); this._imageError = ""; }}>×</button>
            </figure>`)}
          </div>` : null}
          ${this._imageError ? html`<div class="image-error" role="alert">${this._imageError}</div>` : null}
          <input type="file" hidden multiple accept="image/png,image/jpeg,image/webp,image/gif"
            @change=${(event: Event) => { const input = event.target as HTMLInputElement; void this._addImages(Array.from(input.files ?? [])); input.value = ""; }} />
          <textarea
            aria-label="メッセージ"
            @paste=${this._onPaste}
            placeholder=${this.isSending ? "処理中の Agent に追加の指示を送信..." : "メッセージを入力、画像を貼り付け…"}
            .disabled=${this.disabled}
            @input=${this._saveDraft}
            @compositionstart=${this._onCompositionStart}
            @compositionend=${this._onCompositionEnd}
            @keydown=${this._onKeyDown}
          ></textarea>
          <div class="actions">
            <div class="left-block">
              ${this._renderModelRow()}
              <div class="hint-block">
                <span class="hint">${hint}</span>
                <span class="dictation-status" data-kind=${this._dictationStatusKind}>
                  ${active ? this._renderLevelMeter() : null}
                  <span>${this._dictationStatus || " "}</span>
                </span>
              </div>
            </div>
            <div class="btn-group">
              <button class="btn-attach" title="画像を添付" aria-label="画像を添付" ?disabled=${this.disabled || this._readingImages}
                @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>＋</button>
              <button
                class="btn-dictation"
                title="長押しで音声入力"
                aria-label="長押しで音声入力"
                ?disabled=${this.disabled || this.isSending || this._isTranscribing}
                data-active=${String(active)}
                @pointerdown=${this._onDictationPointerDown}
                @pointerup=${this._onDictationPointerUp}
                @pointercancel=${this._onDictationPointerCancel}
                @lostpointercapture=${this._onDictationPointerUp}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path
                    fill="currentColor"
                    d="M12 15a3 3 0 0 0 3-3V7a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm5-3a1 1 0 1 1 2 0 7 7 0 0 1-6 6.93V21h3a1 1 0 1 1 0 2H8a1 1 0 1 1 0-2h3v-2.07A7 7 0 0 1 5 12a1 1 0 1 1 2 0 5 5 0 1 0 10 0Z"
                  ></path>
                </svg>
              </button>
              ${this.isSending
                ? html`<button class="btn-abort" @click=${this._onAbort}>中断</button>`
                : null}
              <button class="btn-send" .disabled=${this.disabled || this._readingImages || (!this.isSending && this.modelSaving)} @click=${this._onSend}>${this.isSending ? "追加指示を送信" : "送信"}</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  focusInput() {
    this._textarea?.focus();
  }

  private _modelStatusText(): string {
    switch (this.modelListState) {
      case "loading":
        return "モデル一覧を取得中";
      case "empty":
        return this.modelListMessage || "利用可能なモデルがありません";
      case "error":
        return this.modelListMessage || "モデル一覧を取得できませんでした";
      case "pending":
        return this.modelListMessage || "Settings で接続を設定してください";
      default:
        return this.modelSaving ? "モデルを保存中..." : (this.modelListMessage || "");
    }
  }

  private _modelSelectDisabled(): boolean {
    if (this.isSending || this.modelSaving || this.modelPickerLocked) return true;
    if (this.modelListState !== "ready") return true;
    return !this.modelOptions.some((option) => !option.disabled);
  }

  private _renderModelRow() {
    const statusText = this._modelStatusText();
    const showRetry = this.modelListState === "error" || this.modelListState === "empty";
    return html`
      <div class="model-row" title=${this.modelId || "モデル未選択"}>
        <span class="model-label">${this.modelLabel || "モデル"}</span>
        <select
          class="model-select"
          aria-label="モデル"
          .disabled=${this._modelSelectDisabled()}
          .value=${live(this.modelId || "")}
          @change=${this._onModelChange}
        >
          ${this.modelOptions.map((option) => html`<option value=${option.id} ?disabled=${option.disabled}>${option.displayName}</option>`)}
        </select>
        ${statusText ? html`<span class="model-status ${this.modelListState === "error" ? "error" : ""}" role="status" title=${statusText}>${statusText}</span>` : null}
        ${showRetry ? html`<button type="button" class="model-retry" @click=${this._onModelRetry}>再試行</button>` : null}
      </div>
    `;
  }

  private _onModelChange(e: Event) {
    const modelId = (e.target as HTMLSelectElement).value;
    this.dispatchEvent(new CustomEvent("model-change", {
      detail: { modelId },
      bubbles: true,
      composed: true
    }));
  }

  private _onModelRetry() {
    this.dispatchEvent(new CustomEvent("model-retry", { bubbles: true, composed: true }));
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("blur", this._onWindowBlur);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("blur", this._onWindowBlur);
    void this._cancelRecording();
  }

  protected updated(): void {
    if ((this.disabled || this.isSending) && (this._isRecording || this._isTranscribing || this._dictationStatusKind !== "idle")) {
      void this._cancelRecording();
    }
  }

  private _renderLevelMeter() {
    return html`
      <span class="meter" aria-hidden="true">
        ${Array.from({ length: 20 }, (_, index) => {
          const offset = Math.abs(index - 9.5);
          const level = Math.max(0.2, this._recordingLevel * (1 - offset / 12));
          const height = this._isTranscribing
            ? 6 + (index % 4) * 2
            : 4 + Math.round(level * 18);
          const opacity = this._isTranscribing ? 0.65 : 0.25 + Math.min(0.75, level);
          return html`<span class="meter-bar" style=${`height:${height}px;opacity:${opacity};`}></span>`;
        })}
      </span>
    `;
  }

  private _onCompositionStart() {
    this._isComposing = true;
  }

  private _onCompositionEnd() {
    this._isComposing = false;
    this._compositionEndAt = Date.now();
    this._saveDraft();
  }

  private _onKeyDown(e: KeyboardEvent) {
    if (e.key === "ArrowUp") {
      const textarea = this._textarea;
      if (textarea && textarea.value === "" && this._lastSentText) {
        e.preventDefault();
        textarea.value = this._lastSentText;
        this._saveDraft();
        textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
        return;
      }
    }

    if (e.key === "Enter") {
      const isComposing = this._isComposing || Date.now() - this._compositionEndAt < 20;
      if (isComposing) return;

      if (this.enterToSend) {
        if (!e.shiftKey) {
          e.preventDefault();
          this._onSend();
        }
      } else if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        this._onSend();
      }
    }
  }

  private _onAbort() {
    void this._cancelRecording();
    this.dispatchEvent(new CustomEvent("abort-request", { bubbles: true, composed: true }));
  }

  private _onSend() {
    if (this.disabled || this._readingImages) return;
    // Only new turns wait for the model save to settle; an in-flight turn's additional
    // instruction (isSending === true) must keep working while the picker saves.
    if (!this.isSending && this.modelSaving) return;
    void this._cancelRecording();
    const text = this._textarea.value.trim();
    if (!text && !this._images.length) return;
    const images = this._images;
    this._images = [];
    this._imageDrafts.delete(this._draftSessionId);
    this._lastSentText = text;
    this._textarea.value = "";
    this._saveDraft();
    this.dispatchEvent(new CustomEvent("send-message", {
      detail: { text, images },
      bubbles: true,
      composed: true
    }));
  }

  private _onWindowBlur = () => {
    void this._cancelRecording();
  };

  private _onDictationPointerDown = (event: PointerEvent) => {
    if (this.disabled || this.isSending || this._isTranscribing || this._isRecording) {
      return;
    }
    event.preventDefault();
    this.focusInput();
    this._dictationButton?.setPointerCapture(event.pointerId);
    void this._startRecording();
  };

  private _onDictationPointerUp = (event: PointerEvent) => {
    event.preventDefault();
    if (this._dictationButton?.hasPointerCapture(event.pointerId)) {
      this._dictationButton.releasePointerCapture(event.pointerId);
    }
    void this._stopRecordingAndTranscribe();
  };

  private _onDictationPointerCancel = (event: PointerEvent) => {
    event.preventDefault();
    if (this._dictationButton?.hasPointerCapture(event.pointerId)) {
      this._dictationButton.releasePointerCapture(event.pointerId);
    }
    void this._cancelRecording();
  };

  private async _startRecording(): Promise<void> {
    this._dictationStatus = "";
    this._dictationStatusKind = "idle";
    this._recordingLevel = 0;

    if (this._platform === "win32") {
      const result = await window.lilto.startNativeDictation();
      if (!result.ok) {
        this._dictationStatus = result.error.message;
        this._dictationStatusKind = "error";
        return;
      }

      this._isRecording = true;
      this._dictationStatus = "Listening...";
      this._dictationStatusKind = "active";
      return;
    }

    try {
      this._recorder = new AudioRecorder({
        onLevel: (level) => {
          this._recordingLevel = level;
        }
      });
      await this._recorder.start();
      this._isRecording = true;
      this._dictationStatus = "録音中...";
      this._dictationStatusKind = "active";
    } catch (error) {
      this._recorder = null;
      this._isRecording = false;
      this._recordingLevel = 0;
      this._dictationStatus = error instanceof Error ? error.message : "マイク入力を開始できませんでした。";
      this._dictationStatusKind = "error";
    }
  }

  private async _stopRecordingAndTranscribe(): Promise<void> {
    if (this._platform === "win32") {
      if (!this._isRecording) {
        return;
      }

      this._isRecording = false;
      this._isTranscribing = true;
      this._dictationStatus = "Transcribing...";
      this._dictationStatusKind = "active";

      try {
        const result = await window.lilto.finishNativeDictation();
        if (!result.ok) {
          this._dictationStatus = result.error.message;
          this._dictationStatusKind = "error";
          return;
        }

        this._appendTranscribedText(result.text);
        this._dictationStatus = "";
        this._dictationStatusKind = "idle";
      } catch (error) {
        this._dictationStatus = error instanceof Error ? error.message : "Transcription failed.";
        this._dictationStatusKind = "error";
      } finally {
        this._isTranscribing = false;
        this._recordingLevel = 0;
      }
      return;
    }

    if (!this._recorder || !this._isRecording) {
      return;
    }

    this._isRecording = false;
    this._isTranscribing = true;
    this._dictationStatus = "文字起こし中...";
    this._dictationStatusKind = "active";

    const recorder = this._recorder;
    this._recorder = null;

    try {
      const wavData = await recorder.stop();
      const result = await window.lilto.transcribeAudio(wavData);
      if (!result.ok) {
        this._dictationStatus = result.error.message;
        this._dictationStatusKind = "error";
        return;
      }

      this._appendTranscribedText(result.text);
      this._dictationStatus = "";
      this._dictationStatusKind = "idle";
    } catch (error) {
      this._dictationStatus = error instanceof Error ? error.message : "文字起こしに失敗しました。";
      this._dictationStatusKind = "error";
    } finally {
      this._isTranscribing = false;
      this._recordingLevel = 0;
    }
  }

  private async _cancelRecording(): Promise<void> {
    if (this._platform === "win32") {
      this._isRecording = false;
      this._isTranscribing = false;
      this._recordingLevel = 0;
      await window.lilto.cancelNativeDictation();
      if (this._dictationStatusKind === "active") {
        this._dictationStatus = "";
        this._dictationStatusKind = "idle";
      }
      return;
    }

    if (!this._recorder) {
      this._isRecording = false;
      this._isTranscribing = false;
      this._recordingLevel = 0;
      if (this._dictationStatusKind === "active") {
        this._dictationStatus = "";
        this._dictationStatusKind = "idle";
      }
      return;
    }

    const recorder = this._recorder;
    this._recorder = null;
    this._isRecording = false;
    this._isTranscribing = false;
    this._recordingLevel = 0;
    await recorder.discard();
    if (this._dictationStatusKind === "active") {
      this._dictationStatus = "";
      this._dictationStatusKind = "idle";
    }
  }

  private _appendTranscribedText(text: string): void {
    const nextText = text.trim();
    if (!nextText) {
      return;
    }

    const current = this._textarea.value.trimEnd();
    this._textarea.value = current ? `${current} ${nextText}` : nextText;
    this._textarea.selectionStart = this._textarea.selectionEnd = this._textarea.value.length;
    this._saveDraft();
    this.focusInput();
  }
}
