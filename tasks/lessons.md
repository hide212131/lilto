# Lessons

## 2026-12-11 An un-guarded `onState` auto-render test listener can spin forever (OOM) once an edited test reaches a permanently-blocked state

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Issue #61（画面ロック中の組み込みブラウザ）で `test/browser-evaluate-controller.test.js` の「gates」テストを、ロックが新たにツールを拒否しなくなった挙動に合わせて書き換えた。 | `setup()` のレンダラ模擬は `controller.onState((state) => { if (state.panelRequested && !state.operationReady && ...) setImmediate(() => presentPanel(controller)); })` で、`test/helpers/browser-fakes.js` 側の `autoRenderer()`（1回答済みなら再送しない "asked" ガード付き）と違い重複防止が無い。元のテストはロック直後に `f.host.rendererAnswers = false` を立ててこのリスナーを無効化してから `onWindowHidden()`（永続的に `operationReady=false` のまま）へ進んでいたが、書き換え時にこの1行を見落として削除してしまい、`presentPanel()` → `publish()` → 同リスナー再発火 → `setImmediate(presentPanel)` の無限ループになった。`node --test` 1ファイルだけなら数秒で全 subtest が "ok" と出た直後に進行し、ファイル終了時の GC で初めてヒープ内の生きたオブジェクトが数GBに達して `Ineffective mark-compacts ... JavaScript heap out of memory` で SIGABRT、全テスト合計が180秒超に伸びて `npm run test:unit` 全体を壊す形で現れた（個々の subtest は全部 "ok" に見えるのに、ファイル単位の最終結果だけ "not ok" になる）。 | 既存の「レンダラが毎回答える」ヘルパーが重複防止ガード（一度答えたら次の明確な要求まで黙る等）を持っているかを確認し、持っていなければ「永続的に `operationReady` が戻らない状態」（hide・設定OFF・サスペンド等）へ進むテストの直前で、そのファイル独自の無効化フラグ（ここでは `rendererAnswers = false`）を立てる既存の作法を保つ。テストを書き換える際、変更対象のアサーションだけでなく、周辺の「一見無関係なセットアップ行」(今回の `rendererAnswers = false`) が無限ループ防止などの実質的な役割を持っていないか、削除前に意味を確認する。1ファイル内の全 subtest が "ok" でもファイル全体が "not ok"／巨大な `duration_ms`／`SIGABRT` で終わる場合は即メモリリーク（無限ループ）を疑い、該当ファイルを単独で `node --test <file>` 実行してから、変更前のベースライン（テストファイルとソースを両方 git stash で戻す）と比較して原因側（テスト変更かソース変更か）を先に特定する。 |

## 2026-12-09 A "finally"-only state cleanup can leave a guard flag stuck true after the UI already shows the result — inject artificial latency to confirm a suspected race before touching the fix

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Fixed Issue #58 choice buttons: a click right after the final reply appeared was silently dropped by `_onChoiceSelected`'s `isSending` guard, with no error anywhere. | `_doSend` applied the final message/`choiceButtons` to `this.messages` (making buttons clickable) and only cleared `isSending`/`_conversationRuns` in a `finally` block reached after `await this._refreshConversation(...)` (a real IPC round trip) and `await this.updateComplete`. On a fast local machine that gap is sub-millisecond and never observed; on a slower CI runner it widens enough for a fast Playwright click to land inside it, hit the guard, and be dropped with zero observable error — exactly matching "click happened, nothing was sent, no exception." | When a UI guard flag (`isSending`, a busy map, etc.) is cleared only in a `finally` after some state has already been applied and rendered earlier in the same function, that gap is a real race, not a theoretical one — move the guard-clearing logic to run synchronously right after the state that makes the UI interactive is applied, and keep any slower background resync (history refetch, etc.) after it, non-blocking. |
| Confirmed the theory before writing the fix, rather than reasoning from the diff alone. | Added a short-lived `LILTO_E2E_SIMULATE_CI_LATENCY` env-gated delay inside the suspected IPC handler (`conversations:read`) and a one-off debug log of `app.isSending`/`app._conversationRuns.keys()` at the exact moment of the Playwright click. This reproduced the CI failure locally on the first try (`isSending:true` at click time) and, after the fix, the same injected-latency run passed end-to-end. | To confirm a suspected "renderer looks done but internal state isn't yet" race, inject a deliberate artificial delay at the real bottleneck (an IPC handler, an async call) behind a throwaway env var, and log the exact state a guard checks at the exact moment the scenario interacts with the UI — don't rely on log inspection or code reading alone to call a race "confirmed." Remove the injected delay/log from the diff before committing; keep only diagnostics worth retaining permanently (e.g., dumping richer state on a timeout). |

## 2026-12-09 A pre-existing E2E environment gap can be bypassed locally (temporarily) to still verify a late-in-script new scenario

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Issue #58（選択肢ボタン）の最終 E2E シナリオは `npm run e2e:electron` のかなり後半（scheduler 検証の後）に追加した。このマシンでは dictation ステータス待ちが既知の環境ギャップでタイムアウトするため、スクリプトはその時点で止まり、後半に追加した選択肢ボタンのシナリオまで到達できなかった。 | 「到達できないので未確認のまま報告する」で済ませず、該当ブロックを `if (!process.env.LILTO_E2E_SKIP_DICTATION) { ... }` で一時的にスキップ可能にし、`LILTO_E2E_SKIP_DICTATION=1 npm run e2e:electron` で実行して新シナリオを実際に通した。確認後、このガードは `cp` で元のファイルに戻し、恒久的な変更には残さなかった（恒久化すると「未解決の環境ギャップを隠すフラグ」が本体に残ってしまう）。 | 既知の環境ギャップが原因で新シナリオまで到達できない場合、諦めて未確認と報告する前に、ギャップ箇所だけを一時的にバイパスして新シナリオを実行できないか試す。バイパスは実行後に必ず元に戻し、コミットには含めない。スクリプト本体に恒久的なスキップフラグを残さない。 |

## 2026-12-09 When npm run e2e:electron fails, reproduce on the unmodified baseline before treating it as a regression

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Issue #57（cron 発火の scheduler follow-up で組み込みブラウザのターン限り capability を使えるようにする）の最終 GUI 回帰で `npm run e2e:electron` が dictation ステータス待ちでタイムアウトした。一見、自分の `agent-sdk.ts` の分類・App Server アダプタ変更が原因に見えた。 | 変更ファイル（agent-sdk.ts 等）を `git stash` でいったん外し、同じコマンドを未変更のベースライン（5bc676d）で実行したところ、同じ場所で同じタイムアウトが発生した。マイク/音声入力の OS 権限など、このローカル環境固有の既存ギャップで、ブラウザ機能の変更とは無関係だった。 | GUI E2E が失敗したら、まず `git stash push -u -- <変更ファイル>` でベースラインに戻し、同じスクリプトを再実行して同じ失敗が出るか確認する。同じ失敗が出れば「既存の環境ギャップ」として報告し、変更のせいにしない。再現しなければ本当の回帰として調査する。 |

## 2026-12-09 "ターン限りの指示スコープ" を導入するときは、既存の永続ストア分岐をコピーせず、1つの `turnScoped` フラグで全分岐を無効化する

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 同 Issue で、cron の scheduler follow-up 用に新規補助スレッドへブラウザ指示を送る際、永続会話と同じ `BrowserInstructionStateStore`（claim/begin/confirm/markUnknown、圧縮回数の Map）を使うと、補助スレッドのレコードが蓄積し、誰も削除しない。 | 最初はストア呼び出し一つずつに `if (store)` を足すだけで済ませたくなったが、それでは「ストア未設定なら動かない」経路（型チェック `if (browserRun && !store) throw`）まで含めて全部個別に直す必要があり、漏れが出やすい。 | `BrowserRunOptions` に `instructionScope: "turn"` のような明示フラグを持たせ、アダプタ内で `const turnScoped = browserRun?.instructionScope === "turn"` を一度だけ計算し、以降の「ストアが要るか」「additionalContext を無条件に送るか」「圧縮時に store のグローバル回数カウンタを見るか」をすべて同じフラグで分岐する。永続スレッド向けの既存ロジックは変更せず、`turnScoped` 分岐だけを追加する形にすると、既存テストを壊さずに新スコープを追加できる。 |

## 2026-11-30 Share mutable per-job state behind a per-job async lock so a rebind-style command can safely touch a running timer/cron job

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Issue #51（スケジュールを現在のスレッドへ付け替える `cron rebind`）で、daemon（Rust）の起動済みジョブが発火クロージャへ通知先をムーブでキャプチャしていたため、DB の `notification_json.session_id` を更新しても稼働中ジョブの発火先は変わらなかった。 | 最初は「DB を書き換えれば十分」に見えたが、`Job::new_one_shot_async` / `new_async_tz` のクロージャは登録時に値をキャプチャするため、登録後の更新はジョブに反映されない。かつ rebind コマンドと発火クロージャは別の非同期タスクで並行に走るため、素朴な「DB 更新→メモリ更新」の2段処理は、その間に発火が割り込むと二重発火や無効化済み one-shot の再有効化を招く。 | 稼働中ジョブの通知先など「発火クロージャと外部コマンドの両方が触る可変状態」は、ジョブごとの `Arc<tokio::sync::Mutex<...>>` で共有し、発火側は「ロック取得→consumed フラグ確認とフラグ立てとpayload読み取り→ロック解放→非同期後処理（DB無効化等）」の順に、ロックを async の await を挟まずに素早く手放す。rebind 側は「DB 書き込みが成功するまでメモリを変更しない」を守りつつ同じロックで直列化する。期限切れ・発火済みの one-shot を誤って再有効化しないことを単体テストで固定する。 |

## 2026-11-30 node --test の相対未来日付はハードコードせず、環境の「今日」から計算する

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| cron rebind の unit テストで one_shot の `runAt` を "2026-05-08" のような固定未来日付にしたところ、セッションの「今日」が 2026-11-30 だったため既に過去になっており、「期限到達済みは rebind できない」ロジックに誤検知され原因不明に見えるテスト失敗になった。 | 一見「十分未来の日付」を書いたつもりでも、セッション開始時点の実際の日付を確認していなかった。 | 相対的な「未来」「過去」を固定文字列の日付でテストに埋め込む前に、実行環境の現在日時（システムリマインダーや `date` コマンド）を確認する。可能なら `Date.now() + N` のような相対計算で未来/過去を表現し、ハードコードした絶対日付に依存しない。 |

## 2026-11-14 Lit component DOM assertions need a real-Chromium verify script, not node --test

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Issue #47（実行中は未読ドットを抑止し、実行終了時に出す）で chat-history.ts の `.unread-dot` 表示を一覧・アクティビティ両方で回帰検証した。 | `npm run test:unit` は `node --test` の素の Node 上で動き、jsdom/happy-dom も無く DOM・customElements が存在しない。既存の chat-history 関連テストは全て `fs.readFileSync` でソース文字列を正規表現検証する characterization test で、Lit コンポーネントを実際にレンダリングして shadowRoot を検証した前例がなかった。安易に文字列照合だけで済ませると private メソッドの再実装を検証するだけになり、「hasUnread は変えずに実行終了だけで表示が変わる」という本質的な契約を実際には確認できない。 | Lit コンポーネントの実 DOM 契約（`.unread-dot` の有無など）を検証したいときは、既存の `electron scripts/verify-*.js` 規約に倣い、esbuild で対象 `.ts` を直接バンドルして実 Electron（Chromium）上でレンダリングし shadowRoot を問い合わせる専用スクリプトを作る。`node --test` の文字列照合テストで代用しない。文字列照合の既存 characterization test は、実装側の条件式が変わったら同じコミットで更新する（放置すると偽失敗する）。 |

## 2026-11-13 Verify background rendering with the display state recorded, and keep injected instructions under Codex's truncation limit

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 最小化中も内蔵ブラウザを操作可能にする（#42）。macOS の実 Electron で入力・screenshot・timer を実測した。 | ディスプレイがスリープすると、新規作成した View が描画されず（rAF 0・capturePage 失敗）クリックも着弾しなくなる。同じスクリプトが数分前は全通過していたため、コードの回帰と取り違えかけた。また案内文を足した結果、evaluate ON の developer 項目が約 4000 文字を超え、Codex が中央を `…tokens truncated…` で切り詰めていた（指示ライフサイクル検証だけが検出）。 | 描画・入力に依存する実機検証は、ディスプレイ状態（`system_profiler SPDisplaysDataType` の Display Asleep）と画面ロックを結果に併記し、失敗時はまず環境差を疑って再現条件を固定する（`caffeinate -u` の定期実行で点灯）。additionalContext／developer 項目の文面を変えたら、必ず `verify:instruction-lifecycle`（実 App Server）を回し、長さのガード（ラッパー込み 4000 文字未満）を unit に置く。 |

## 2026-11-13 Verify interrupt timing with the server in a separate process, and never stop on every compaction

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 圧縮開始で `turn/interrupt` して状態を再送する継続性対策（#43）を実装・検証した。 | 記録サーバーを検証対象の Electron main と同じプロセスに置くと、main を止めた時間がサーバーの時刻にも乗り、interrupt が間に合うかを測れない。また圧縮のたびに停止すると、圧縮が破棄された大きなスレッドで毎ターン同じ停止が繰り返される（トークン見積もりは通常応答でしか更新されない）。 | 遅延耐性の検証は、遅延を与える側と観測するサーバーを別プロセスにする。割り込み系の対策は「同じ状態で再試行しても進む」ことを実 App Server で確かめ、2 回目は停止しない。 |

## 2026-11-05 Expose manual update checks in the app menu

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| メニューから手動で更新を確認できる入口を全対象OSで用意する。 | Windowsのヘルプとトレイには入口があったが、macOSのアプリメニューにはなかった。 | 自動更新確認を追加するときは、各OSの通常のメニューから手動確認できるかも確認する。既存の更新ダイアログへ接続し、標準の編集・ウインドウ操作を維持する。 |

## 2026-11-05 Poll for app updates without repeated interruptions

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 起動後も6時間ごとに最新版を確認し、同意後に更新する。 | 起動時だけの確認では常駐中のリリースを検出できない。短い周期や同じ版の再通知は通信負荷と操作の妨げになる。 | 常駐アプリの更新確認は低頻度・単一タイマーにし、失敗時は間隔を延ばす。同じ版の自動通知は一度にし、ダウンロードと再起動は明示的な操作後に行う。 |


## 2026-11-04 Load all sidebar history pages

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| サイドパネルの会話一覧で Codex App Server の全ページを取得する。 | `thread/list` の最初の `data` だけを使い、`nextCursor` を無視して古い会話が欠落していた。 | 一覧 API は公式プロトコルの継続カーソルがなくなるまで同じフィルターで取得する。空ページや表示対象外のみのページでも継続し、途中失敗を部分成功として返さない。複数ページ・終了条件・接続解放を検証する。 |

## 2026-11-04 Bounded conversation history includes acquisition and retained state

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 長い会話を最新ページから表示し、スクロールで前後へ段階取得する。 | 全履歴を取得してから表示だけを切り取っても取得・保持メモリは減らない。ページ追加時の無条件末尾スクロールや、hydrationで解放済みキャッシュを再統合する処理も遡り閲覧を壊す。 | 使用中のバイナリの実APIを確認し、metadata-only readとページAPIを使う。保持ページ数を制限し、逆向きカーソルで解放範囲を再取得する。1,000ターンの実画面で初期件数、DOM件数、表示位置、往復と会話切替競合を検証する。 |

## 2026-11-04 Integrate concurrent sidebar changes before merging

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| サイドパネルの検索追加中に main 側も変更されるとの指摘を受け、最新 main の定期タスク分類・アクティビティ表示と統合する。 | 古い作業元では表示構成が異なり、そのままでは新しい分類や表示切替と検索が衝突する。 | マージ前に origin/main を取得し、関連コンポーネントの差分を確認する。検索を共通の対象一覧へ適用して既存の分類・表示切替を保ち、組合せを実画面と最終 E2E で検証する。作業元だけにある無関係な変更は PR に含めない。 |

## 2026-10-28 Timestamp fix must be verified against actual persisted API history

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| v0.1.9 公開後もタイムスタンプが直っていないとの指摘を受け、実データと読込経路を再調査する。 | 手作りの thread/read 応答と rollout を組み合わせたテストだけで、利用環境でも個別時刻が復元できると判断した。ファイル読込失敗や対応付け失敗は黙ってスレッド作成時刻に戻っていた。 | 履歴修正は実際の固定バージョンの App Server が返す応答と保存形式を突き合わせ、再起動・再読込を含めて確認する。テスト用データで成功しても実環境での再現条件が未確認なら解決済みと断定しない。 |
| 同梱 Codex 0.163.0 の実際の thread/read 応答に startedAt/completedAt があることを確認し、API 時刻へのフォールバックを追加する。 | 参照用 Codex ソースの Turn 定義には時刻がなく、それを同梱バイナリの仕様と見なした結果、実 API が返す時刻を無視した。 | ローカル参照リポジトリと同梱バイナリのバージョンを同一視しない。API 契約は実バイナリで確認し、匿名化した実応答をテストに残す。 |

## 2026-10-28 Recover persisted message timestamps when API history omits them

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| スレッド内の全発言が同じ時刻になる指摘を受け、App Server の thread.path にある発言イベントから個別時刻を復元する。 | thread/read の turn/item には個別時刻がなく、スレッド作成時刻へのフォールバックが全発言を同時刻にしていた。順序の修正だけでは時刻の正しさを保証できない。 | 履歴の順序と時刻を別々に検証する。API に個別時刻がなければ元の保存イベントを turn ID・role・本文・出現順で対応させ、response_item の重複を数えない。同文の繰り返し・日付跨ぎ・再読込・履歴ファイル欠落を検証する。 |

## 2026-10-27 Parallel conversation ownership

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 会話ごとの並行実行を追加し、追加指示・中断・下書き復元を分離する。 | 選択中の会話を実行の所有者にすると、切替後の進捗や finally が別会話の状態を更新する。プロセス全体の proxy 環境変数変更も並行処理に干渉する。 | 実行状態は会話 ID、イベントは request ID、非同期処理は開始時の実行オブジェクトで所有させる。切替では状態を破棄せず、中断に会話 ID を必須とする。背景失敗時は元会話の下書きを復元する。実画面で2会話の同時実行・切替・片方だけの中断・追加指示・背景失敗を確認してから最終 E2E を行う。 |

## 2026-10-26 Keep same-turn steering separate from parallel conversations

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 同じ会話への追加指示を実装し、別会話の並行実行は別作業にすることを確認。 | 実行中に送信できるという説明だけでは、別会話の送信制限もなくなるように読める。 | 追加指示は同じ conversation/turn に限定すると明示し、別会話への誤送信を拒否する。別会話の並行実行と中断対象の管理は、別途依頼されるまで実装範囲に含めない。 |

## 2026-10-26 Persist composer drafts by conversation

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 入力途中のメッセージを再起動後もセッションごとに保持する。 | textarea の値だけでは終了時に消え、同じ入力欄の再利用で会話間の下書きが混ざる。 | 入力イベント・音声入力・履歴呼び出し・送信失敗からの復元をすべて即時保存する。会話 ID ごとに保存し、新規会話用の下書きも分離する。切替・送信・削除・プロセス再起動を検証し、再起動で失われるという古い表示も更新する。 |

## 2026-10-26 Group command disclosures by agent commentary

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 実行中のコマンド詳細を、直前の Agent の文章末尾にある1つのアイコンからまとめて開く表示へ変更。 | コマンドごとに独立したアイコンを改行して描くと、連続実行時にアイコンだけが縦に並ぶ。 | 文章から次の文章までの連続したコマンドを表示単位にし、文章末尾の1つのアイコンで開閉する。実行中の追加・文章の切替・文章なし・詳細表示設定を実画面で確認する。 |

## 2026-10-26 Keep a return path for unhandled link navigation

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| URL クリックでアプリ画面が置き換わると戻る手段がなかったため、リンク表示に戻るボタンを追加。 | Markdown 個別のクリック捕捉だけでは他のリンクや新規ウィンドウ指定を網羅できない。 | Main のナビゲーション境界でも捕捉し、会話を保持した独立した WebContents にリンク先を表示する。戻る・チャット復帰・下書き保持・読み込み失敗からの復帰を実画面と最終 E2E で確認する。 |

## 2026-10-23 Keep internal prompt augmentation out of displayed history

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Scheduler guidance was appended to a user's prompt before sending it to Codex, then App Server history exposed that internal English text as another user message after refresh. Timestamp-only deduplication also let old optimistic copies reappear and could discard local CLI progress attached to the completed answer. | Model-only instructions passed as appended user text become part of persisted conversation history. Reconciliation based on a small time window fails when persisted item timestamps differ from local creation time. | When augmenting prompts internally, strip only the exact app-added suffix when presenting backend history. Reconcile matching role/text across timestamps while keeping backend turn order, and carry local progress metadata onto the hydrated final response. |

## 2026-10-22 Preserve backend conversation order during hydration

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 履歴再読込で質問・回答が入れ替わるため、保存済みの turn/item 順を維持する統合へ修正する。 | 個別時刻がないメッセージは会話作成時刻へフォールバックし、同時刻の ID 文字列ソートで `item-10` が `item-2` より前へ移動した。 | 会話の順序は backend の turn/item 配列を正とし、時刻や ID で再ソートしない。local-only 通知は既知メッセージを基準に挿入する。同時刻・桁数の異なる ID・再読込を振る舞いテストで検証する。 |

## 2026-10-22 Verify published native package layout before packaging

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Codex CLI 0.163.0 moved platform binaries from `vendor/<target>/codex/` to `vendor/<target>/bin/`, and its helper directory from `path/` to `codex-path/`. Packaged app resolution and artifact verification still expected the old layout, causing the Windows release check to fail and leaving the macOS release path broken too. | I trusted the previous package layout and treated one platform's CI failure as a Windows-only issue before inspecting the published package itself. | When a native dependency's packaged path fails, inspect the exact locked platform tarball for every release platform, then update all runtime resolvers, artifact checks, and path contract tests together. Never infer that only the reported platform is affected. |

## 2026-10-22 Quarantined Electron binaries require a clean supported build

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Electron の開発バイナリがマルウェア扱いで隔離され、ローカル実行確認ができなくなった。E44更新後のCIで `app.dock` の型変更、未宣言だった Codex SDK 依存、テスト前に未作成のネイティブ補助プログラムが見つかった。 | Electron 自体がマルウェアだと断定する材料はなく、隔離後に同じ実行ファイルを復元・再実行するのも適切ではない。Electron 44 は npm 導入時にバイナリを自動取得せず、API 型も変わっている。CIの古い `node_modules` や既存バイナリを使うと、ロックファイルと実際にリリースする環境の違いを見逃す。 | セキュリティソフトが実行ファイルを隔離したら、警告の製品名・検出名を記録し、隔離を回避しない。CIではロックファイルから依存を作り、実際に使うSDKを依存に宣言し、ネイティブ補助プログラムを作ってから型チェック・テスト・GUI検証する。Electron本体の取得と起動はクリーンなCIで行う。 |

## 2026-06-11 main bootstrap should return explicit dependencies

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| `src/main/index.ts` の bootstrap を `main-runtime.ts` へ抜いたとき、最初は `registerAgentIpcHandlers` に必要な `agentRuntime` を `HeartbeatAssistantService` インスタンスの内部プロパティ経由で取り出そうとして、分離境界を自分で崩しかけた。 | facade や service を返すだけで済ませると、後段の配線で足りない依存が出た瞬間に private-ish な内部状態を覗く逃げ道を作りやすい。これは分割直後は動いても、次の責務分離で壊れやすい。 | bootstrap / composition root を分割するときは、後続の配線で使う依存を戻り値として明示に返す。別 service の内部 state や実装詳細を経由して依存を取り出さない。 |

## 2026-06-10 characterization tests should target the public slice, not one source file

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| `ipc.ts` を `src/main/ipc/` 配下へ分割したとき、既存契約テストの一部が公開契約ではなく `src/main/ipc.ts` 単一ファイルの文字列に直接依存していたため、実装を安全に分割してもテストが設計意図と別理由で壊れる境界があった。 | characterization test が「何を公開するか」ではなく「どのファイルにその文字列があるか」を固定すると、責務分離のような挙動保存リファクタで不要な赤が出る。 | 文字列ベースの characterization test を使うときは、単一ファイルではなく公開 surface 全体を読む helper を先に作る。ファイル配置に依存させず、チャネル名や契約文字列だけを固定する。 |

## 2026-06-10 OpenSpec refactoring capability boundary

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| リファクタリング計画のフェーズ 2 を OpenSpec change に落とす際、最初は既存 spec の modified delta に寄せるか迷ったが、実際には公開挙動を変えずに内部構造の完了条件を定義する新しい capability として切る方が依存グラフと tasks を素直に組めた。 | 挙動保存のフェーズで既存の user-facing capability 変更として扱うと、差分 spec が実際には変えていない要求まで巻き込みやすく、proposal の capability と specs/tasks の対応も曖昧になる。 | OpenSpec で大規模リファクタリングのフェーズを起票するときは、既存挙動を変えない限り modified capability を無理に使わず、フェーズ固有の完了条件を表す新しい refactoring capability を proposal で先に定義する。 |

## 2026-06-10 Codex model default and allowlist drift

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| ChatGPT OAuth の修正で、`gpt-*` の具体モデル名を source に埋めて既定値や allowlist を作った結果、存在しないモデル名や表記違いで簡単に壊れる設計を入れてしまった。 | モデル名は API / app-server の `model/list` が唯一の正であり、source に固定値を持つと UI で選べるモデル・保存済みモデル・runtime 実送信の3経路がすぐ乖離する。今回の本質は「既定値をどれにするか」ではなく「source がモデル名を知っていること自体が誤り」だった。 | モデル ID は source に一切埋め込まない。既定は空文字にし、Settings で API から一覧取得後に選択させ、runtime は保存済み文字列をそのまま使う。未選択時は `PROVIDER_CONFIG_REQUIRED` で止め、既知モデルへの矯正や allowlist も持たない。 |

## 2026-06-10 OpenSpec spec-driven apply boundary

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| OpenSpec の spec-driven change を `/opsx:propose` 相当で作るとき、最初の prompt 文面では `proposal.md` / `design.md` / `tasks.md` だけが目立つが、実際の apply readiness は `openspec status --change <name> --json` の `applyRequires` と artifact graph に従う必要があった。 | `tasks` だけを最終成果物だと思い込むと、schema によっては `specs` が `tasks` の依存になっているケースを取りこぼす。spec-driven schema では proposal 後に `design` と `specs` の両方を満たして初めて `tasks` が `ready` になる。 | OpenSpec の artifact 生成では、prompt の一般説明よりも毎回 `openspec status --change <name> --json` の依存グラフを正とする。spec-driven schema では `proposal` の後に `design` と `specs` が `ready` になる前提で進め、`applyRequires` が満たされるまで status を都度確認する。 |

## 2026-06-10 windows path tests need host-fs separation

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| `user-data-path` の Windows migration テストを macOS 上で回したとき、Windows 向けに返す `path.win32` の文字列と、実際に `fs` が読むホスト OS のパスを同一視していたため、`configureAppUserDataPath` のコピー確認が偽失敗した。 | Windows 文字列パスは `app.setPath("userData", ...)` の契約としては正しい一方、非 Windows ホスト上の `fs.existsSync` や `fs.cpSync` にはそのまま渡せない。返却契約とホスト側のファイル操作を分けないと、cross-platform テストだけが赤くなる。 | Windows path 契約を非 Windows ホストで検証するときは、「Windows として返す文字列」と「ホスト OS で実際に触る fs path」を分ける。実装でも migration 用の fs 操作は host-native path へ正規化し、テスト側の存在確認も `path.join(...)` などホスト準拠で行う。 |

## 2026-06-10 OpenSpec artifact scaffold boundary

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| OpenSpec の proposal/design/specs/tasks を作る change で、scaffold 直後に artifact ファイルが既にある前提で patch を当てようとして失敗した。 | `openspec new change` は `.openspec.yaml` を作るが、各 artifact ファイルは自動生成しない。存在前提で `Update File` を使うと無駄に手戻りになる。 | OpenSpec change 作成直後は artifact ファイルが未作成の前提で進める。最初の書き込みは `Add File` を使い、artifact を 1 つ追加するたびに `openspec status --change <name>` で依存状態を即確認する。 |

## 2026-05-27 hydration merge timestamp drift

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 通常送信の user / assistant message が 2 回見える不具合を、renderer が fresh local message と backend hydrated message を `createdAt` 完全一致でしか同一視していなかった問題として修正した。 | backend の `item-*` message と renderer が直前に積んだ `msg-*` message は role/text が同じでも timestamp が数百 ms ずれる。scheduler の local-only message 保持のために merge を入れても、同一判定が厳しすぎると通常会話まで二重化する。 | hydration merge で backend persisted message と直前 local optimistic message を突き合わせるときは、`createdAt` 完全一致を前提にしない。role/text と小さい timestamp window を使って persisted duplicate を畳み、local-only scheduler message だけを残す。 |

## 2026-05-27 scheduler notification dedupe boundary

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| conditional scheduler notification の user-facing message が 2 回出る不具合を、renderer が同一 `event.id + sessionId + firedAt` の scheduler fire を重複処理していた前提で dedupe して修正した。 | fresh-context thread leak を止めても、renderer 側に event-level dedupe が無いと、同じ fire が IPC や再通知経路で二重に届いた時に plain notification / conditional decision がそのまま二重描画される。 | scheduler notification を会話へ反映する入口では、文面や sessionId だけでなく fire 単位の stable key で重複防止を持つ。follow-up 実行前に dedupe し、同じ fire で assistant message と follow-up が二重に走らないようにする。 |

## 2026-05-27 auxiliary fresh-context thread leakage

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| scheduler follow-up と heartbeat の `freshContext` 実行で補助 thread を毎回新規作成していた結果、backend 履歴一覧へ auxiliary session が次々と出る問題を、補助 thread の service 名分離と実行後 archive で修正した。 | `freshContext` は「既存会話へ再バインドしない」だけで、「backend 履歴へ残さない」までは保証しない。background follow-up が app-server thread を通常 service 名のまま残すと、履歴 UI はそれを新しい会話として列挙してしまう。 | fresh-context を scheduler/heartbeat の補助実行に使うときは、会話 resume 抑止だけで終わらせず、その thread を履歴からも隠す。補助 thread には専用 service 名を付け、完了後 archive し、履歴一覧側でも auxiliary 判定を持って防御する。 |

## 2026-05-27 scheduler local message hydration loss

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| cron 通知メッセージが別セッション表示中には local state へ積まれるのに、対象会話を開いた瞬間に消える不具合を、renderer の会話再hydrate時に backend `readConversation` の messages で丸ごと上書きしていた問題として修正した。 | scheduler/notification 由来の assistant message は renderer local state にしか存在しないのに、`_openConversation()` や `_refreshConversation()` が backend 会話を正として全 messages を差し替えると、非表示中に積まれた local-only message が開封時に消える。未読だけ残るので「通知は来たが会話に無い」ように見える。 | backend 会話を renderer へ再hydrateする処理では、backend record をそのまま正本として全 message を置換しない。scheduler や pending follow-up のような local-only message を識別してマージし、会話 open/refresh の両経路で同じ保持ルールを適用する。 |

## 2026-05-26 bubble-adjacent timestamp width basis

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 吹き出し横の timestamp 表示を追加した後、送信側 timestamp が本文長に応じて遠く離れ、受信側も吹き出しが不必要に広がった問題を `message-list` の幅計算として修正した。 | bubble を shrink-wrap したい wrapper の中で `max-width: 75%` のような親比率を使うと、比率の基準が wrapper 自身になり、bubble より wrapper が大きく膨らむ。そこへ横並びや absolute timestamp を載せると、timestamp は常に離れ、assistant 側は full-width っぽく見える。 | 吹き出し横に補助要素を置く UI では、bubble の最大幅を親 percentage ではなく viewport か明示的な外側基準で決める。shrink-wrap wrapper と percent max-width を組み合わせるときは、DOM の実測幅まで確認して「wrapper 幅 = bubble 幅」になっていることを先に確かめる。 |

## 2026-05-26 message timestamp metadata boundary

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| メッセージ吹き出しの横に日時を表示する変更で、最初は renderer の見た目調整だけで済むように見えたが、実際には `Message` 型に個別 `createdAt` が無く、session 全体の `createdAt` / `updatedAt` だけでは送受信ごとの時刻を正しく出せなかった。 | 会話 UI の補助メタデータを session 単位 timestamp で代用すると、過去履歴の各 message が同じ時刻になったり、pending/error/cron 由来 message の表示時刻が不安定になる。見た目の要求でも、データ粒度が 1 段浅いと後方互換込みで崩れる。 | message 単位の日時や状態を UI に出す変更では、先に `Message` 自体へ必要な metadata を追加し、renderer 新規生成・main 側履歴読込・legacy fallback を同時に揃える。session timestamp は一覧ソート用であって、bubble 横の補助情報の代用にはしない。 |

## 2026-05-26 chat markdown newline preservation

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| テキスト入力欄で入れた改行がメッセージ表示時に潰れる不具合を、renderer の markdown 描画で `marked.parse()` が既定では単一改行を `<br>` にしない設定だった問題として修正した。 | メッセージ本文コンテナ側に `white-space: pre-wrap` があっても、先に markdown parser が単一改行を通常の空白へ畳むと表示では復元できない。入力保持と CSS だけ見ていると、描画変換層の既定挙動を見落とす。 | textarea の複数行入力を markdown 表示へ通すときは、CSS ではなく parser 設定まで確認する。プレーンテキストの改行を見せたい UI では `marked` などの line-break option を有効化し、単一改行が保持される前提を固定する。 |

## 2026-05-26 Codex App Server sandbox schema split

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| チャット送信時の `AGENT_EXECUTION_FAILED` を、Codex App Server へ渡す sandbox enum の表記ずれとして修正した。live probe の結果、`thread/start.sandbox` は `danger-full-access` / `workspace-write` の kebab-case を受け付ける一方、`turn/start.sandboxPolicy.type` は `dangerFullAccess` / `workspaceWrite` の camelCase を要求していた。 | 過去設計や片側の失敗ログだけで App Server の schema を一様だと決め打ちすると、片方の RPC を直した瞬間にもう片方を壊す。unit test を単純モックだけで書くと、この種の mixed schema を見落とす。 | Codex App Server の request schema は RPC ごとに実 probe で確認する。特に `thread/start` と `turn/start` は別 schema の可能性を前提にし、live で受理された enum 表記を回帰テストへ固定する。 |

## 2026-05-23 history click reorder regression

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 会話履歴一覧クリックで行の位置が動く不具合を、renderer の `_saveCurrentSession()` が会話切替だけで `updatedAt` と title を更新していた問題として修正した。 | 会話を開くだけの操作でも、表示中 session を保存する共通処理が `Date.now()` と first-user 由来 title 再計算を無条件で走らせると、更新順ソートの一覧が跳ねる。履歴 UI の click 回帰はスクロールではなく保存副作用が原因になりうる。 | 更新順ソートの履歴一覧では、会話切替時の snapshot 保存で `updatedAt` や title を無条件更新しない。backend が正として持つ title は renderer で再生成せず、本文か title が実際に変わった場合だけ timestamp を進める。 |

## 2026-05-22 Codex App Server history migration

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Codex SDK 直結の会話実行を Codex App Server へ切り替え、renderer の `localStorage` 会話履歴を main IPC 経由の `thread/list` / `thread/read` / `thread/start` / `thread/name/set` / `thread/archive` に置き換えた。 | 会話実行だけ App Server 化しても、renderer が `lilto-sessions` を正として持ち続けると、再起動後の履歴・rename/delete・通知復帰が二重管理になる。 | Codex App Server へ移行するときは、送信経路だけで止めず、履歴一覧・会話読込・rename/delete も同じ thread API に揃える。renderer localStorage は補助 state に留め、永続化の正は main 側 App Server に一本化する。 |
| `thread/list` の既定 `sourceKinds` が `cli` / `vscode` で、App Server 由来の会話が自動では出ない仕様を設計段階で補正した。 | `thread/list` をそのまま叩くだけでは、自前クライアントの会話が空に見える可能性がある。 | App Server 履歴 UI を実装するときは、`thread/list` の filter 既定値を必ず確認し、自前クライアント用には `sourceKinds: ["appServer"]` を明示する。 |

## 2026-05-20 OpenSpec delta spec sync completeness

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| `sort-session-history-and-unread-indicator` の delta spec sync では、一覧ソートと未読表示の見出しだけでなく、legacy metadata fallback と active session を未読化しない境界条件まで現行 spec へ同期する必要があった。 | OpenSpec の archive/sync で大きい要件名だけ移すと、既存データ互換や active session の除外条件のような回帰防止シナリオが抜け、後続 change が仕様上の境界を読み落とす。 | OpenSpec の delta spec sync では、要件タイトルだけでなく fallback・除外条件・状態遷移解除条件まで change spec から現行 spec へ一緒に移す。特に unread や sort のような UI state 変更は legacy data と active state の scenario を落とさない。 |

## 2026-05-19 session history unread recency sync

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 会話履歴を更新順ソートしつつ未読マークを足す変更で、最初は `load/save` の metadata 追加だけを入れ、通知クリック契約テストが `session.id` 固定のまま落ちたため `_openConversation()` の既読化フローに合わせてテストも更新した。 | セッション一覧の並び替えや未読制御は UI 見た目だけではなく `openConversation` の state 遷移まで変わる。内部変数や開封フローが変わるのに古い契約テストの代入先だけを前提にすると、実装は正しくてもテストが偽失敗する。 | セッション履歴の state 遷移を変えるときは、表示コンポーネントだけでなく「通知クリックや一覧クリックで active/unread がどう遷移するか」を契約テストごと更新する。特に既読化を追加したら、`_openConversation()` の最終代入先ではなく read-marking helper を含む遷移全体を検証する。 |

## 2026-05-13 heartbeat patrol fresh context parity

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| heartbeat assistant の巡回実行でも `freshContext` を渡し、heartbeat session へ結果だけ書き戻しつつ LLM 実行は毎回新規 thread にした。 | scheduler follow-up だけ fresh context にしても、同じ「定期実行の裏側でモデルを呼ぶ」heartbeat 巡回が固定 conversationId のまま thread を再利用していると、古い巡回文脈が積み上がる経路が残る。 | 定期実行ジョブで会話 UI 上の grouping と LLM 実行文脈を分けたい場合は、scheduler だけでなく heartbeat など同種のバックグラウンド実行も同じ fresh-context 方針で揃える。 |

## 2026-05-13 scheduler follow-up fresh context isolation

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| cron/scheduler の follow-up 実行だけ `freshContext` を通し、既存 conversation thread の resume・cache 再利用・thread 再バインドを避けるようにした。 | `backendSessionId` を渡さないだけでは不十分で、`conversationId` ベースの thread map と session cache が残っていると、同一会話の follow-up が結局既存文脈や直前の detached thread を再利用してしまう。さらに新規 thread を会話へ再バインドすると、通常会話の resume 先まで scheduler 用 thread にすり替わる。 | 既存会話に結果だけを書き戻しつつ LLM 実行を新規文脈にしたいときは、「resume 識別子を渡さない」だけで済ませず、runtime で cache 無効化・thread map 無視・再バインド抑止を同じフラグで通す。 |

## 2026-05-09 scheduler result assistant rendering parity

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| scheduler 実行結果の会話内表示を `system` ではなく通常の `assistant` メッセージ経路へ揃え、マスコット付きの返答 UI で出るようにした。 | 「通知由来の文面だから system でよい」とすると、同じ assistant からの案内でも scheduler 経路だけ見た目と操作感が分裂する。特に conditional follow-up の最終文面は普段の返答と同格なのに、role の違いだけで UI が崩れる。 | 会話に見せる assistant 文面を追加する時は、発火元が scheduler や notification でも「誰の発話として見せたいか」で role を決める。通常返答と同じ体験にしたい文面は `assistant` へ載せ、`system` は内部状態や補助情報だけに限定する。 |

## 2026-05-09 scheduler notification click parity

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| scheduler 通知も通常の assistant 返答通知と同じく、OS 通知 click で対象会話へ戻るよう main/preload/renderer を揃えた。 | 同じ「会話に紐づく通知」でも、通常返答は `conversationId` を持っていた一方、scheduler 側は表示だけで click 復帰用の識別子がなく、UX が経路ごとに分裂していた。 | 会話単位の通知経路が複数ある場合は、表示文面ではなく「復帰用 identifier を click handler へ渡して同じ reopen flow に乗るか」で実装を揃える。UI 側の reopen helper は local session id だけでなく backend session id も受けられるようにする。 |

## 2026-05-09 desktop notification conversation routing

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| ウインドウ非表示中の assistant 応答通知に `conversationId` を持たせ、通知クリックで対象会話を再表示する経路を main→preload→renderer へ追加した。 | 通知本文だけを出して click の復帰先識別子を一緒に運ばないと、「返答が来た」は分かってもどの会話を開くべきか renderer 側で復元できない。 | 会話単位の OS 通知を足すときは、表示文面とは別に復帰用の stable identifier を通知発火時点で確定し、click handler でウインドウ再表示と対象会話選択を同じ変更で配線する。 |

## 2026-05-08 chat history menu button sizing

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| 会話履歴の行高が三点リーダーボタンの 28px サイズに引っ張られていたため、ボタンを文字行高より小さい固定サイズへ縮め、行の縦位置も中央寄せに戻した。 | 一覧の密度調整で補助アクションの hit area や glyph size を本文と同列に大きく保つと、行高の支配要因が本文ではなくアイコンになってしまう。 | 1 行リストの高さを詰めるときは、まずタイトル文字の line-height を基準にし、補助ボタンはそれより小さい固定サイズにする。行高を決めるのがアイコンになっていないかを先に確認する。 |

## 2026-05-08 OpenSpec archive sync fallback

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| `add-conditional-scheduler-notifications` の archive 前 spec sync で subagent に委譲したが、編集ツールが無い前提のまま止まった。 | archive 直前の spec sync は変更範囲が限定されているので、委譲先がその場で編集できないと余計な往復になる。 | OpenSpec archive 前の delta sync は、対象 spec と置換内容が局所的なら自分で即 patch して進める。subagent は比較や要約には使っても、編集 capability が不確実な場面では主経路に置かない。 |

## 2026-05-07 OpenSpec instructions JSON fallback

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| `add-conditional-scheduler-notifications` の OpenSpec artifact 生成中、`openspec instructions <artifact> --json` が空出力になるケースがあり、JSON 前提で止まると artifact 作成を進められなかった。 | CLI の `--json` が常に有効な payload を返すと決め打ちすると、環境差やコマンド実装差で空出力になったときに不要な手戻りが起きる。 | OpenSpec artifact 作成では `instructions --json` が空なら通常出力へ即フォールバックし、template・outputPath・dependencies を plain text から拾って先に進める。 |

## 2026-05-05 cron MCP packaged path

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Fixed packaged cron MCP startup by unpacking `dist/main/cron-mcp-server.js` and resolving `app.asar.unpacked` first. | Spawning `process.execPath` with a JS entrypoint inside `app.asar` can work differently across machines and Electron packaging layouts; assuming an asar path is always executable made the packaged cron tool fragile. | When Electron spawns Node-mode helper scripts from the packaged app, explicitly unpack the script and make path resolution prefer `app.asar.unpacked`, with a regression test that covers the packaged path. |

## 2026-05-05 Electron と shell の環境差分 proposal

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| OpenSpec change `normalize-electron-codex-environment` を作成し、Electron 起動時の `process.env` をそのまま `new Codex({ env })` に流すのではなく、Windows の persistent environment 補完と app-managed override を分離する方針を整理した。 | 「Electron から見える env をそのまま shell 相当」と見なすと、Explorer 起動と対話 shell 起動の `PATH` 差分や stale env を見落としやすい。一方で shell profile 実行で完全再現しようとすると、副作用と任意コード実行を設計へ持ち込む。 | Electron と shell の環境差分を扱う変更では、「現在プロセスの env」「persistent User/Machine env」「app-managed override」を別レイヤとして設計する。shell profile の完全再現を前提にせず、まず `PATH` と標準変数の安全な補完と最終 override の優先順を固定する。 |

## 2026-05-04 Agent Skills startup update detection

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Updated the Agent Skills update-check proposal so update detection runs automatically right after app startup, with the manual button kept as a retry/recheck action. | Only moving the button still leaves update discovery dependent on user action, which misses the expected startup signal. | For settings-side update checks, distinguish "discovery timing" from "manual recheck UI": run discovery automatically when the app initializes, keep the button as a non-blocking retry, and never block app startup on update checks. |

## 2026-05-04 Agent Skills update check proposal

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Proposed moving Agent Skills "check updates" into the installed skills header next to refresh, and formalized local folder update detection via source `SKILL.md` version/mtime. | Treating update check as a separate explained section makes the settings UI heavier than requested; treating URL and folder installs the same misses local source changes after copy into `CODEX_HOME/skills`. | For Agent Skills settings, keep update actions close to the installed skills list with no extra explanatory copy unless requested. For folder-installed skills, persist and compare the source `SKILL.md` path, version, and mtime instead of only inspecting the copied installed file. |

## 2026-05-04 skill storage root correction

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Moved user-managed Skill add/list/remove/update storage from workspace `.agents/skills` to explicit `%CODEX_HOME%/skills`, with bundled skills under `%CODEX_HOME%/skills/.system`. | After preserving the real OS `HOME` / `USERPROFILE`, using workspace `.agents/skills` as the app skill root still tied skill storage to whichever project/workspace the app launched with. | Skill operations must use an explicit app-owned root: `%CODEX_HOME%/skills` for user skills and `%CODEX_HOME%/skills/.system` for bundled/system skills. Treat workspace `.agents/skills` only as a legacy migration source and never as the primary install/delete root. |

## 2026-05-03 home environment boundary correction

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Proposed preserving the OS `HOME` / `USERPROFILE` environment instead of pointing it at Electron `userData`. | Moving `HOME` to app `userData` can make unrelated CLIs and user config discovery read from the wrong place; `userData` and OS home have different responsibilities. | Never use `HOME` / `USERPROFILE` as an app-data routing mechanism. Keep app-owned state behind explicit paths such as `userDataDir`, `CODEX_HOME`, `workspaceDir`, or `projectRoot`, and let child processes inherit the user's normal home unless the user explicitly asks otherwise. |
| Fixed full-test failures caused by macOS/POSIX path assumptions while running on Windows. | Tests that simulate packaged macOS paths can silently use Windows separators or the host architecture unless the platform and arch are explicit; hardcoded developer Node paths also fail on another machine. | For cross-platform path tests, use platform-aware path modules or normalize separators in assertions, pass simulated `arch` alongside `platform`, and spawn test Node processes with `process.execPath`. |

## 2026-05-03 Windows sandbox Skill 運用テスト

| 変更/文脈 | なぜ重要だったか | 次に繰り返すルール |
|---|---|---|
| Windows sandbox 上の Agent Skill 運用テストを OpenSpec 提案として追加した。 | 汎用的なコマンド制限だけを見る sandbox テストでは、Temp 作業フォルダ、ネットワークアクセス、許可済み exe 実行を組み合わせる実際の Skill ワークフローを証明できない。 | Windows sandbox で Skill を検証するときは、Temp 作業、Web 取得、許可済み exe 実行を含む実 fixture を用意し、テストで使う正確な `config.toml` を生成する。 |
| exe 実行を sandbox 内 Node の nested `child_process` として扱って live test を失敗させた後、Codex sandbox command の別ステップへ修正した。 | Windows sandbox runner は承認済みの top-level command を実行できる一方、sandbox 内の Node がさらに子プロセスを起動すると別の OS 境界に当たり `EPERM` になる。これを `config.toml` 検証の失敗と混同すると原因を誤る。 | 要件が nested process 起動そのものを対象にしていない限り、Agent Skill の exe 実行は helper script 内の `child_process` ではなく Codex sandbox command の手順としてモデル化する。`config.toml` 検証は `workspace-write`、`[windows]`、network access、writable roots に絞る。 |
| live test が一時生成する `config.toml` だけで済ませ、手動で参照できるサンプルを最初に置いていなかった。 | 運用テスト資産として使う場合、生成処理だけでは設定の意図を人が確認しづらく、Sandbox 承認や手動再現時に迷いやすい。 | sandbox 運用テストを追加するときは、自動生成する設定に加えて、fixture 近くに `config.sample.toml` を置き、実パスへ置き換える箇所をコメントで明示する。 |

## 2026-05-03

| Mistake/Context | Why it mattered | Rule to repeat |
|---|---|---|
| Answered the Agent Skills path as only canonical `~/.codex` paths, missing that the installed Windows app uses `app.getPath("userData")` under `%LOCALAPPDATA%\Lilt-o` as its packaged workspace/home base. | The user was asking about the installed app, where user-installed workspace skills resolve under the app's LocalAppData workspace, while Codex home/bundled system skills may still resolve through canonical `~/.codex` in current code. Mixing these contexts points debugging at the wrong directory. | For Lilt-o skill path questions, first distinguish dev repo, installed app `userData`, and Codex home. On Windows installed builds, check `%LOCALAPPDATA%\Lilt-o`, especially `.agents\skills`, before giving the final path, and mention legacy `codex\skills` only as legacy/current-state evidence. |
| Treated `%LOCALAPPDATA%\Lilt-o\.agents\skills` as automatically recognized because it is the packaged workspace's `.agents` directory. | Codex's normal skill roots are `$CODEX_HOME/skills`, `$HOME/.agents/skills`, and `cwd/.codex/skills`; `cwd/.agents/skills` is not a normal root. The LocalAppData path only works if Lilt-o launches Codex with `HOME`/`USERPROFILE` set to `%LOCALAPPDATA%\Lilt-o`, or if the app-server request supplies it as an extra user root. | When debugging installed skill recognition, verify the actual environment passed to Codex. Do not infer recognition from `workspaceDir\.agents\skills`; confirm it is also `$HOME\.agents\skills` for the spawned Codex process, or move/install the skill under a root Codex natively scans. |

## 2026-05-03

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| Windows の `dist:win` を署名なしユーザ権限でも通るように、electron-builder 実行時へ `--config.win.signAndEditExecutable=false` を追加し、直前で `CSC_IDENTITY_AUTO_DISCOVERY=false` / `CSC_LINK=` / `WIN_CSC_LINK=` も明示した。 | `CSC_*` を潰すだけでは electron-builder の Windows exe リソース編集・署名経路そのものは止まらない。署名なしユーザ権限で確実に通すには `signAndEditExecutable=false` で unpacked exe 側の rcedit/sign 処理を避ける必要がある。 | Windows の署名なし配布を作るときは `--config.win.signAndEditExecutable=false` を主指定にし、同じコマンド内で `CSC_IDENTITY_AUTO_DISCOVERY=false` と `CSC_LINK=` / `WIN_CSC_LINK=` も明示する。検証時は `DEBUG=electron-builder` の effective config と署名スキップログを確認する。 |
| `tasks/lessons.md` への追記を末尾かつ CP932 で行ってしまい、ユーザーから UTF-8 統一と先頭追記の指摘を受けた。 | `apply_patch` が invalid UTF-8 で失敗した時点で、ファイル全体を UTF-8 へ正規化する前に、PowerShell のローカルエンコーディング追記へ逃げた。さらに最新の学びを探しやすくする配置ルールも守れていなかった。 | `tasks/lessons.md` は UTF-8 に統一し、新しい学びは `# Lessons` 直下の先頭に追記する。エンコーディング異常を見つけたら、まず UTF-8 として修復・検証してから編集する。 |

## 2026-05-03

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| Windows タスクバー/アプリ用アイコンを白背景いっぱいに見せる修正で、最初は runtime 合成だけを直した。 | ユーザーの「小さい」は位置ずれではなく、元 PNG の透明余白と build/icon.png の単純コピーが原因だった。実行時アイコンだけ直しても packaged/taskbar 資産側の見た目が残る。 | アイコンサイズの不具合では、表示位置ではなく「画像内の透明余白」「build 資産」「runtime NativeImage 合成」を必ず分けて確認する。元画像は透明 bounds をトリムしてから背景へ合成し、build/icon.png も同じ処理で生成する。 |

## 2026-05-02

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| GitHub Actions の x64 runner で MSVC 検出を直した後も、`build-native.js` が candidate を arm64 先行で評価したため、未導入の `aarch64-pc-windows-msvc` 向けに Rust compile を始めて落ちた。 | toolchain の存在確認と「今回欲しい target arch」は別問題で、複数 arch が見える環境で候補順を固定すると、存在するが不要な arch を先に掴んで CI だけ壊しやすい。 | Windows native build で複数 arch 候補を扱う場合は、runner や packaging target に合う arch を先に選ぶ。少なくとも x64 CI では x64 を優先し、arm64 は明示的に必要なときだけ fallback する。 |
| Windows x64 build が通るようになった後、`verify-dist-artifacts.js` の Windows helper 判定が `\Resources\...` 固定で、実際の `release\win-unpacked\resources\...` を拾えず偽失敗した。 | packaging 自体は成功していても、verify スクリプトの大小文字や OS 差分を雑に扱うと CI だけが落ちる。特に Windows は展開先の `resources` が lowercase でも、別 OS 用の `Resources` 条件を流用すると検証が壊れる。 | 配布物 verify では、OS ごとの実パス表記をログや生成物から確認してから判定を書く。Windows のパス比較は少なくとも `resources`/`Resources` の実際の出力差を吸収する形にし、packaging success 後の verify failure はまず判定ロジックの誤差を疑う。 |
| Windows x64 native build 用 workflow を GitHub Actions で初回実行したところ、`scripts/build-native.js` が `C:\BuildTools\VC\Tools\MSVC` 固定でしか MSVC を探索しておらず、`windows-latest` 標準の Visual Studio 配置を見つけられなかった。 | ローカルの Build Tools 専用環境を前提にした探索ロジックは、GitHub runner の標準イメージでは簡単に外れる。workflow を足した時点で安心すると、CI に載せた瞬間だけ native build が壊れる。 | Windows の native toolchain 探索では、固定パス 1 本に依存せず `vswhere.exe` と標準の Visual Studio install path を併用して解決する。GitHub Actions 導入時は最初の失敗ログまで確認し、runner image の実配置に探索ロジックが追従しているかをその場で補正する。 |
| Windows x64 で native build を含む配布物生成を GitHub Actions へ載せる際、`scripts/build-native.js` は既定だと native build 失敗を警告扱いで流すため、そのままでは CI が壊れたことを検知できない。 | ローカル開発では helper 未ビルドでも先に進める設計が便利でも、CI まで同じ挙動にすると「Windows runner 上では native helper が作れていないのに workflow は成功」という偽陽性になる。 | native build の成否を CI で担保したいジョブでは、soft-fail を前提にせず `LILTO_NATIVE_BUILD_REQUIRED=1` を明示して hard-fail に切り替える。配布物確認ジョブでは installer 生成だけでなく helper 同梱まで `verify:dist` で検証する。 |
| 会話履歴サイドパネルの幅変更を追加する際、リサイズ責務は一覧コンポーネントではなくレイアウト親の `lilt-app` が持つ方が自然だった。 | 固定幅を持つ子コンポーネント側へドラッグ処理まで押し込むと、ハンドル位置・main レイアウト・永続化の責務が分散しやすい。 | 分割ペインやサイドバーリサイズのようなレイアウト機能は、幅 state・ドラッグイベント・永続化を親レイアウトへ集約する。子コンポーネントは表示内容に専念させ、幅は style/property で注入する。 |
| 会話履歴サイドバーを整理する修正で、最初はダークテーマ化や装飾の削減を広く入れたが、ユーザーの本題は「2行を1行にまとめること」と「日付を経過時間にすること」だった。 | 見た目改善の依頼でも、情報密度・表示形式・文言のどこを変えたいかを分離せず進めると、色や装飾の変更まで広げてしまい、要求の中心から外れやすい。 | UI の「すっきりさせたい」依頼では、最初に表示情報の構造変更か、配色・装飾変更かを切り分ける。履歴一覧なら特に「行数」「補助情報の形式」「相対日時か絶対日時か」を先に固定してからスタイルを広げる。 |

## 2026-05-07

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| scheduler follow-up と通常会話が同時に動くとき、renderer の pending assistant と loop progress を単一グローバル state で持っていたため、後から選択された session や別 request の loop event に応答を書き戻してしまう不具合を修正した。 | 非同期応答の書き戻し先を「現在表示中の messages 配列の index」で持つと、session 切替や別 request の run_start が割り込んだ時点で対象が別会話へずれる。 | 複数 session/request が並行しうる chat UI では、pending message は index ではなく `conversationId + messageId` で追跡し、loop event も `requestId` と発火元 `conversationId` でフィルタしてから反映する。 |
| 会話履歴の1行化後、行間を詰めたいという追加要望に対して、前段で入れたダーク背景も不要だった。 | 「すっきり」を密度調整と配色変更の両方で解釈すると、あとから背景色だけ差し戻しになる。 | 一覧 UI の見た目調整では、まず密度と情報量を合わせ、その後に配色を変える。ユーザーが配色を明示していない限り、既存テーマから大きく外さない。 |

## 2026-04-10

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| チャット中央の `Lilt-o` マスコットが透過 PNG のまま白背景 UI に載って見た目が弱かったため、画像差し替えではなくアバターコンテナ側に白背景・薄い境界線・円形クリップを持たせて調整した。 | 透過アイコンをそのまま置くと、画像素材自体に問題がなくても周囲の UI 背景色に引っ張られて「抜けて見える」「不安定に見える」印象が出る。 | 透過 PNG を UI アバターとして使うときは、素材修正より先にコンテナ側の背景色・境界線・形状を確認する。白基調 UI では白背景コンテナを先に検討し、画像差し替えはそれで解決しない場合に限る。 |
| Dock アイコンの相談を renderer 内アイコンと取り違えたため、最初の修正が macOS Dock ではなくチャット UI に入ってしまった。 | 「真ん中のアイコン」という表現を UI 文脈だと早合点し、OS レベルの Dock アイコンかどうかの切り分けを main/build 資産まで広げずに着手した。 | アイコン修正依頼では、renderer 表示・Dock/App icon・Tray/Badge のどの経路かを最初に特定する。特に macOS の見た目相談は `app.dock.setIcon` と build asset まで確認してから変更する。 |

## 2026-04-09

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| Settings から `AGENTS.md` を開く導線を追加する際、renderer だけで完結させると実際の workspace root やファイル生成責務が UI に漏れやすい。 | AGENTS.md の実体パス決定は main process が持つ `workspaceDir` に依存するため、renderer 側でパス推測すると packaged/dev でずれる。 | Electron で OS 依存パスや標準アプリ起動を扱う機能は、main process に「解決・生成・起動」を集約し、preload には薄い IPC だけを公開する。renderer は path 表示と結果メッセージ表示に徹する。 |
| packaged Electron アプリ内の Codex/Skills workspace が `process.cwd()` 依存のままで、AGENTS.md や `.agents/skills` の探索先が macOS/Windows の起動元に引っ張られて不安定だった。 | 「同梱した codex バイナリの解決」と「Codex に渡す workspace/cwd の決定」を別問題として固定しないと、配布版だけ project root が崩れる。 | packaged desktop アプリでエージェントの project root を決める実装では `process.cwd()` を直接使わない。起動時に `app.getPath("userData")` などの安定パスを明示的に `projectRoot/workspaceDir` として渡し、未指定時 fallback のみ `process.cwd()` を許可する。 |
| 会話履歴を再表示したあとに送信すると、Renderer が保存済み `backendSessionId` を使わずローカル `session-...` ID だけを Main へ渡していたため、アプリ再起動後は Codex thread を resume できず文脈が失われた。 | UI の会話 ID と backend の thread ID を同じ「conversationId」とみなして実装すると、Main の in-memory map が消える再起動境界でだけ履歴復元が壊れる。表示上の履歴が残っていても、実際の LLM コンテキストは別物になりうる。 | 会話再開機能では「UI セッション ID」と「backend thread ID」を明示的に分けて扱う。送信 IPC には必要なら両方を渡し、再起動後の resume 経路を `threadId` 復元テストで必ず固定する。 |

## 2026-04-07

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `package-standard-electron-app` の proposal/design/specs/tasks を作成する際、ユーザーは `proposal.md` / `design.md` / `tasks.md` の3点だけを列挙していたが、OpenSpec の `applyRequires` は `tasks` で、その依存として `specs` も必須だった。 | ユーザーが列挙した artifact 名だけを見て進めると、schema 上の依存 artifact を落として apply-ready にならない change を作ってしまう。 | OpenSpec の提案作成では、ユーザー指定の artifact 一覧より先に `openspec status --change <name> --json` を確認し、`applyRequires` と依存関係を満たす全 artifact を必ず作成する。 |
| `package-standard-electron-app` の dist 検証で、`extraResources` に `speech-transcriber.app` をファイル名 filter だけで載せると macOS の `.app` bundle 中身が release に入らず、verify で helper 不在になった。 | `.app` は単一ファイルではなくディレクトリ bundle なので、親ディレクトリ + filename filter だけだと期待どおりに bundle 全体がコピーされないことがある。 | Electron packaging で macOS helper `.app` を同梱するときは、bundle ルートを `from` にして `to` を `bin/<name>.app` に固定し、`filter: ["**/*"]` で bundle 全体をコピーする。 |
| Windows CLI 互換のテストで、`C:/tmp/...` の baseDir を POSIX 上の `path.resolve` / `path.join` へ渡すと `C:\\tmp\\...` ではなく混在パスになり、同梱 codex の検出が偽失敗した。 | Windows 文字列パスを非 Windows 環境の `path` モジュールで正規化すると、期待する区切り文字や drive 解決にならず、pathExists 判定とズレる。 | Windows path を扱う helper では、入力が drive letter 付きなら `path.win32.resolve/join` を使い、テストでも `C:\\...` と一致する文字列を生成してから存在判定する。 |
| dmg 版 Lilt-o で `codex app-server` と `codex login` が `spawn ENOTDIR` で失敗した際、packaged app でも開発時と同じ `@openai/codex/bin/codex.js` を `process.execPath` で起動していたため、wrapper 内部の native binary spawn が `app.asar` 配下と衝突した。 | Electron package 後に CLI JS wrapper をそのまま起動すると、wrapper が前提にしている optional dependency / vendor binary の配置が `app.asar` / `app.asar.unpacked` に分かれ、二段目の spawn で only-packaged failure が起きる。 | Electron で同梱 CLI が native binary をさらに spawn する場合、packaged app では JS wrapper 経由を避け、`app.asar.unpacked` の実 binary を直接起動する経路を優先する。`app-server` と `login` のような両経路を packaged 前提テストで固定する。 |
| dmg 版で ChatGPT login は直ったが会話送信だけ `AGENT_EXECUTION_FAILED: spawn ENOTDIR` が残り、原因は `@openai/codex-sdk` 側が独自に `@openai/codex` を解決して spawn していたことだった。 | 「login 経路が直ったから codex 起動問題は全部解消した」と見ると、CLI wrapper 利用箇所と SDK 内部 spawn 箇所の二重経路を見落とす。 | 同じ外部 CLI を複数経路で使う実装では、`auth`、`app-server client`、`SDK exec` の各経路を分けて確認する。packaged fix を入れたら、wrapper 経由だけでなく SDK への `codexPathOverride` も必要かを確認する。 |

## 2026-03-29

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `add-heartbeat-assistant-patrol` の live UI 検証で、`text=Heartbeat` のような単純 selector を使うと Settings メニューではなく非表示の別要素へ当たり、さらに Lit の shadow DOM 内 input 値も通常の `document.querySelector` では直接取れなかった。 | Settings のような Lit component 配下は shadow DOM と同名テキストが混在しやすく、雑な text selector や light DOM 前提の DOM 読み取りは manual verification を偽失敗させる。 | Lit / shadow DOM な Settings UI を live 検証するときは、まず Playwright locator で component 境界を絞り、必要なら shadow-aware な locator や component 内 selector を使う。単純な `text=...` を全画面に打つ前に、対象コンポーネント内へ scope する。 |
| `add-heartbeat-assistant-patrol` の追修正で、disabled の internal schedule 行が SQLite に残ったまま `id` の PRIMARY KEY 制約だけ生きており、Main 側は `enabled=1` しか見ないため毎回 create へ進んで heartbeat cadence が復旧しなかった。 | scheduler の「一覧対象」と「ID の存在判定」を同じ条件だと決め打ちすると、disabled row を revive したいケースで create/update 両方が不整合になる。結果として UI 保存は成功しても managed schedule が再同期されない。 | 永続 scheduler で disable を soft delete として使うときは、「有効一覧」と「ID の存在確認」を分ける。同じ ID を revive できる upsert 経路を用意し、managed schedule のような予約 ID は disabled row から復旧できることをテストで固定する。 |

## 2026-03-28

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| Gmail plugin の接続導線を足す際、`plugin/read` の `apps[].needsAuth` だけを見ていると、承認済みケースではボタン自体が消えて connector 設定ページへ戻れなくなるため、`installUrl` を持つ app には `接続` だけでなく `設定を開く` 導線も残す形へ広げた。 | connector 連携では「今すぐ認証が必要か」と「あとで設定ページを開き直せるか」は別の要件なのに、`needsAuth` を単純な表示条件に使うと後者を落としやすい。結果として承認後の再確認や再接続が UI からできなくなる。 | plugin connector UI では `needsAuth` を状態表示に使い、アクション表示は `installUrl` の有無で判定する。接続前後の両ケースを live UI で確認し、承認後でも設定ページへ戻れることを残す。 |
| `@gmail` のような plain plugin mention が lilto の chat では raw text のまま送られ、Codex 0.117.0 で認識できる markdown plugin link と挙動差が出ていたため、Main の submit 前で `@plugin` を `[@plugin](plugin://...)` へ正規化する補助層を追加した。 | plugin marketplace 実装後でも「UI から plugin を入れられる」ことと「チャット入力が Codex の structured mention 形式を出せる」ことは別問題で、前者だけ見ていると plain mention 非対応を見落とす。さらに既存 link や email address を壊さない境界条件のテストがないと、置換修正が別の入力を壊しやすい。 | plugin を chat から使わせる変更では、送信テキストが Codex の mention 仕様へ正規化されるかを Main 層で確認する。`@name` 導線を足すときは `plugin://` link、email address、既存 markdown link を同時に回帰テストへ入れ、live UI でも plain mention と structured link の両方を比べる。 |
| Codex SDK を `0.117.0` へ上げて `[@gmail](plugin://gmail@openai-curated)` の live UI 挙動を再確認したところ、plain `@gmail` では plugin として扱われなかった一方、markdown plugin link では「gmail は未有効化」と応答して認識された。ただし install/enable 自体は ChatGPT 側 `403 NotAllowed` で失敗しうる。 | plugin 導線の確認で plain mention と markdown plugin link を同じものとして扱うと、SDK 側の認識差を見落として「未対応」か「完全対応」かを誤判定しやすい。さらに認識成功と remote enable 成功も別問題なので、前者だけ見て install 問題を見逃しやすい。 | plugin 利用可否の検証では、plain `@name` と `[@name](plugin://...)` を別ケースで試す。判定も「mention/link の認識」「install/enable の成功」「実操作の可否」を分け、SDK 更新時は exact prompt を live UI で再送して比較する。 |
| `add-codex-plugin-marketplace-support` の apply で `Plugins` タブを live UI で確認した際、repo 側 marketplace を空配列で追加していたため「組み込み source が見えるはず」と決め打ちすると誤判定しやすかった。実際には app-server 側が空 marketplace を UI 一覧へ出さず、`Official curated` だけが表示された。 | source catalog の存在と「UI に row が出る条件」を同一視すると、空 catalog や fail-open loader の挙動を見誤る。plugin marketplace は file があるだけではなく、app-server が list surface へどう出すかまで確認しないと manual verification の期待値がぶれる。 | plugin / marketplace UI の検証では「source file が存在すること」と「plugin/list に marketplace row が出ること」を別々に確認する。空 catalog を追加したときは UI の期待を row 表示に置かず、official curated / load error / installable plugin のいずれが見えるかを live UI で先に確定してから manual test 文言を書く。 |
| `add-codex-plugin-marketplace-support` の設計見直しで、Codex TypeScript SDK に plugin API が見当たらない前提から lilto 側で install store を強く持つ案に寄っていたが、後から Codex app-server の `plugin/list` / `plugin/read` / `plugin/install` / `plugin/uninstall` RPC が存在すると判明したため、app-server adapter 優先設計へ補正した。 | public SDK の README だけを見ると「API がないから layout を再実装するしかない」と早合点しやすいが、Codex 本体には app-server という別の公式寄り経路があり、そこを見落とすと upstream 実装と二重管理の設計を書いてしまう。 | SDK に目的 API が見当たらない変更では、すぐにローカル workaround 設計へ進まず、参照 repo の app-server / protocol / manager 実装まで掘って「本体が持つ正規経路」がないか確認する。plugin や install state のように layout sensitivity が高い領域では、filesystem 再実装より本体 RPC を優先候補にする。 |
| `add-codex-plugin-marketplace-support` の追修正で、live UI 上は Gmail plugin が install 可能に見えていたが、実際の app-server は `plugin/read` 非対応かつ `plugin/install` が curated plugin の manifest を誤って invalid 扱いし、さらに `plugin/list` も local cache/config を即時反映しなかった。 | under development の app-server RPC を「揃っていて state も一貫するはず」と決め打ちすると、一覧・詳細・install の対応差や、local fallback 後に list が stale なケースを UI で吸収できず、ボタンは押せても install したことにならない中途半端な UX を作る。 | app-server の experimental/under development な plugin RPC を使う機能では、`list/read/install/uninstall` の個別対応差を先に確認する。install を app-server に委譲する場合でも、manifest error や stale list に備えて local cache/config fallback と UI state 補正の経路を最初から用意し、live UI で「押せる」「成功メッセージが出る」「Installed に反映される」の3点を別々に検証する。 |
| `manage-cron-schedules-in-settings` の OpenSpec proposal/design/specs/tasks を新規作成し、Settings から schedule 一覧確認と削除を行う境界を整理した。 | Settings 画面の機能追加で既存タブへ何でも押し込む前提にすると、provider 設定・運用管理・ランタイム操作の責務が混ざり、proposal の capability と design の IPC 境界がぶれやすい。 | Settings に新しい運用機能を足す OpenSpec では、最初に「既存タブへ統合するのか」「独立タブにするのか」を決め、UI 導線と Main/preload IPC の責務を proposal と design の両方で明示する。 |
| `add-codex-plugin-marketplace-support` の OpenSpec proposal/design/specs/tasks を新規作成し、Codex plugin の marketplace/install/use を source catalog と runtime-visible marketplace に分けて整理した。 | plugin や skill のように「一覧を作る source」と「実ランタイムが読む state」を同一視すると、OpenAI curated のような repo 相対 path 前提 catalog で install 後の実体配置と責務が混ざりやすい。 | marketplace や plugin 管理を OpenSpec 化するときは、最初に「catalog source」「installed state」「runtime が読む materialized state」を別物として定義し、proposal から design/tasks まで同じ語彙で固定する。 |
| `add-codex-plugin-marketplace-support` の設計見直しで、`~/.agents/plugins/marketplace.json` を install 済み plugin の管理台帳のように読める文言を、公式 docs に合わせて source catalog と install store の分離へ修正した。 | Codex plugin docs では marketplace は「read and install するための catalog」であり、install 後の実体は `~/.codex/plugins/cache/...` に置かれる。設計用語で convenience のために marketplace を広義に使うと、公式の install model と食い違う誤読を誘発する。 | plugin 関連の設計文書では、公式 docs に出てくる `marketplace` とアプリ内の install state を混同しない。installed plugin の正を表すものは `installed state` / `install store` / `cache` と書き、`marketplace.json` は候補 catalog としてだけ扱う。 |
| `manage-cron-schedules-in-settings` の apply で Settings の `Schedules` タブを実装し、ライブ UI で一覧表示と再取得を確認した。 | GUI 変更後の最終 E2E が失敗するとき、変更箇所を疑ってすぐ実装へ戻ると、今回のような既存 dictation ステータス文言の期待値ずれまで自分の差分として抱え込みやすい。 | GUI change の最終 E2E が失敗したら、まず失敗アサーションの期待文字列を現行 UI 実装の文字列と照合し、「今回の変更範囲」か「既存回帰/既存テストずれ」かを切り分けてから対応方針を決める。 |
| `1分ごとに「こんちは！」と言って` のような要求で model が低水準 `create` に 5 フィールド cron (`*/1 * * * *`) を渡し、scheduler daemon が 6 フィールド前提で拒否する不具合を修正した。 | tool schema に 6 フィールドと書いていても、LLM は一般的な 5 フィールド cron を自然に出しやすい。低水準 API を「そのまま通す」実装だと、daemon 側の厳密仕様との差で実用上の失敗が出る。 | LLM が cron 式を直接出しうる tool では、バックエンドが要求する cron 方言を tool 側で正規化する。特に 5 フィールドと 6 フィールドの差は model 任せにせず、受け口で吸収して回帰テストを追加する。 |
| `manage-cron-schedules-in-settings` の最終 E2E で proxy 必須シナリオを通すため、Electron 起動環境に lowercase の `http_proxy` / `https_proxy` を渡し、`no_proxy` も明示的に空へ揃えた。 | Proxy 系の実装やテストは uppercase 環境変数だけ見れば十分と思い込みやすいが、実ランタイムや依存は lowercase を優先することがあり、`NO_PROXY` だけ空にしても localhost が bypass されて E2E が偽失敗する。 | Proxy 必須テストや実装で環境変数を上書きするときは、`HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` だけでなく lowercase の `http_proxy` / `https_proxy` / `no_proxy` も同時に揃える。特に bypass 無効化は uppercase・lowercase の両方を空へ固定してから検証する。 |
| `add-heartbeat-assistant-patrol` の proposal/design/specs/tasks を起こす際、当初は既存 heartbeat 基盤をそのまま拡張する前提で capability を切りかけたが、ユーザーが「内部は既存 cron/scheduler を使う」方針を選んだため、proposal の Modified Capabilities を `heartbeat-jobs` から `pi-main-agent-runtime` 中心へ補正した。 | heartbeat のようにユーザー向け概念と内部の発火基盤が分かれる機能では、「名前が heartbeat だから heartbeat spec を必ず触る」と早合点すると、設計判断後に capability 境界が proposal と specs でずれやすい。 | OpenSpec で内部実装の再利用方針が重要な変更では、proposal を固定する前に「ユーザー向け概念」と「内部で再利用する基盤」を分けて決める。途中で実装基盤の方針が変わったら、design や specs に進む前に proposal の Capabilities と Impact を先に補正する。 |

## 2026-03-22

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `cron` scheduler があるのに「30秒後におしえて」で model が `sleep 30` を選び、その後 `cron` を使わせると `cron bridge configuration is missing` / handshake timeout で失敗していた不具合を再現し、Codex 互換の JSONL MCP transport と `mcp_servers.<name>.env` 伝播へ修正した。 | 原因を model の判断ミスだけと見て prompt 側へ寄せると、実際の MCP 起動不良を見逃す。今回の Codex MCP は stdio で `Content-Length` ではなく 1 行 1 JSON を送り、bridge 用 env も親プロセスではなく server config の `env` に明示する必要があった。 | LLM が tool を使わない不具合でも、まず 1) 単体 CLI で MCP handshake を確認する、2) transport 形式（JSONL / framed）を実ログで確かめる、3) server が必要とする env が `mcp_servers.<name>.env` まで届いているかを確認する。prompt 調整は transport と起動確認の後に行う。 |
| Electron UI 検証の標準入口を `live-ui-manual-verification` に寄せ、Playwright 主体の helper CLI と関連ドキュメントを追加した。 | これまで `agent-browser` / 生 CDP eval / 手動E2E の説明が混在し、「障害解析では何を最初に使うべきか」が即断できなかった。方針の一次ソースと実行入口が分かれていると、検証手法が乱立したまま固定化する。 | UI 検証フローを変えるときは、1) 一次ソースの Skill、2) 実行用スクリプト、3) README・手順書・OpenSpec を同一ターンで更新し、「最初に選ぶ手段」「標準ドライバ」「例外時の補助手段」を同じ文言で揃える。 |
| Composer 左側に長押し式のネイティブ音声入力ボタンを追加する OpenSpec change を新規作成し、proposal/design/specs/tasks を apply-ready まで一括生成した。 | 変更名を UI 見た目ベースで曖昧に切ると、artifact 作成時に「どの capability を変えるのか」「OS ネイティブ入力と Web Speech API のどちらを指すのか」がぶれやすい。特に既存 spec を変える変更では、proposal の capability 定義が甘いと specs と tasks の粒度が崩れる。 | OpenSpec の新規 change を切るときは、最初に 1) UI 操作、2) 技術制約、3) 変更対象 capability を一文で固定する。proposal では capability を先に確定し、design では Renderer/Main/preload の責務分割を明示してから tasks へ落とす。 |
| `add-composer-native-dictation-button` を途中で `osascript` 起動型から「Renderer で WAV 録音し、macOS Speech helper へ渡す」方式へ切り替えた。 | OS dictation UI 起動は「何かしら動く」ように見えても、録音開始/終了タイミング、文字列受け取り、UI 一貫性がアプリ側で制御できない。長押し UX を要求されているなら、UI と音声ライフサイクルを自前で持つ設計へ早めに切り替えないと実装を積み増すほど手戻りが増える。 | 音声入力 UI の要件が「押している間だけ録音し、離したら確定文字を textarea へ入れる」なら、最初から `録音経路` と `認識経路` をアプリ側で管理する。OS の dictation UI 起動は PoC 以上に広げない。 |
| dictation ボタン初版を `Mic` テキストで出したが、既存 Composer の視認性に対して UI 意図が弱く、アイコン化の指摘が入った。 | 入力補助の小ボタンは文言ラベルよりアイコンの方が密度と視認性のバランスがよい。とくに送信ボタンの隣では英字ラベルがノイズになりやすい。 | Composer のような高頻度操作 UI に補助ボタンを足すときは、まず既存密度に合うアイコン案を優先し、アクセシビリティ名は `aria-label` で補う。可視ラベル文字列はスペースに余裕がある場合だけ使う。 |
| Composer に dictation state の `updated()` 後処理を入れた際、`disabled` 初期状態でも毎回 `cancelWithMessage("")` を呼び、Renderer が再描画ループへ入って白画面になった。 | Lit の `updated()` で state を無条件更新すると、値が実質同じでも新しい object 代入が再レンダーを引き起こし、特に「起動直後から true になりうる prop」を条件にすると初期表示全体を止める。 | Lit で `updated()` から state を触る場合は、実際に遷移が必要なときだけ走るガードを先に書く。`disabled/isSending` のような常時条件だけで副作用を発火させず、「非 idle 状態のときだけ戻す」を必須にする。 |
| `add-composer-native-dictation-button` の apply で dictation bridge と UI を実装した際、`live-ui-manual-verification` と `npm run e2e:electron` のどちらも CDP endpoint 自体は開いているのに `playwright-core` / raw WebSocket attach がハングし、GUI 検証タスクが止まった。 | CDP の `/json/version` や `/json/list` が見えていても、そこから先の attach 層が詰まると「アプリは起動しているのに manual/E2E が無言で進まない」状態になる。起動不良と検証ハーネス不良を切り分けずに UI 実装へ戻ると、未完了タスクを誤って実装側の責任として扱ってしまう。 | GUI 検証ハーネスが止まったら、まず 1) `/json/version` と `/json/list` で CDP 公開を確認する、2) Playwright attach と raw WebSocket attach を最小スクリプトで分離確認する、3) attach 層が詰まる場合は OpenSpec task を未完了のまま保持し、実装完了と検証ブロッカーを分けて報告する。 |

## 2026-03-17

| Mistake/Context | Why it mattered | Rule to repeat |
|---|---|---|
| Kept an app-specific `CODEX_HOME` for Lilt-o while Codex Windows sandbox was provisioning OS-global local users and persisting their passwords under each `CODEX_HOME`. | A second frontend could rerun sandbox setup, rotate the shared Windows user passwords, and instantly stale out Lilt-o's `sandbox_users.json`, reproducing `CreateProcessWithLogonW failed: 1326`. | When Codex manages OS-global resources like Windows sandbox users, point the app at the canonical `~/.codex` state instead of introducing a second `CODEX_HOME`. |
| Fixed the runtime to use the canonical `~/.codex` but initially left docs/specs claiming skills lived under `<app userData>/codex`. | Stale docs around `CODEX_HOME` recreate the same misunderstanding later, especially when sandbox state and bundled-skill discovery depend on the canonical Codex home. | After changing a storage root like `CODEX_HOME`, grep README, docs, and active OpenSpec specs in the same turn and update every current-path example to match the implementation. |

## 2026-03-15

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `origin/main` 取り込み時に `oauth-provider-ui-contract` が競合したため、ChatGPT model select の回帰検知と Windows Sandbox UI の回帰検知を両方残す形で統合した。 | 契約テストの競合を片側採用で解消すると、別ブランチで増えた UI 要件の回帰ガードを静かに落としてしまう。特に「同じテスト名の assertion 追加」は diff 上で片方が不要に見えやすい。 | 契約テストの merge conflict では、まず `ours/theirs` の assertion を並べて「どちらが新しい要件か」ではなく「どちらも現行要件か」を判定する。UI 契約テストは片側採用を避け、必要なら同一テスト内で assertion を併合してから対象テストを単体実行する。 |
| 設定画面の ChatGPT / API Key モデル select が初期起動時に保存済み値を表示せず先頭 option に見えていた不具合を修正し、API Key / Proxy のフォーム見た目も拡張した。 | `Lit` の `<select .value=...>` は内部 state が正しくても、option 群の再描画順や初期 option 不一致のタイミング次第で DOM 側が先頭 option を選び直すことがある。保存済み値を state に戻すだけでは不十分で、実機では「state は正しいのに表示だけ違う」が起きた。 | `select` を async option 読み込みと組み合わせる UI では、1) 保存済み値を option 群へ補完する、2) 取得結果で空のときだけ先頭採用する、3) DOM 反映は `live()` などで state と強制同期する、の3点をセットで入れる。修正後は実機で `state` と `select.value` の両方を確認する。 |
| Mock E2E が実運用の `.lilto-provider-settings.json` を直接上書きして、live E2E 用の本物 API 設定を壊していたため、provider settings 保存先を環境変数で差し替え可能にし、mock E2E だけ専用ファイルへ隔離した。 | テストが「同じ cwd で起動するからそのままでよい」と考えて保存ファイルを共有すると、mock 用のダミー保存が実運用設定を汚染する。特に API key のような手入力コストが高い設定では、テスト成功より設定破壊の方が痛い。 | E2E が永続設定を書き換える場合は、起動時に保存先 override を持たせて mock/live/通常起動を分離する。mock 系テストは本番相当ファイルを絶対に触らず、前後で対象実ファイルのハッシュ不変まで確認する。 |

## 2026-03-14

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| Lilt-o で app 管理スキルだけを使うべきなのに、runtime が project `.codex/skills` と実ユーザー `~/.agents/skills` を自動探索し、設定画面の一覧と実際の利用可能スキルが乖離していたため、app 専用 `HOME` / `CODEX_HOME` へ隔離し、repo skill は app 用 config で disable した。 | SDK へ `CODEX_HOME` だけ渡しても、Codex は `cwd` の repo skill と `HOME/.agents/skills` を別経路で読む。設定画面の保存先だけ app 専用にしても、runtime と installer の環境が同じでなければ「見えないのに使える」「入れたのに見えない」が起きる。 | app 専用スキル管理をする場合は、一覧・installer・runtime の3経路で同じ `HOME` / `CODEX_HOME` / disabled skill policy を共有する。特に Codex の skill 探索は `CODEX_HOME` 以外に `cwd` と `HOME/.agents/skills` も含む前提で設計し、repo leak 用の回帰テストを追加する。 |
| アプリ専用 `CODEX_HOME/skills` 配下に `.system` を置く構成で、user skill の探索・削除境界が bundled skill を巻き込み、設定画面で `.system` スキルが `user` 扱いになって削除可能に見える不具合を修正した。 | user ルートの配下に system ルートをぶら下げる構成では、「user 配下を再帰探索」「user 配下なら削除可」という単純判定が破綻する。一覧と削除の両方で `.system` 除外を明示しないと、分類バグと権限バグが同時に出る。 | user/bundled を同じ木の親子で持つ設計では、探索・一覧・削除・更新確認それぞれに「system サブツリー除外」ヘルパーを共通化し、`<userRoot>/.system/...` が user として出ない・消せないテストを必ず追加する。 |
| 実装整理後も `AGENTS.md` 冒頭の開発参照が Pi 前提のまま残っていたため、Codex 前提と `CODEX_REPO_DIR` 参照へ更新した。 | 実装と現行 docs を直しても、エージェント運用ルール自体に旧ランタイム名が残っていると、その後の調査や実装判断が古い前提へ引っ張られる。 | SDK 移行や名称変更の締めでは、ユーザー向け docs だけでなく `AGENTS.md` の「開発参照」「参照 repo」「環境変数名」も最後に確認し、一次参照先を現行 runtime と一致させる。 |
| Codex 移行後も `skills` CLI の `--agent pi`、`LILTO_PI_*` 環境変数、`~/.pi` 保存先が実装と現行 spec に残っていたため、Codex 向け agent 名・環境変数・アプリ専用 `CODEX_HOME` 保存先へ統一した。 | ランタイム置換後に「動く実装」だけ確認して周辺の CLI 引数・E2E 前提・現行 spec を棚卸ししないと、Pi 固有文字列が実行経路に残って実害を出す。特に外部 CLI 引数とテスト文言は grep しないと見落としやすい。 | SDK/agent の移行後は、旧 agent 名・旧ホーム配下・旧 env var 名を `src` だけでなく `scripts`・`docs`・`openspec/specs` まで一括 grep し、実行引数と保存先を同一ターンで置換する。履歴として残す archive 配下以外には旧 agent 名を残さない。 |
| Codex SDK への移行後も README・実装メモ・OpenSpec・型宣言に `pi-coding-agent` / `pi-ai` 前提の現行説明が残っていたため、現行 runtime に合わせて文言更新と不要宣言削除を行った。 | 実装を置き換えても周辺ドキュメントや補助ファイルを棚卸ししないと、「動作は Codex なのに説明は Pi」のねじれが残り、新規作業者が誤った前提で読む。特に `README`、設計メモ、現行 spec、未使用の `.d.ts` は見落としやすい。 | ランタイムや認証基盤の置換後は、依存コードだけでなく README・docs・現行 OpenSpec・型宣言の4系統をまとめて grep し、旧 SDK 名が残っていないかを同一ターンで確認する。履歴として残す必要がない未使用宣言は文言修正ではなく削除する。 |
| Electron アプリが起動のたびに多重起動していたため、Main 起動直後に `app.requestSingleInstanceLock()` を取得し、2つ目以降は `second-instance` で既存ウィンドウの restore/show/focus のみ行うよう修正。 | 常駐型デスクトップアプリで single-instance lock を入れずに `npm start` や Dock/CLI から再起動すると、同じ userData や tray/badge/state を複数プロセスが奪い合い、見た目も挙動も不安定になる。 | Electron の常駐アプリは Main の最上流で single-instance 制御を必須にする。`requestSingleInstanceLock()` の失敗時は即 quit し、既存インスタンス側では `second-instance` でウィンドウを restore/show/focus する契約をテストで固定する。 |
| ChatGPT 認証済み表示なのに送信が 401 で失敗し続ける不具合に対し、`auth-service` と `AgentRuntime` の `CODEX_HOME` を app 用ディレクトリへ統一し、従来の `~/.codex/auth.json` に残っている ChatGPT 認証を app 側へ移行する処理を追加。 | 認証状態の判定元と実際に SDK/CLI が読む `CODEX_HOME` を別々にすると、「Settings では認証済みだが実行時は未認証」という破綻が起きる。特に移行途中で app 専用 `CODEX_HOME` を導入した場合、旧 `~/.codex/auth.json` を見続けるだけでは送信時の 401 を見逃す。 | Codex/OAuth を扱う変更では、「認証判定に使う auth.json」「`codex login` の出力先」「SDK/CLI 実行時の `CODEX_HOME`」を必ず同一ディレクトリへ揃える。保存先を変更したときは既存ユーザー向けに旧 auth.json の移行または互換読込を実装し、実アプリ送信で 401/未認証が出ないことまで確認する。 |
| `migrate-agent-runtime-to-openai-codex-sdk` の OpenSpec proposal/design/specs/tasks を新規作成し、Pi 依存 runtime を Codex SDK へ置き換える変更境界を整理。 | runtime 置換のような破壊的変更で「何を維持し、何を捨てるか」を proposal で先に固定しないと、provider 設定・OAuth・tool・skill の責務が artifacts ごとにぶれて実装計画が曖昧になる。 | 既存 SDK を別 SDK へ置き換える change では、proposal 時点で `BREAKING` な互換性影響を明示し、影響 capability を runtime / auth / settings / tool の単位で列挙する。特に旧 SDK 固有 API に依存した feature は「維持」「再設計」「削除」を先に決めてから design と delta spec を書く。 |
| `migrate-agent-runtime-to-openai-codex-sdk` の Open Question 回答を受けて、認証方式を「OAuth のみ」前提から「ブラウザ OAuth + API key」前提へ artifacts 一式で修正。 | Open Question の回答で capability 境界が変わったのに proposal だけ、または design だけを直すと、spec と tasks に古い前提が残って apply 時に手戻りする。 | OpenSpec の Open Question に回答が入って認証方式や保存モデルが変わる場合は、proposal・design・affected specs・tasks をセットで更新する。特に `REMOVED Requirements` にしていたものが再導入される可能性をまず確認し、削除前提の記述を残さない。 |
| Codex SDK の参照先として `https://github.com/openai/codex/tree/main/sdk/typescript` が示されたため、`@openai/codex-sdk` と `Codex/startThread/runStreamed/resumeThread` を design/tasks に明記して Open Question を縮小。 | 「SDK を使う」だけで package 名と API を artifacts に落とさないと、apply 開始時に adapter 境界の再設計が発生しやすい。 | 外部 SDK の公式 repo/README が特定できたら、Open Question に残したままにせず package 名・主要 API・採用範囲を design と tasks に即座に反映する。実装前に adapter が依存する import と entry points を明文化してから apply に進む。 |
| 「OAuth と API key で session resume を同じ流儀で扱えるか」の回答として、認証方式差分で resume 実装は分けない前提を design に確定。 | 会話継続の Open Question を残したまま apply に入ると、`conversationId` と thread handle の保存モデルが途中で変わり、retry や follow-up の実装が揺れやすい。 | session 継続方式の回答が得られたら、即座に design の Decisions へ昇格させる。resume が共通なら認証方式別の分岐を tasks に増やさず、session mapping を単一モデルとして固定する。 |
| `CODEX_REPO_DIR` を参照し、Codex SDK が CLI spawn 型で、protocol に `skills/list` / `skills/changed` を持つことを確認したうえで、local skill は Codex の自動検出前提に変更。 | 実装対象 SDK のローカル実装があるのに参照しないと、skill 連携のような設計判断を推測で行って余計な adapter を足しやすい。 | `.env` に参照 repo が定義されている SDK 移行では、proposal/design の段階でその repo を一次資料として明記する。特に「SDK が標準で面倒を見る責務」と「アプリ側で実装すべき責務」を repo コードで切り分けてから tasks を書く。 |
| `migrate-agent-runtime-to-openai-codex-sdk` の apply で、TypeScript SDK は `Codex/startThread/runStreamed/resumeThread` を持つ一方、Pi のような in-process tool 登録 API はなく、`cron` 連携は MCP server 前提で再設計が必要だと判明。 | SDK の README だけを見て「tool も直接差し込めるはず」と進めると、runtime 本体を置き換えたあとで scheduler/tool 統合が止まり、apply 後半で大きく手戻りする。 | Codex SDK への移行では、着手前に「thread API」と「tool/MCP API」を別々に確認する。README に tool 登録 API が見当たらない場合は app-server / config / MCP docs まで掘り、tool タスクは adapter 実装ではなく MCP server 実装として最初から分けて見積もる。 |
| `migrate-agent-runtime-to-openai-codex-sdk` の設計修正で、`cron` を「Codex SDK の tool 定義」から「Codex runtime が接続する stdio MCP server」へ artifacts 一式で言い換えた。 | block を見つけたあとに design だけ直して spec/tasks を据え置くと、後続の apply で古い前提に引き戻される。 | 実装前に設計前提が変わったら、proposal・design・affected specs・tasks を同一ターンで揃えて更新する。特に「SDK 直結」から「MCP 分離」のような接続境界の変更は、Requirement 文言と task 動詞まで揃えて書き換える。 |
| `migrate-agent-runtime-to-openai-codex-sdk` の後半実装で、`cron` MCP server は scheduler daemon を直接持たず、Main プロセスの scheduler service へローカル bridge で委譲する構成へ整理し、skill/workspace も `CODEX_HOME` 前提へ移した。 | MCP server を別プロセス化しただけで既存 service を再利用できると思い込むと、daemon の二重起動や state 分断を招きやすい。また skill 自動検出の移行で旧 `.pi` 配下を残すと、Codex 側の探索経路とずれて動いたり動かなかったりする。 | 既存の long-lived service を MCP 化するときは「MCP server が何を持つか」と「Main が持ち続ける state/service」を先に分離し、必要なら bridge を入れて二重起動を避ける。skill/runtime 移行では Codex の既定探索先（`CODEX_HOME/skills` や repo skill root）に合わせ、旧エージェント固有ディレクトリ更新は早めに捨てる。 |
| ChatGPT 認証画面で `auth.json` の存在だけを見て認証済み表示していたため、API key 専用 `auth.json` や不完全なファイルでも「Codex ChatGPT 認証を読み込みました。」と誤表示された。 | 認証 state を「ChatGPT OAuth」と「API key 保存」で混在させると、OAuth 画面のメッセージと送信可否が簡単に嘘をつく。特に `auth.json` は ChatGPT token だけでなく API key モードでも存在しうる。 | 認証状態を UI に出すときは、ファイル有無ではなく「どの auth mode で、必要な credential が入っているか」で判定する。OAuth state と API key state は同じ `authenticated` へ畳み込まず、少なくとも OAuth 画面に出す message/source は ChatGPT token 専用判定から作る。 |
| ChatGPT 認証後の会話で Codex SDK が `item.type === "error"` を返していたのに、Main 側 adapter が unknown item として無視していたため、UI が「実行中...」のまま原因不明になった。 | stream 失敗を top-level `turn.failed` / `error` だけで判定すると、SDK が item レベルで返す失敗を取りこぼし、「応答なし」に見えるハングを作る。さらに要約ログだけだと raw error の中身も落ちて調査性が下がる。 | SDK event adapter を書くときは success item だけでなく failure item の表現も先に列挙し、unknown item は最低でも raw payload をログへ出す。stream の終了条件は top-level event だけに依存せず、item レベルの `error`/`failed` も失敗へ昇格するテストを追加する。 |
| ChatGPT Authorization と API Key の両方を「取得したモデル一覧から選ぶ」UI に広げた際、既存 E2E が `.provider-actions button` の先頭や `input#custom-model-id` の存在に暗黙依存しており、UI は正しくても回帰テストが誤って壊れた。 | GUI E2E が DOM の位置や要素種別に依存すると、保存ボタンの追加や input→select 置換のような妥当な UI 改善で簡単に偽陽性になる。 | GUI E2E は「最初の button」「input である前提」のような脆い selector を避け、ID・ラベル・ボタン文言など意味論的に安定した要素を狙う。UI を input/select で切り替える可能性がある項目は helper 側で両対応にしておく。 |
| ChatGPT 認証の不調査で UI メッセージだけでは `auth_mode`・token 欠落・API key 混在のどれが原因か分からなかったため、設定画面に `auth.json` の直接診断表示を追加した。 | 認証不具合を「未認証です」の1行で止めると、`codex login` の未実行、`auth.json` の破損、`api_key` モード混入の切り分けに毎回コード読みやログ確認が必要になる。 | 外部 CLI が管理する認証ファイルを UI が参照する場合は、正常/異常の最終判定だけでなく、判定根拠となる mode・credential 有無・読込エラーをマスク済みデバッグ情報としてその場で見られるようにする。機密値そのものは出さず、存在有無だけを表示する。 |
| ChatGPT 認証フローを `codex login` 前提へ変えたあとも、`settings-modal` に旧「認証コード入力」分岐と重複 render helper が残っていたため、現行仕様の読み取りと保守が難しくなっていた。 | 認証方式の大きな切り替え時に旧 UI/handler を残すと、今は使われない `awaiting_code` 分岐や submit handler が「まだ必要そう」に見えて回帰修正を誘発する。重複した描画関数まで残ると、片方だけ直して UI 不整合を生みやすい。 | 認証や送信フローを別方式へ置き換えたら、動作確認後に旧入力 UI・旧 event handler・重複 helper を同一ターンで削除する。新方式を表す契約テストには「もう存在しない UI/handler」を `doesNotMatch` で明示し、死んだ分岐の復活を防ぐ。 |

## 2026-03-11

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| チャット送信時の `_saveCurrentSession()` を user メッセージ追加直後へ戻し、retry で履歴を巻き戻した直後と送信失敗時にも session snapshot を保存するよう修正。 | セッション永続化を「送信成功後だけ」に寄せると、初回送信中・失敗時・アプリ再起動前の会話が localStorage に残らず、履歴一覧や `conversationId` の継続性が壊れる。 | 会話状態を持つ UI では、永続化の起点を「レスポンス受信後」ではなく「ユーザー発話で状態が変わった直後」に置く。特に新規セッション生成や retry のように `conversationId` を必要とする導線では、送信前に snapshot を保存してから非同期処理を始める。 |

## 2026-03-08

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `npm start` だけでは scheduler binary 解決が `process.resourcesPath/bin` 側に寄ってしまい、開発中に `scheduler binary not found` で cron 機能が使えなかったため、開発用 binary を優先解決し、`start` で native build を先に実行するよう修正。 | Electron 開発起動では `process.resourcesPath !== process.cwd()` が常に成り立ちやすく、これをそのまま「配布環境」と見なすと、開発用 native binary が存在していても誤った場所を参照してしまう。さらに `npm start` が native build を含まないと、新規環境で binary 自体が未生成のまま起動して壊れる。 | Electron で native companion binary を使う機能は、環境判定を `resourcesPath` 差分だけに頼らず「開発用出力が存在するか」を先に見る。加えて、日常導線の起動コマンド（`npm start` など）には必要な native build を含め、追加の環境変数なしで最小動作する状態を標準にする。 |
| `add-cron-scheduler-tool` の OpenSpec proposal/design/specs/tasks を新規作成し、Rust 製 scheduler daemon・Pi custom tool・session 通知配送の責務分割を artifacts に明文化した。 | 「新しい機能」と「既存 runtime への組み込み」を1つの capability に混ぜると、spec が肥大化し、どこが新規要件でどこが既存変更か曖昧になりやすい。 | 非同期機能や外部 daemon を伴う change では、まず「ユーザー向け capability」と「既存基盤への delta requirement」を分離して proposal に書く。specs でも新規 capability spec と既存 capability delta spec を分け、tool責務と runtime責務を混同しない。 |
| `cron` tool 実装で、Renderer の会話 ID と Pi session ID を `session_bound` イベントで対応付け、scheduler 通知を `backendSessionId` 基準で会話へ戻すようにした。 | UI 独自 session ID と SDK の session ID を同一視すると、バックグラウンド通知の配送先が決まらず、別会話へ誤配信または不達になりやすい。 | バックグラウンドイベントや外部 daemon が session を参照する機能では、「UI の会話ID」と「runtime の sessionID」を最初に分離して考える。必要なら bind イベントやマッピングを追加し、保存層と実行層の識別子を混同しない。 |
| Main 起動時に ESM 依存の `@mariozechner/pi-ai` を CommonJS から静的 import して Electron 起動不能になったため、`cron-tool` を dynamic import 化した。 | Node/Electron Main が CJS 出力のまま ESM パッケージを静的 import すると、TypeScript build は通っても実起動で `ERR_REQUIRE_ESM` が出て初めて壊れる。 | Electron Main から外部 ESM パッケージを追加するときは、`tsc` 成功だけで安心せず実際にアプリを起動する。CJS 出力のままなら dynamic import ラッパーで読めるかを実装時点で確認する。 |
| `scheduler-daemon` の native build を再開し、`tokio` の `io-std` feature 追加、one-shot 登録の `Duration` 化、DB 復元時のエラー型整理、ジョブ解除キー修正を入れて release build と実バイナリ発火確認まで完了した。 | TypeScript/Electron 側が通っていても、native daemon を同時導入した変更では Rust 側の feature 不足や crate API 差分が最後に残りがちで、実機ビルドまで回さないと未完成のまま見逃しやすい。 | Native バイナリを追加した change では、完了判定前に `cargo check` と本番相当の build script を必ず両方実行する。さらに最小スモークテストで「起動できる」「コマンド応答できる」「イベント発火する」を 1 回確認してから締める。 |
| `cron` tool の引数生成失敗に対し、高水準 operation（`set_timer`, `set_reminder_at`, `set_daily_reminder`）を追加し、AI が cron 式や RFC3339 を直接組み立てなくても登録できるよう整理した。 | LLM に自由度の高い日時書式を直接組み立てさせると、tool schema が正しくても引数生成段階で失敗しやすく、ツール未実行のまま終わる。 | 自然言語から時刻指定を受ける custom tool では、高頻度ケースを高水準 operation に切り出し、複雑ケースだけ低水準 API を残す。AI に書式化させる項目は最小化し、正規化は tool 実装側に寄せる。 |
| scheduler 通知に optional な `followUpInstruction` を追加し、通知表示の直後に同一会話へ background prompt を投げて AI が後続処理を続けられるようにした。 | Main だけで follow-up を完結させようとすると、`conversationId` は Renderer 側セッション管理にしかなく、`backendSessionId` だけでは UI への書き戻し先と follow-up 表示順序を維持しにくい。 | scheduler 由来の follow-up で UI 会話への追記順序が重要な場合は、Renderer が持つ `conversationId` と `backendSessionId` の対応を使う。発火イベントは必要最小限の payload を Main から送り、follow-up 実行の起点は通知を書き込む側に寄せる。 |

## 2026-03-07

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| GitHub repo root ソースの更新確認で `latestVersion` を取得できるよう、remote `SKILL.md` の `metadata.version` を読み、raw 取得不可時は shallow clone でフォールバックするよう修正。 | repo URL の更新判定を commit SHA 比較だけで済ませると `latestVersion` が常に `null` になり、UI が「取得失敗」を表示してしまう。さらに GitHub raw/codeload が使えない repo では追加フォールバックが必要だった。 | repo ソース更新では「更新有無（SHA）」と「表示用バージョン」を別問題として扱う。表示用 version は remote `SKILL.md` から取り、HTTP raw が使えないケースに備えて Git 経路フォールバックも持たせる。 |
| アップデート確認テーブルを「更新が必要なスキルだけ」表示するよう修正し、空状態文言を「アップデートが必要なスキルはありません。」へ変更。 | `最新` の項目まで一覧に残すと、ユーザーは「何をすべきか」を即座に判断しづらく、更新UIの行動導線が弱くなる。 | アクション一覧UIは「対応が必要なものだけ」を基本にし、対象ゼロ時は空状態メッセージで明示する。情報一覧と作業一覧を同じ表に混在させない。 |
| ローカルソース更新チェックで `installedVersion/latestVersion` を `SKILL.md metadata.version` から埋め、更新ボタンは ZIP 更新経路ではなく `installSkillFromSource` を使うよう修正。 | ローカルパス導入なのに更新ボタンが `installSkill(url)`（ZIP/HTTP前提）を叩いており、表示も `record.installedVersion` 依存で `不明/取得失敗` のままになっていた。 | 更新UIは「判定経路」と「更新実行経路」を一致させる。ローカルソース判定なら表示値も更新動作も source ベースに統一し、HTTP/ZIP 前提の API を流用しない。 |
| スキル一覧のバージョン表示で、`.skill-source.json` の `installedVersion` が無い場合に `SKILL.md` frontmatter の `metadata.version` をフォールバック表示するよう修正。 | ローカルパス導入や手動配置のスキルでは `installedVersion` が空のことがあり、一覧が常に「不明」になって `SKILL.md` 上の明示バージョンを活用できていなかった。 | 一覧表示の主要属性（version など）は単一ソース依存にせず、永続メタデータ→`SKILL.md` の順でフォールバックする。frontmatter の慣用構造（`metadata.version`）は回帰テストで固定する。 |
| Agent Skills 一覧にバージョン列を追加し、`listSkillsWithSource` で `.skill-source.json` の `installedVersion` を返すよう修正。 | 更新確認テーブルには `installedVersion` があるのに、インストール済み一覧には同情報がなく、ユーザーが「何を入れているか」を一覧だけで把握できなかった。 | 一覧UIと詳細UIで同じ基礎属性（名前/種別/バージョン）は揃える。メタデータを持つ項目は表示用途ごとに再取得せず、一覧取得時点で必要属性を返す設計にする。 |
| `checkSkillUpdates` が `~/.pi/agent/skills` 配下の symlink スキルを無視していたため、更新確認結果が空になる不具合を修正（symlink→実体ディレクトリも対象化）。 | `readdir` の `Dirent.isDirectory()` だけで判定すると、`skills` が symlink 配置する運用で対象が 0 件になり、更新チェック機能が実質無効化される。 | スキル一覧/更新確認のようなディレクトリ走査は、実ディレクトリだけでなく symlink→directory を必ず許可する。`isDirectory` 判定を使う処理には symlink 回帰テストをセットで追加する。 |
| `installSkillFromSource` の全経路で `.skill-source.json` を常時作成し、ローカルパス導入時は source 側 `SKILL.md` の `mtime`（`sourceSkillMtime`）を保存して更新判定できるよう修正。 | URL 経路だけ metadata を持つ設計だと、ローカル導入は更新確認対象外になり、UI 上で「更新あり/なし」を一貫表示できなかった。 | スキル導入の副作用メタデータは導入経路（http/local/file）で分岐させず必ず生成する。更新判定キーは経路ごとに明示し（release/tag, commit, mtime 等）、`checkSkillUpdates` に対応分岐とテストを必ず同時追加する。 |
| repo URL の `commitSha` 取得を GitHub API 単独から `git ls-remote --symref <url> HEAD` 優先 + API フォールバックへ修正し、API 404（private/非公開条件）でも SHA 保存できるよう改善。 | `api.github.com/repos/<owner>/<repo>` への unauthenticated 取得は、private repo や可視性条件で 404 になり得るため、API 前提だと `commitSha` が常に `null` になるケースがあった。 | GitHub repo URL から更新識別子を取る実装は API 単独に依存せず、`git ls-remote` のような Git プロトコル経路を第一候補にして API は補助経路として扱う。 |
| `https://github.com/<owner>/<repo>` のリポジトリURLでスキル導入した際、`.skill-source.json` に `commitSha` が入らず更新判定が弱い問題を修正し、default branch の最新SHAを取得して保存・比較する処理を追加。 | release/archive URL 専用の解析ロジックだけに依存していたため、repo root URL では `installedVersion/commitSha` が空のままになり、`checkSkillUpdates` が実質 `none` 判定に寄っていた。 | ソースURLの正規化は「release URL」「archive URL」「repository root URL」を分けて扱い、更新判定に必要な識別子（tag/branch/SHA）のどれを保存するかを経路ごとに明示してテストする。 |
| `skills` CLI 経由（`installSkillFromSource`）で URL インストールした user skill に `.skill-source.json` が残らない問題を修正し、install 前後の `skills list` 差分から対象スキルへ source metadata を補完する処理を追加。 | `installSkillFromUrl` には metadata 保存がある一方、UI の通常導線が使う `installSkillFromSource` には同等保存がなく、更新チェック情報が欠落した。 | 同一機能の複数導線（`source`/`url`）があるときは、永続化副作用（例: `.skill-source.json`）を経路間で必ず突合し、片側だけに存在する処理がないかを実装レビュー項目にする。 |
| アイコン縮小時に外枠だけでなく「縮小後の内側画像」にも角丸マスクを適用し、白背景の内側角が残る問題を解消。 | inset で画像を小さくしただけだと、外側が透明でも内側画像の角（白背景）が四角く見える。 | 縮小 + 角丸を併用する場合は「外枠マスク」ではなく「実際に描画する内側矩形」を基準にマスクを当てる。 |
| Dock/Tray アイコンの見た目サイズを少し下げるため、角丸マスク維持のまま内側 inset（Dock 8%、Tray 5%）を追加。 | 形状（角丸）だけ調整しても、絵柄が枠いっぱいだと他アプリアイコンより大きく見える。 | アイコン調整は「形状」と「見た目占有率（inset比率）」を分けて調整し、1回で両方を触らずに段階的に詰める。 |
| Dock アイコンの丸みが強すぎたため、円形マスクから角丸四角マスク（corner radius 20%）へ調整。 | 透過対策を急いで円マスク固定にすると、意図以上に「丸いバッジ」になりブランド見た目とずれやすい。 | アイコン形状補正は一発で固定せず、`円 / 角丸四角` を比較してスクショ確認し、まず角丸四角をデフォルト候補にする。 |
| `mascot.png`（アルファなし）をそのまま Dock/Tray アイコンに使って角が目立つ問題に対し、アイコン生成時に円形マスクで角を透明化。 | 元画像の `hasAlpha: no` を確認せずに採用すると、Dock で背景色ごと四角く表示される。 | 画像をアプリアイコンへ採用する前に `hasAlpha` を確認し、アルファなし素材は生成時にマスク処理（円/角丸）か透過化した専用アセットを必ず通す。 |
| macOS で Electron がデフォルトアイコン表示になる問題に対し、`app.dock.setIcon` で `mascot.png` 由来アイコンを起動時に明示適用。 | `BrowserWindow` の `icon` 指定だけでは macOS の Dock アイコンは変わらず、見た目上「修正できていない」状態に見える。 | アイコン修正時は OS ごとの差分を前提にし、macOS は `app.dock.setIcon`、Windows/Linux は `BrowserWindow.icon`、Tray は `Tray.setImage` の3経路を個別に確認する。 |
| マスコット参照を `mascot.svg` から `mascot.png` に統一し、`main` 側でウィンドウ/トレイ/バッジ用にサイズ別アイコンを生成する実装へ変更。 | Renderer と Main でアイコン資産の扱いが分離しており、表示資産変更時に「片側だけ更新される」不整合が起きやすかった。 | アイコン資産を変更する時は「Renderer 表示用参照」「BrowserWindow アイコン」「Tray/Badge アイコン」の3経路を同時チェックし、単一ソース（今回なら `mascot.png`）からサイズ派生する構成を優先する。 |
| Agent Skills の user skill 削除に軽量な確認ダイアログ（`confirm`）を追加。 | 破壊的操作（削除）がワンクリック即実行だと、誤操作時に復旧不能な削除を起こしやすい。 | UI で破壊的操作を追加・変更するときは、最低限の確認導線（`confirm` も可）を必須チェック項目にし、確認なしで即実行しない。 |
| Skill 管理の現状調査を行い、`install` は `skills` 経由だが `list/remove` はファイル探索/直接削除である差分を設計書へ明文化。 | 追加経路と管理経路の責務が揃っていない状態を仕様で明示しないと、実装レビュー時に「意図した暫定か不具合か」を判定しづらい。 | 外部ライブラリを管理ソースに採用する機能では、`create/read/delete` の各操作が同じ管理境界に乗っているかを設計レビューの必須チェック項目にする。 |
| `skills:list` の IPC 戻り値を `{ ok, skills/error }` 契約に統一し、一覧失敗・削除失敗を Settings のステータス表示へ伝播するよう修正。 | 旧実装は一覧が生配列返却で失敗経路を表現できず、I/O 異常時に UI 側で原因を利用者へ示せなかった。 | IPC を追加/変更する際は「成功系と失敗系が同じ契約形（`ok` discriminated union）で表現されているか」を事前チェックし、Renderer 側に失敗文言の表示先があることを同時に確認する。 |
| スキル install/uninstall 後に `AgentRuntime` のセッション破棄＋スキル一覧再同期を追加し、再起動不要で次回送信から反映されるよう修正。 | 以前はスキル導入に成功しても Main 側のセッション再利用により新スキルが即時反映されず、UI 文言（再起動必要）で吸収していた。 | スキルの追加/削除系 IPC を変更するときは、ファイル操作完了だけでなく「ランタイムのキャッシュ（セッション・スキル集合）を同期しているか」を実装レビュー項目に必ず含める。 |
| `skills add` が作るシンボリックリンク型スキル（`~/.pi/agent/skills` 内）を discovery で辿るよう修正。 | 探索ロジックが実ディレクトリのみ対象だったため、`find-skills` のような symlink ベーススキルが起動時に見えず、インストール済みでも利用不可に見えた。 | スキル探索を変更するときは、実ディレクトリだけでなく「symlink ディレクトリ」「循環リンク耐性（realpath 重複回避）」を必ずテストケースに含める。 |
| スキルインストール実行を外部 `node` コマンド依存から `process.execPath` 実行へ変更し、Electron 同梱ランタイムで `skills` CLI を起動するよう修正。 | 配布先に Node.js がないと `node skills/bin/cli.mjs` が失敗し、UI からのスキル導入が機能しない。 | デスクトップ配布を前提とする subprocess 実行は、システムコマンド名（`node` / `npx`）を前提にせず、同梱ランタイム（`process.execPath` + 必要時 `ELECTRON_RUN_AS_NODE`）で起動する。 |
| `skills` CLI パス解決を `process.cwd()/node_modules` 固定から `createRequire().resolve("skills/bin/cli.mjs")` 優先へ変更。 | 配布時に起動ディレクトリが変わると `cwd` 基準の相対解決が壊れ、同梱済みでも `skills` を見つけられない可能性がある。 | 配布物内依存の実行ファイルは `cwd` 前提を避け、モジュール解決（`require.resolve`）を第一候補にして実行パスの環境依存を減らす。 |
| `list/remove` をデフォルト user skills 領域（`~/.pi/agent/skills`）では `skills` CLI を正として扱う実装へ変更。 | install だけ CLI 経由で list/remove が FS 直操作だと、管理境界が分離して表示・削除結果の不整合が起きやすい。 | 外部管理ツールを採用する機能では、デフォルトの本番管理領域に対する `create/read/delete` を同一ツール境界に揃える。テスト用の非デフォルト領域は明示的にローカルFS経路を残して回帰を防ぐ。 |
| `extend-skill-management-list-and-delete-via-skills-library` の delta spec を main specs へ手動同期（`agent-skills` 更新 + `skills-library-list-and-remove` 新規）。 | `openspec sync` という独立サブコマンドがないCLIで誤コマンドを試すと、同期完了判定が曖昧になりやすい。 | OpenSpec の同期作業では先に `openspec --help` で利用可能コマンドを確認し、delta→main の反映後は対象 spec 名を直接 `openspec validate <spec-name>` で検証して完了判定する。 |
| Provider 設定の `activeProvider` を `claude` から `oauth` に整理し、保存入力の許容値から `claude` を除外。 | 内部識別子に provider 固有名が残ると、「Anthropic 固定」と誤解されやすく、`oauthProvider` との役割分担が見えにくい。 | 設定キーの値は実際の責務を表す名称（`oauth` など）を使い、表示名・認証先（`oauthProvider`）・実行モード（`activeProvider`）を明確に分離する。 |
| Settings の Agent Skills 文言更新時に `https://skills.sh` 参照リンクが消えていたため、外部ブラウザ起動リンクとして復元。 | UI 文言の整理時に外部参照リンクを落とすと、利用者の導線（スキル探索先）が見えなくなる。 | 文言リファクタ後は「機能導線リンク（docs/外部サイト）」の存在をチェックリスト化し、削除・非表示の意図がない限り保持する。 |

## 2026-03-06

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| スキルインストールを subprocess 実行から `skills` ライブラリ API（`runAdd`）直接呼び出しへ変更。 | CLI コマンド実行に依存すると、実行環境差分やコマンド解決に影響されやすく、期待した「ライブラリ経由の同一挙動」から外れやすい。 | `skills` 連携は可能な限りライブラリ API を優先し、やむを得ず CLI を使う場合は理由（API不足/互換性）を明記する。加えて API 呼び出しで `process.exit` を使う実装にはガードを入れてホストプロセス終了を防ぐ。 |
| GUI 検証の運用を「手動確認先行、E2E 最後のリグレッション確認」に統一。 | E2E を途中で回すと、未完了の GUI 変更に引きずられて失敗原因の切り分けが難しくなり、最終品質ゲートとしての意味が薄れる。 | GUI 変更タスクでは `TODO` に「① `/live-ui-manual-verification` で機能確認 → ② 全GUI変更完了 → ③ 最後に `npm run e2e:electron` でリグレッション確認」を固定し、③を完了報告の直前にのみ実行する。 |
| GUI 修正時の検証順序を見直し、`/live-ui-manual-verification` を `npm run e2e:electron` より先に実施する運用へ統一。 | 今回は GUI 変更後に E2E を先に回し、`/live-ui-manual-verification` を先行実施しなかったため、定めた検証順序に違反した。 | GUI 変更タスクでは検証開始時に「① `/live-ui-manual-verification` 実施 → ② `npm run e2e:electron` 実施」の順序を TODO に明記し、①の結果を確認するまで②を実行しない。 |
| `copilot/sub-pr-5` の2コミットを `main` にマージし、スキルインストールを ZIP 直指定経路から `skills` ライブラリ経由（`source` 指定）へ復旧。 | 現行実装では GitHub リポジトリ URL を `installSkillFromUrl` に渡すと、期待していた `skills add` 経路ではなく別経路で処理され、ユーザー期待（`skills` パッケージを使う）が満たされなかった。 | スキル導入仕様を変更する際は「UI入力（placeholder/説明文）→ IPC payload（`source`/`url`）→ Main 実行関数」の3層を同時に点検し、`https://github.com/<org>/<repo>` の代表入力で期待経路に入ることをコードレビュー時に必ず確認する。 |
| `settings-modal` マージ後に `Chat` タブ導線が消え、`Enterで送信` 設定に到達できない不具合を修正。 | 競合解消時に「main 由来の `providers/chat` 導線」と「作業ブランチ由来の `providers/skills` 導線」を片側優先で統合し、機能が部分的に脱落した。 | UI マージ競合では「画面遷移導線（メニュー項目）」「対応する描画分岐」「保存処理への到達性」をセットで突合し、統合後に実画面で全導線を最低1回ずつ操作確認してから完了にする。 |
| Codex skills の保存先変更で install 先だけ見直し、`config.toml` の repo skill 無効化ロジックや E2E 清掃パスを同時更新しないと `.agents/skills` が見えなくなる不整合が起きると気づいた。 | ストレージルート変更は「保存」「一覧」「削除」「無効化設定」「検証スクリプト」が別々の箇所に散っていて、片側だけ直すと仕様準拠でも実動作が壊れる。 | skill 保存先を変更するときは、同一ターンで `install/list/remove/config sync/docs/tests/e2e scripts` を grep で棚卸しし、Codex 実際の探索場所と衝突する無効化処理が残っていないか確認する。 |
| `skills list` の出力パスを `path.resolve()` だけで比較し、Windows の `~\...` 表記をホーム展開しなかったため、実在する workspace skill が一覧フィルタで落ちた。 | CLI 出力の見た目が相対/ホーム省略表記でも、アプリ側がそのまま絶対パス比較に使うと Windows だけ再現する非表示バグになる。 | 外部 CLI の path 出力をフィルタ条件に使うときは、`~` 展開と OS 別区切り文字正規化を先に行ってから比較し、Windows 形式のサンプルを必ずテストへ入れる。 |
| OpenSpec の `spec.md` を差し替える際、保存先変更の内容だけに意識が寄って既存ドキュメント言語（日本語）を崩してしまった。 | 仕様の意味が合っていても、リポジトリ内の規約や読み手の前提と違う言語にするとレビュー負荷が増え、変更差分も追いづらくなる。 | 既存 spec を全面更新するときは、内容だけでなく「言語」「見出しトーン」「MUST/SHALL の書き方」が周辺 spec と揃っているかを提出前に見直す。 |
| サイドバー表示時にメッセージ領域がはみ出して隠れる不具合を修正（`.stage` 幅を `100vw` 基準から親コンテナ基準へ変更）。 | 中央カラム幅を `100vw` で計算すると、サイドバー開時に `main` より広いまま固定され、メッセージがクリップされる。 | サイドバーなど可変レイアウト配下の幅計算は viewport（`vw`）ではなく親要素基準（`100%`）を使い、開閉前後で「親幅・子幅・表示要素件数」を実測して確認する。 |
| チャット内 Markdown リンクのクリックを Renderer で捕捉し、Main IPC 経由で外部ブラウザを開くよう修正。 | Electron で `<a href>` をそのまま描画すると、リンククリック時にアプリ内 WebContents が遷移して会話画面が失われる。 | Markdown を HTML として描画する UI ではリンククリックを必ず `preventDefault` し、`shell.openExternal` を通す専用 IPC で外部ブラウザに委譲する。 |
| GUI 修正後の検証ルールに `live-ui-manual-verification` スキル利用を追記。 | GUI 変更時の検証手順が E2E 実行中心だと、設定画面操作などを含むライブ手動検証の必須性が運用で抜け落ちる。 | GUI 修正の完了条件には `npm run e2e:electron` 成功に加え、`live-ui-manual-verification` スキルで「起動→要求入力→回答確認→対象UI操作」の確認を必ず実施し、両方を満たして完了とする。 |
| `npm start` + `agent-browser` で「起動→要求入力→回答確認→UI操作」をライブ検証する手順を Agent Skill として保存。 | その場で成功した検証手順を都度アドホックに再構築すると、次回に同じ試行錯誤を繰り返しやすい。 | 再利用価値のある手動検証フローは、成功直後に `.github/skills/<name>/SKILL.md` へ標準手順・失敗時分岐・完了条件まで含めて即保存する。 |
| ライブ検証 Skill をリンク専用から、設定画面操作などを含む汎用画面操作に拡張。 | 具体例中心で書くと、別操作（モーダル開閉・入力保存）へ転用しづらい。 | Skill は「対象操作・観測点・期待結果」の抽象枠を先に定義し、リンククリックは例の1つとして配置する。 |
| 実行中 UI で「考え中...」が完了後も残り、最終回答が進行ラベルと本文で二重表示される不具合を修正。 | ストリーミング中の一時表示（`statusLines`/`pendingLabel`）を完了後にそのまま最終描画へ持ち越すと、過渡状態が確定表示に混入する。 | 進行表示の transient フィールドは `thinking_end` や pending 終了時に明示的に掃除し、最終表示では pending 中専用UI（例: `pendingLabel`）を描画しない条件を必ず入れる。 |
| ライブ検証で「回答は来ているのに待機が終わらない」「DevToolsタブへ誤接続」「Electron二重起動」が混在したケースを切り分け、手順を Skill へ反映。 | `count>0` 依存の待機判定 + `JSON.stringify` 返却は break 条件を壊しやすく、さらに誤タブ/二重起動が重なると原因が見えづらい。 | ライブ待機は常に `pending=false` を終了条件にし、`eval` はオブジェクト返却 + `--json` で観測する。加えて毎回 `tab list` で `Lilt-o` を選択し、`ps` で Electron が1プロセスであることを確認してから検証を進める。 |

## 2026-03-04

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `text_delta` LoopEvent を追加し、LLM テキストをインライン italic ラベルとしてツールブロック直前に表示する UI を実装。 | `agent-sdk.ts` の `text_delta` 送出コードを `if (hooks?.onLoopEvent)` ガード外に置くと TypeScript が `hooks` 未定義エラーを出す。 | `hooks?.onLoopEvent` を使う呼び出しは必ず null ガード内に記述し、ビルドでエラーがないことを確認してから完了とする。 |
| テストが `text_delta` イベントを含まない旧期待値で壊れた。 | 新しいイベント型を追加したとき、既存テストの `deepEqual` や `at(-1)` が新イベントを想定しておらず偽陰性になる。 | イベント型を追加したら `npm test` を走らせ、strict deepEqual を使うテストは全て新イベントを含む期待値に更新する。 |

## 2026-02-23

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `add-electron-agent-browser-e2e-gate` の design/specs/tasks を一括作成し、GUI 変更時 E2E 必須ルールをタスク化。 | proposal の Capability で `Modified` を指定すると、既存 spec 不在時に整合性が崩れる。 | 既存 `openspec/specs` の実体を確認し、存在しない capability は `Modified` ではなく `New Capabilities` として定義する。 |
| `agent-browser` を用いた Electron E2E（CDP接続）と `LILTO_E2E_MOCK` モードを実装し、GUI変更の完了条件を `AGENTS.md` に反映。 | Renderer TS をモジュール（`export {}`）として書くと、ブラウザ実行で `exports` 参照が混入し UI イベントが無反応になる不具合を見落とした。 | Browser で直接読む Renderer スクリプトは CommonJS 依存コードを出さない構成にし、GUI変更時は必ず E2E でイベント発火と状態遷移を確認する。 |
| E2E スクリプト配置を整理。 | E2E スクリプトを `test/` 配下に置くと `node --test` に自動収集され、通常テスト時間を不必要に増やす。 | 手動実行前提の E2E は `scripts/` に配置し、`npm run e2e:*` でのみ起動する。 |
| README のテスト詳細を整理し、人間向けは `docs/manual-test.md`、エージェント向けは `AGENTS.md` に集約。 | 利用者別の情報配置を分けずに README へ運用詳細を書きすぎると、責務が曖昧になり更新漏れを招く。 | README は概要と参照先に留め、実行手順は対象読者ごとの専用ドキュメントへ記載する。 |
| E2E でスクリーンショットを出力する運用を維持。 | テスト証跡画像を Git 管理に含めるとリポジトリが汚れやすい。 | `test/artifacts/` を `.gitignore` に追加し、スクリーンショットはローカル証跡としてのみ扱う。 |
| `.env` を元にテンプレートファイルを作成。 | ローカル固有パスを絶対パスで共有すると環境依存になる。 | 共有用は `.env.example` にプレースホルダ値を記載し、実値は `.env` のみに保持する。 |
| OpenSpec change を同期付きでアーカイブ。 | `openspec sync` のような独立コマンドは存在せず、誤コマンドで手戻りしやすい。 | 同期が必要なアーカイブは `openspec archive <change> -y` を使い、spec 更新と archive を一括実行する。 |
| `add-pi-sdk-main-process-agent` の proposal を日本語コンテキストに沿って作成。 | OpenSpec のテンプレート既定（英語）に引きずられると、プロジェクト規約の言語要件と成果物がずれる。 | artifact 作成前に `openspec/config.yaml` の `context` を確認し、言語・記述ルールを本文へ反映してから起草する。 |
| `openspec-ff-change` で `add-pi-sdk-main-process-agent` の design/specs/tasks を一括作成。 | specs を capability ごとに分割せず 1 ファイルに集約すると、proposal との対応関係が曖昧になり追跡性が落ちる。 | `proposal` の New Capabilities 1件につき `openspec/changes/<change>/specs/<capability>/spec.md` を必ず1ファイル作成し、`openspec status` で 4/4 完了を確認して終了する。 |
| `add-pi-sdk-main-process-agent` の OAuth 導線方針を design に確定。 | Open Questions を残したまま実装に進むと、UI と認証実装で分岐方針がずれて手戻りが起きる。 | 実装判断が固まった項目は Open Questions から削除し、Decisions に採用理由と代替案を明記してから tasks を進める。 |
| `add-pi-sdk-main-process-agent` を実装し、OAuth UI と Main 実行基盤を接続。 | Pi リポジトリ参照用パス（`PI_REPO_DIR`）を実行時依存として扱うと、配布アプリで動作不能になる。 | `PI_REPO_DIR` は API 調査専用とし、Electron 内包は npm 依存（`@mariozechner/pi-coding-agent` と `@mariozechner/pi-ai`）のみで成立させる。 |
| OAuth 開始ボタン押下時の ESM 読み込み失敗を修正。 | TypeScript の CommonJS 出力で `import()` が `require()` 化され、ESM only パッケージ（`@mariozechner/pi-ai`）を読み込めず認証が即失敗した。 | Electron Main が CommonJS の場合、ESM only 依存は `new Function(\"specifier\", \"return import(specifier)\")` 等で実行時 dynamic import を明示し、`ERR_REQUIRE_ESM` を回避する。 |
| OAuth 認証コード入力導線を常設化し、貼り付け文字列の抽出を強化。 | `code#state` だけを前提にすると、`Authentication Code ... Paste this into Claude Code:` を丸ごと貼った場合に入力失敗しやすい。 | 認証コード入力欄は常時表示し、入力値から `code#state` パターンを抽出して受理する実装にする。 |
| `add-pi-sdk-main-process-agent` を Sync 付きで archive。 | delta spec を反映せず archive すると、change 実装と main spec が乖離する。 | capability 追加を含む change は `openspec archive <change> -y` を使い、spec 同期と archive を同時に完了させる。 |
| 認証トークン保存ファイル `.lilt-auth.json` を Git 対象外に設定。 | OAuth トークンを含むローカル認証ファイルが untracked のままだと、誤って `git add .` で混入するリスクがある。 | 認証情報ファイルは実装追加と同時に `.gitignore` へ登録し、機密情報を VCS 管理から除外する。 |
| `build-renderer-chat-ui-and-ui-guidelines` の OpenSpec change を新規作成し、初回 artifact 指示まで確認。 | `openspec new change` 後に勢いで artifact を作り始めると、要件合意前に proposal 内容が固定化される。 | `openspec-new-change` 実行時は `status` と最初の `instructions` 表示で必ず停止し、ユーザー合意後に artifact 作成へ進む。 |
| `build-renderer-chat-ui-and-ui-guidelines` の proposal を作成。 | 既存 spec 名を確認せずに `Modified Capabilities` を書くと、後続の delta spec 生成時に整合が崩れる。 | proposal 作成前に `openspec/specs` を確認し、変更対象は実在する capability 名だけを `Modified Capabilities` に記載する。 |
| `build-renderer-chat-ui-and-ui-guidelines` の design/specs/tasks を一括作成。 | `applyRequires` を見ずに全 artifact を機械的に埋めると、実装着手に不要な作業まで抱えやすい。 | `openspec status --json` の `applyRequires` と各 artifact の依存関係を毎回確認し、実装準備が完了する最短順で artifact を作成する。 |
| `pi-web-ui-example` 実装を参照してポーティング対象/非対象を明文化。 | 方針を抽象表現だけで残すと、実装時に「どこまで流用するか」が人ごとに解釈分岐する。 | 方針更新時は参照元の具体ファイル単位で「ポーティングする / しない / Main 側移管」を分類して記載する。 |
| UI 方針ドキュメントの配置先を README から `docs/` 配下へ変更。 | 概要ドキュメント（README）に方針詳細を直接追記すると、目的の異なる情報が混在して可読性が下がる。 | README は概要と導線に限定し、詳細方針は `docs/` の専用文書へ分離して参照リンクだけを置く。 |
| `build-renderer-chat-ui-and-ui-guidelines` の apply 実装でチャット UI と E2E を更新。 | UI の表示形式を変更しても E2E の取得セレクタを更新しないと、正常動作でも検証が偽陰性になる。 | GUI の DOM 構造を変えたときは `npm run e2e:electron` 実行前に `scripts/e2e-*` のセレクタ依存を点検し、同一責務の検証点へ更新する。 |
| `web-ui/example` 参照で Renderer レイアウトを `Header / MessageList / Composer` 構成へ再調整。 | 既存 UI の一部だけ差し替えると、全体の情報密度が揃わず「example に寄せたつもりで別物」に見えやすい。 | `web-ui/example` へ寄せる時はレイアウトをコンポーネント単位（Header/MessageList/Composer）でまとめて移植し、個別要素の断片移植を避ける。 |
| `web-ui/example` にさらに寄せるため余白・配置を微調整。 | バブル幅やコンポーザー幅を可変にしすぎると、デスクトップ表示で視線移動が増えて「簡素さ」が失われる。 | チャット本文幅とコンポーザー幅は上限を揃えた固定レンジ（例: 約680-700px）にし、中央カラム構成を維持する。 |
| ユーザーバブルが左寄りになる表示崩れを修正。 | `msg-user` で `margin-right: auto` を残すと、会話レイアウト変更後にユーザー発話が左へ吸着する。 | ユーザー発話は `margin-left: auto` と `align-self: flex-end` をセットで指定し、右寄せを明示する。 |
| 認証UIを常設表示から Settings モーダルへ移行。 | 既存 `auth-*` 要素IDを変更すると、認証ロジックや E2E セレクタが連鎖的に壊れやすい。 | UI 移設時は `id` 契約を維持し、表示位置だけを変更してロジック/検証コードの影響範囲を最小化する。 |
| 初期案内メッセージ削除と右上ステータスの「完了」非表示要件を反映。 | UI文言変更時に E2E が旧ステータス（`完了`）依存のままだと、実装は正しくてもテストが失敗する。 | ステータス文言を変更したら `scripts/e2e-*` の期待文字列も同時更新し、表示仕様と検証仕様を一致させる。 |
| ヘッダー視認性向上のためアイコン/文字サイズを拡大し、タイトル名を変更。 | ヘッダー要素が小さすぎると設定導線（歯車）が見落とされやすく、機能に到達できない。 | 主要導線アイコンは十分なクリック領域（40px 目安）を確保し、ラベルは視認可能なサイズで表示する。 |
| `build-renderer-chat-ui-and-ui-guidelines` を sync 付きで archive。 | delta spec を同期せずに archive すると main specs と実装意図がずれる。 | delta spec を含む change の完了時は `openspec archive <change> -y` を使い、同期結果（create/update件数）を確認してから完了報告する。 |
| `add-providers-and-models-custom-provider` の OpenSpec change を新規作成し、初回 artifact 指示まで確認。 | change 作成時に `status` を確認せず次の artifact に進むと、依存関係を無視した順序で手戻りしやすい。 | `openspec new change` 実行後は必ず `openspec status --change <name>` で ready artifact を特定し、`openspec instructions <artifact> --change <name>` を取得して停止する。 |
| `add-providers-and-models-custom-provider` の artifacts（proposal/design/specs/tasks）を一括作成。 | `proposal` の Capabilities と `specs/` の実ファイル名がずれると、artifact 完了に見えても apply で整合崩れを起こす。 | `openspec-ff-change` では proposal で宣言した capability 名ごとに `specs/<capability>/spec.md` を必ず作成し、最後に `openspec status --change <name>` で `4/4` を確認する。 |
| `add-providers-and-models-custom-provider` の apply 実装で provider 設定永続化と実行分岐を追加。 | `async` の `try` 内で Promise を `return` のみすると reject が catch されず、標準化エラー経路のテストが壊れる。 | 例外を統一処理したい `async` 分岐では `return await` を使って同一 `try/catch` に乗せ、失敗時コード（`AGENT_EXECUTION_FAILED` など）の回帰テストを必ず走らせる。 |
| Custom Provider で「エージェント応答は空でした」が出る問題を修正。 | ストリーム抽出を `text_delta` のみに依存すると、`done` / `message_end` 主体の provider で実際の応答が回収できない。 | 出力組み立ては `text_delta` に加えて `text_end`・`done.message.content`・`message_end.message.content` をフォールバックで回収し、provider 差異を吸収する。 |
| Ollama (`127.0.0.1:11434`) 実通信で Custom Provider を確認。 | custom model の `provider` に表示名（`Ollama`）を使うと、`setRuntimeApiKey` の解決キーと一致せず `No API key found` になる。 | 実行時の provider ID は固定スラッグ（例: `custom-openai-completions`）を使い、表示名は `model.name` へ分離する。 |
| `migrate-ui-to-lit` の apply 検証で Electron E2E を実行し、Renderer が未描画になる不具合を修正。 | Vite が Renderer 用の decorator 設定を使わないままビルドされると、実行時に `Unsupported decorator location: field` でカスタム要素登録が失敗し、`lilt-app` が未定義のままになる。 | Lit + decorator 構成では `vite.config.ts` 側に `esbuild.tsconfigRaw.compilerOptions.experimentalDecorators/useDefineForClassFields` を明示し、GUI変更時は `npm run e2e:electron` でカスタム要素定義まで確認する。 |
| メッセージ表示の上下余白を調整。 | 会話バブルの `padding` とリスト `gap/padding` を同時に大きめ設定すると、1〜2行メッセージ中心の画面で間延びして見える。 | チャット UI の余白調整は `list (padding/gap)` と `bubble (padding/line-height)` をセットで小刻みに調整し、`npm run e2e:electron` の最新スクショで視覚確認してから確定する。 |
| メッセージバブル内の余白に見える空行を修正。 | `white-space: pre-wrap` で表示する要素にテンプレート改行を含めると、本文の前後に意図しない改行が描画される。 | `pre-wrap` 利用時は `${text}` を要素内でインライン配置し、テンプレート由来の先頭/末尾改行を混入させない。 |
| 余白と改行起因の見た目問題を切り分けて再調整。 | 原因未確定のまま spacing を先に触ると、正解修正（改行除去）後に不要な見た目変更が残る。 | 見た目不具合は DOM 文字列（改行混入）と CSS 余白を先に切り分け、根本原因修正後は一時的な見た目調整を必ず元に戻してから確定する。 |
| `migrate-ui-to-lit` を archive して main specs へ同期。 | 手動の `mv` だけで archive すると、delta spec の同期漏れで `openspec/specs` と実装履歴が乖離する。 | delta spec を含む change の完了時は `openspec archive <change> -y` を使い、同期対象 capability と適用件数（add/modify/remove）を出力で確認してから完了報告する。 |
| `agent-browser-skill` の proposal を過去コミット内容ベースで再作成。 | 既存 `openspec/specs` にない capability を `Modified Capabilities` に入れると、後続 specs との整合が崩れる。 | proposal 作成時は先に `openspec/specs` の実在名を確認し、未存在のものは `New Capabilities` として定義する。 |
| `openspec-ff-change` で `agent-browser-skill` の design/specs/tasks を一括作成。 | `proposal` の capability 種別（New/Modified）と specs の delta 種別（ADDED/MODIFIED）が不一致だと、archive 同期時に意図しない差分になる。 | specs 作成前に proposal の capability 区分を基準として delta 種別を合わせ、`openspec status --change <name>` で 4/4 完了まで確認する。 |
| `openspec-apply-change` で `agent-browser-skill` を実装し、skills/workspace 設定とテストを追加。 | Pi 設定ファイルを `~/.pi/settings.json` だけ更新すると、現行 SDK が参照する `~/.pi/agent/settings.json` に反映されず実行時にスキルが見えない。 | Pi 連携の設定更新は legacy と現行の両方（`~/.pi/settings.json` / `~/.pi/agent/settings.json`）を対象にし、テストで重複追加防止まで検証する。 |
| Agent Skills の live E2E（Mock なし）を Claude 認証前提に追加。 | live 検証を Custom Provider 前提にすると、環境依存（Ollama/モデル有無）で再現性が落ちる。 | Agent Skills の E2E は認証済み Claude を標準経路にし、`/skill:agent-browser` で実ブラウザ情報（例: Example Domain）取得を成功条件にする。 |
| `agent-browser-skill` を sync 付きで archive。 | archive 前に delta spec の同期有無を確認しないと、実装完了後も `openspec/specs` が未更新で基準仕様が遅延する。 | delta spec を含む change は `openspec archive <change> -y` を優先し、出力の create/modify 件数と archive 名を完了条件として確認する。 |
| `visualize-agent-loop-ui` の OpenSpec change を新規作成し、初回 artifact 指示まで確認。 | 変更名を即決すると、後で目的（調査+ポーティング）との粒度ずれが起きる可能性がある。 | `openspec new change` 前に要求文から「対象（pi-web-ui の pi-agent-core 連携）と目的（実行中ループ可視化）」を1行で固定し、その要約に一致する kebab-case 名を採用する。 |
| `visualize-agent-loop-ui` の artifacts（proposal/design/specs/tasks）を `openspec-ff-change` で一括作成。 | proposal で capability を先に固定せず進めると、specs ファイル名と Modified 対象が後半でずれやすい。 | `ff-change` 開始時に proposal の `New/Modified Capabilities` を確定し、その名前と同一パスで `specs/<capability>/spec.md` を先に空作成してから本文を埋める。 |
| `visualize-agent-loop-ui` の apply 実装で Main->Renderer ループイベント可視化を追加し、GUI E2E まで完了。 | preload から Main モジュール定数を参照すると、環境差異で `window.lilto` 初期化不全の切り分けが難しくなる。 | preload は依存を最小化し、IPC チャネル名はローカル定数で定義して bridge 初期化の単純性を優先する。 |
| 進行可視化を上部パネルからアシスタント返信内の逐次ログ表示へ変更し、live E2E で確認。 | 進行表示を別UI（上部パネル）に分離すると、ユーザーの会話文脈から離れて「作業過程が見えない」印象になる。 | 進行イベントは pending assistant メッセージ本文に追記し、最終回答時もログを残して「増えていく表示」を維持する。 |
| 進行ログを「開始＋詳細表示」に調整し、`ツール完了/実行完了` 行を削除。 | 進行イベントを対称的に全表示すると、ユーザーには完了通知が冗長でノイズになりやすい。 | 進行ログは `tool_execution_start` を主軸にし、開始時の引数要約（command/path など）を追記して情報密度を上げる。 |

## 2026-02-24

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `add-bundled-skill-creator-skill` の proposal を作成し、`skill-creator` 同梱とスキル化依頼時の優先選択方針を定義。 | 新規 capability 追加と既存 capability 変更の境界を曖昧にすると、後続の specs で requirement の責務が重複しやすい。 | proposal 作成時に「新規挙動は New Capabilities、既存 discovery の挙動拡張は Modified Capabilities」と責務を分離して記述する。 |
| スキル保存先を再検討し、組み込みとユーザー生成で分離する方針を proposal/policy に反映。 | `~/.pi/workspaces` は TTL クリーンアップ対象のため、再利用前提スキルを置くと消失リスクがある。 | 再利用資産はクリーンアップ対象外の永続ディレクトリ（`~/.pi/skills`）に保存し、組み込み資産は `<app data>/skills/bundled` と分離して管理する。 |
| `openspec-ff-change` で `add-bundled-skill-creator-skill` の design/specs/tasks を一括作成。 | Modified capability の spec で requirement 名が既存 spec と一致しないと、archive 同期時に意図した更新として扱われない。 | `## MODIFIED Requirements` を書く前に `openspec/specs/<capability>/spec.md` の `### Requirement:` 見出しを確認し、同一見出し名で全文更新する。 |
| `add-bundled-skill-creator-skill` の tasks に E2E 最終検証（事前クリーンアップ + 再現実行）を追加。 | テスト用スキル削除条件を曖昧にすると、`~/.pi/skills` 内の手作業スキルまで誤削除する事故が起きる。 | E2E 用スキルには固定マジックワード（`[[LILTO_SKILL_E2E_MAGIC]]`）を必ず埋め込み、削除処理はその文字列を検出したスキルに限定する。 |
| `openspec-apply-change` で `add-bundled-skill-creator-skill` を実装し、live E2E（取得→スキル化→再現）を完了。 | 組み込みスキルの同梱元を単一路径に固定すると、依存配置差異（node_modules/ローカル同梱）で起動時に欠落しやすい。 | 組み込みスキルは複数候補パスから解決し、見つからない場合はスキル名付きで明示エラーにして検知を早める。 |
| `skill-creator` を「ビルド時に最新取得・非Git管理」へ運用変更。 | 同梱スキルをリポジトリ管理すると更新頻度の高い upstream 差分でノイズが増え、最新版追従も手動化しやすい。 | upstream 追従が必要な同梱資産は `prebuild` で同期し、生成先ディレクトリを `.gitignore` で除外してソース管理対象を最小化する。 |
| `start-new-session-with-plus-button` の artifacts（proposal/design/specs/tasks）を `openspec-ff-change` で一括作成。 | 既存仕様にある Requirement 名を確認せずに `MODIFIED` を書くと、同期時に意図しない差分適用になりやすい。 | `specs` 作成前に `openspec/specs/<capability>/spec.md` の Requirement 見出しを確認し、変更は既存見出しに寄せて全文更新する。 |
| `start-new-session-with-plus-button` を apply 実装し、＋ボタンで新規セッション開始と GUI E2E を完了。 | E2E で非同期 UI 状態（送信中 disabled）を瞬間値で検証すると、モック応答が速い環境でフレークしやすい。 | 非同期状態の E2E 検証は時間依存の瞬間観測を避け、制御可能な状態（例: `isSending` の明示切替）で deterministic に確認する。 |

## 2026-02-25

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| OpenSpec CLI の導入と `fix-windows-compatibility` change 再作成準備。 | Windows PowerShell の実行ポリシーで `npm` / `openspec` の `.ps1` がブロックされ、CLI が未導入・未起動に見えて手順が停止した。 | Windows では CLI 初期確認時に `npm.cmd` / `npx.cmd` / `openspec.cmd` を優先し、`--version` 成功を確認してから OpenSpec フロー（`new change` → `status` → `instructions`）へ進む。 |
| `fix-windows-compatibility` で `/opsx:ff` を実行し、`proposal → design → specs → tasks` を依存順で一括作成。 | status の `ready` / `blocked` を都度再確認せずに進めると、依存未解決 artifact を先に作って整合が崩れやすい。 | `/opsx:ff` では artifact 作成ごとに `openspec status --change <name> --json` を再実行し、`applyRequires` が `done` になるまで「instructions取得→依存読込→作成」を固定ループで回す。 |
| `fix-windows-compatibility` の apply 実装で Windows `.cmd` 互換ユーティリティと検証フローを追加。 | Windows 対応をスクリプト個別分岐で増やすと、Main ランタイム・E2E・運用手順で実行コマンド規約が再び乖離しやすい。 | OS 互換は共通ユーティリティ（コマンド解決・引数/cwd正規化・実行ポリシーエラー判定）へ集約し、README/docs/AGENTS とテストを同一タイミングで更新して仕様と運用を同期する。 |
| OpenSpec 運用時に CLI コマンド未検出ケースを整理。 | `openspec` コマンドが見つからない状態で原因切り分けを続けると、実装タスクに着手できず作業が停滞する。 | `openspec --version`（Windows は `openspec.cmd --version`）で未検出なら無理に回避せず、`npm i -g @openspec/cli` でグローバルインストールしてからフローを再開する。 |
| `add-corporate-proxy-support` の OpenSpec change を新規作成し、初回 artifact 指示（proposal）まで取得。 | 受け入れ条件に「擬似Proxy必須環境での疎通確認」がある変更は、名前や初期スコープが曖昧だと後続 artifact で検証要件が抜け落ちやすい。 | `openspec new change` 前に完了条件を1行で固定し、それを含む change 名（例: proxy 必須動作）にしてから `status` と `instructions` 取得で停止する。 |
| `openspec-ff-change` で `add-corporate-proxy-support` の proposal/design/specs/tasks を一括作成。 | Modified capability の delta spec で既存 Requirement 見出しを変えると、archive 同期時に意図した更新として扱われない。 | `MODIFIED Requirements` を書くときは `openspec/specs/<capability>/spec.md` の見出し名を厳密一致で再利用し、作成後に `openspec status --change <name>` で `4/4` を確認する。 |
| `openspec-apply-change` で `add-corporate-proxy-support` を実装し、擬似 Proxy 必須 E2E（未設定失敗→設定成功）まで完了。 | Proxy 必須検証を既存 E2E に後付けすると、テスト環境準備（擬似外部API/擬似Proxy）と UI 操作の責務が混ざり、失敗原因の切り分けが遅れる。 | Proxy 系 E2E は先に `scripts` へ環境フィクスチャ（ターゲット/Proxy）を分離実装し、シナリオ側は「未設定失敗・設定成功」の観測に専念させる。 |
| `add-corporate-proxy-support` を同期付きで archive し、main specs へ反映。 | archive 前の同期確認を省くと、delta spec の更新内容（追加/変更件数）が把握できず、意図した仕様反映かを説明しづらい。 | `archive` 実行時は同期サマリ（`+/-/~` 件数と capability 別内訳）を必ず確認し、完了報告に「どの spec が何件更新されたか」を明記する。 |

## 2026-02-26

| 変更内容 | ミス/課題 | 再発防止ルール |
|---|---|---|
| `show-thinking-content` で `/opsx:ff` を実行し、`proposal → design → specs → tasks` を依存順に作成して apply-ready まで完了。 | `specs` を先に作り始めると、proposal の capability 名と spec パスがずれて後で修正が発生しやすい。 | `/opsx:ff` では proposal 完了後に capability 名を固定し、`specs/<capability>/spec.md` をその名前で作成してから本文を埋める。作成ごとに `openspec status --change <name> --json` を再確認する。 |
| `web-ui` の thinking / command 表示を参照し、lilt-ai の assistant 実行中表示を構造化（Thinking 折りたたみ + Command ブロック）した。 | 実行中ログを単純なプレーンテキスト連結で持つと、thinking とコマンド実行情報が混在して可読性が急落する。 | 実行中表示は `status / thinking / tools` を構造化データとして保持し、renderer でセクション分けして描画する。最終回答テキストとは表示層で分離する。 |
| Thinking のデフォルト開閉と長文表示を再調整し、デフォルト折りたたみ＋行数上限＋追加展開に統一。 | 長文を一括表示すると pending 時の視線移動が大きく、重要なコマンド進捗が埋もれやすい。 | 実行中の長文ブロックは「初期は閉じる」「先頭N行だけ表示」「残りは明示的に展開」の3段階で設計し、情報密度と可読性を両立する。 |
| Thinking ブロックの開閉状態をセッション中に保持し、再描画時も同じ展開状態を維持。 | `details` の状態をDOM任せにすると、ストリーミング更新で再レンダリングされた際に開閉が初期化されやすい。 | 開閉状態はコンポーネント内の状態（メッセージキー→open）で保持し、`.open` バインド＋`@toggle` で双方向同期する。新規セッション時は状態を明示的にクリアする。 |
| 実装後に OpenSpec artifacts を逆同期し、仕様と実装の乖離を解消。 | 実装追加（折りたたみ初期状態・行数プレビュー・開閉状態保持）を specs/tasks に反映しないと、後続レビューで「未実装/仕様外」に見える。 | 実装変更後は proposal/design/specs/tasks をまとめて見直し、挙動追加分を requirement と task 完了状態へ即時反映する。 |
| Suggestion 対応として、Thinking 開閉状態のキーを message index 依存から stable message ID 依存へ変更。 | index ベースの UI 状態キーは、メッセージ挿入/削除/並べ替え時に別メッセージへ誤適用されるリスクがある。 | UI 状態キーは配列位置ではなく永続識別子（message ID / request ID）を使い、表示再構成に強い設計にする。 |
| 安定キーをさらに requestId 優先へ拡張し、同一実行ターン単位で Thinking 状態を管理。 | message ID 単体だと将来のメッセージ再構成時に「同一実行ターン」の状態共有を表現しにくい。 | 実行起点の状態管理は requestId を第一キーにし、requestId 未設定時のみ message ID にフォールバックする。run_start 時に pending メッセージへ requestId を注入する。 |
| requestId 優先キー化を OpenSpec artifacts（proposal/design/specs/tasks）へ逆同期。 | 実装だけ更新して artifacts を据え置くと、verify/archive 時に「仕様と実装の説明」が一致しなくなる。 | requestId など設計上の重要変更は、実装完了直後に proposal・design・spec・tasksを同時更新し、要求・判断・実装ステップの3点を揃える。 |
| E2E mock 応答を単発エコーから「thinking + 複数コマンド進行 + 最終回答」へ更新し、unit/E2E テストを同期。 | モックが最終テキストのみだと、進行可視化 UI の回帰を検知できず、実運用との差分が見えにくい。 | モック設計時は最終応答だけでなく loop イベント（thinking/tool start-end）も含め、UI が期待する進行表示をテストで必ず検証する。 |
| mock loop event を即時連打した際の E2E フレークを解消。 | IPC イベントと `submitPrompt` 完了レスポンスの到達順が近すぎると、renderer 側で進行表示反映前に最終判定して偽陰性になりうる。 | mock で進行イベントを検証する場合は、短い間隔で逐次送出するか、E2E 側でイベント到達待ちを入れて順序依存を排除する。 |
| Proxy 設定を「URL入力」から「環境変数利用 + useProxy チェック」へ変更し、OFF で環境変数を無効化・ON で利用する挙動を実装。 | デフォルト値をモジュール読込時に固定すると、テストや実行時に変更した環境変数が既定値へ反映されず、仕様（env があれば ON）とずれる。 | 環境変数依存の既定値は定数初期化で固定せず、インスタンス生成時または正規化時に都度評価する。 |
| thinking が表示されないケースに対し、`thinking_end` の content を fallback として loop event 化。 | provider により `thinking_delta` が来ず `thinking_end` の content だけが届く経路を想定していないと、UI に本文が一切表示されない。 | thinking 表示は `thinking_delta` だけに依存せず、`thinking_end.content` を補完経路として扱い、イベント形式の差異を吸収する。 |
| proxy 関連 spec を `http/https/no_proxy` 前提から `networkProxy.useProxy` 前提へ更新。 | 実装が boolean トグルへ移行した後に spec が旧入力項目のままだと、レビュー時に仕様/実装不一致として誤検知される。 | proxy モデル変更時は runtime/UI/E2E の spec を同時更新し、条件（ON/OFF）と設定キー名を実装と一致させる。 |
| `expand-oauthprovider-config-options` の OpenSpec change を新規作成し、初回 artifact（proposal）指示まで取得。 | OAuth provider 候補が複数ある要件で change 名を曖昧にすると、proposal 以降で対象範囲（許可値追加かUI改善か）がぶれやすい。 | `/opsx:new` 開始時に「対象設定（OAuthProvider）」「期待する許可値追加」を1行で固定し、目的が伝わる kebab-case 名で作成して `status` と `instructions` 表示で停止する。 |
| `openspec-ff-change` で `expand-oauthprovider-config-options` の proposal/design/specs/tasks を一括作成。 | Modified capability の delta spec で既存 Requirement 本文を省略すると、archive 時に仕様詳細が欠落して意図しない差分になる。 | `## MODIFIED Requirements` では既存 `### Requirement:` ごとに全文（説明＋全 Scenario）をコピーして更新し、作成後に `openspec status --change <name>` で `4/4` を確認する。 |
| `openspec-apply-change` で `expand-oauthprovider-config-options` を実装し、OAuth provider 選択肢5種・保存復元・E2E検証まで完了。 | GUI 検証を `npm run e2e:electron` のみに依存すると、`prebuild` の外部取得失敗（GitHub 403）で本体E2Eに到達できない場合がある。 | GUI変更時はまず `npm run e2e:electron` を試行し、外部依存で阻害された場合は `npx tsc -p tsconfig.json && npx vite build && node scripts/e2e-electron-agent-browser.js` で本体E2Eを実行し、`test/artifacts/electron-e2e.png` 生成を確認する。 |
| sync script を API から git 取得へ変更。 | GitHub API rate limit 403 で `prebuild` が停止した。 | 起動必須の取得は API より `git clone --sparse` を優先し、起動不能リスクを下げる。 |
| `migrate-agent-runtime-to-openai-codex-sdk` の archive で spec 同期を行った。 | delta spec の `MODIFIED Requirement` 見出しが main spec の既存見出しと一致しないと、`openspec archive` の自動同期は途中で abort する。 | archive 前に `MODIFIED Requirements` の見出しが main spec の対応 Requirement 名と一致するかを確認する。ずれている場合は先に main spec を手動同期し、`openspec validate <spec-name>` 後に `openspec archive --skip-specs` で閉じる。 |
| 設定画面の OAuth セクション文言を Claude 固有表現から provider 汎用表現へ修正。 | provider 対応を実装しても UI 文言に Claude 固有ラベルが残ると、機能実態と表示が不一致になり誤解を招く。 | provider 拡張時は UI 文言レビューで「特定provider名が残っていないか」をチェックし、セクション見出し・ボタン文言・補助説明を同時更新する。 |
| メイン画面の未準備ステータス文言を「プロバイダー設定が必要」へ統一。 | provider 対応後にステータスメッセージが provider 固有名を含むままだと、UX 文言と設定モデルがずれる。 | provider 複数対応時の状態文言は特定サービス名を避け、設定アクションを示す汎用表現（例: プロバイダー設定が必要）へ統一する。 |
| OAuth Provider を切り替えても認証ボタンで Claude サイトへ遷移する不具合を修正。 | OAuth Provider 選択値を UI ローカル状態に保持しただけで認証開始すると、保存済み設定（既定 anthropic）が使われ続ける。 | 設定依存のアクション（OAuth 開始）では、実行直前に対象設定を永続化してから処理を呼び出し、UI状態と実行時設定の乖離を防ぐ。 |
| OpenAI Codex / Gemini CLI 選択時の空応答を修正し、agent 実行ログを拡充。 | OAuth provider を切り替えても session 作成時の provider/model 解決を既定 anthropic に任せると、認証先と実行モデルがずれて空応答や誤動作を招く。 | OAuth provider ベースで実行する処理は、API key 注入先だけでなく利用モデルも同じ provider に固定し、console へ provider/model/event 単位の進行ログを残して調査可能性を確保する。 |
## 2026-03-22 (addendum)

| Mistake/Context | Why it mattered | Rule to repeat |
|---|---|---|
| I added the Windows dictation path and checked helper availability before checking whether the platform itself was supported. | That made unsupported platforms like Linux return `SERVICE_UNAVAILABLE` instead of `UNSUPPORTED_PLATFORM`, which weakens tests and user-facing error semantics. | For every new OS branch: decide `supported vs unsupported` first, then check helper/dependency availability, then run the platform-specific implementation. Do not collapse unsupported and unavailable into the same guard. |
| I reused the browser capture sample rate as-is for Windows speech recognition. | `System.Speech` is much more sensitive to input format than the macOS path, so feeding arbitrary browser sample rates degrades recognition quality even when the pipeline is otherwise correct. | When adding speech features across platforms, normalize captured audio to the recognizer-friendly format first. For Windows `System.Speech`, prefer mono 16-bit PCM at `16kHz` unless there is a verified reason not to. |
| I initially tried to improve Windows dictation by tuning the old `System.Speech` file-based path instead of switching the engine. | Once the recognizer itself is the limiting factor, input cleanup only buys small gains and can waste time while the user still gets poor results. | For speech-quality bugs, separate "pipeline bug" from "engine quality ceiling" early. If the ceiling is the issue, switch to the better native engine before spending more time on preprocessing. |
| I wrote a PowerShell helper script with non-ASCII status strings and it became unreadable enough to break parsing/execution in this environment. | Utility scripts fail in frustrating ways when shell encoding and file encoding assumptions do not match, especially on Windows PowerShell. | Default new automation/install scripts to ASCII-only messages unless Unicode is required and already proven safe in that script path. |
| I treated “C++ Build Tools installed” as equivalent to “all Rust MSVC targets are buildable” on Windows ARM. | Windows on ARM needs target-matching MSVC toolchains and libraries, so having x64/x86 tools does not prove ARM64 Rust native builds will link. | On Windows native builds, verify the exact target toolchain artifacts you need (`bin/.../link.exe` and `lib/<arch>/vcruntime.lib`) before assuming the environment is ready. |
| I added an x64 fallback path for Windows ARM without first standardizing where the built binaries live. | Manual Cargo builds can succeed while the app still fails at runtime if development lookup and packaging still point at the old target-specific paths. | When native builds may emit different target layouts, always copy the final executable into a stable `bin/` directory and make runtime and packaging resolve that path first. |
| I let a Windows speech privacy prerequisite surface as a raw system exception string. | The feature was technically working, but the user still hit a dead end because the app did not explain which Windows setting blocked speech recognition. | For OS-gated features, map known platform error strings to actionable product messages that name the exact Settings page or prerequisite the user needs to enable. |
| I shipped Windows dictation on top of one-shot recognition even though the UI was press-and-hold and users naturally dictated longer phrases. | A push-to-talk UX implies explicit start/stop control, and one-shot recognition will often finalize too early on silence or segmentation. | When a speech feature uses press-to-start and release-to-finish semantics, prefer continuous recognition and send an explicit stop signal instead of relying on one-shot recognition to guess the utterance boundary. |
| I added new native build outputs without immediately teaching Git which paths were generated artifacts. | Fresh helper binaries and target directories created noisy status output and made it harder to see the real source changes that mattered. | Whenever a task introduces a new build output directory, update `.gitignore` in the same turn so generated artifacts never linger as accidental untracked changes. |
| prebuild �� Electron �X�N���v�g��N�����鎞�� `ELECTRON_RUN_AS_NODE` ������p���A`require("electron").app` �� `undefined` �ɂȂ��� `app.whenReady()` �������� | `prepare-build-assets.js` �� `execFileSync(electronPath, ...)` �Őe���ϐ�����̂܂ܓn���Ă��� | Electron �{�̂�g���q�v���Z�X��N������O�� `env` �𕡐����� `ELECTRON_RUN_AS_NODE` ��폜���ēn���BElectron ���s�X�N���v�g�ł� `app` API ��g���O����� |

## 2026-05-03 taskbar icon correction

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Fixed Windows icon sizing after repeatedly targeting tray/dock-like paths. | The user meant the Windows taskbar app icon. The relevant paths are BrowserWindow resolveWindowIcon and build/icon.png, not the tray icon. Rounded transparent corners also make the white background appear smaller in the taskbar. | For Windows taskbar icon bugs, inspect resolveWindowIcon and build icon assets first. Use a full-canvas opaque background when the user expects the background to fill the icon, and only touch tray code when the user explicitly says tray. |

## 2026-05-03 taskbar tray distinction addendum

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Restored task tray icon after making it face-only while tuning taskbar icon size. | The taskbar and task tray need different icon treatments: taskbar can use full-canvas opaque assets, but tray should preserve the original winged mascot silhouette. | Never reuse taskbar icon simplification for tray. Keep tray icons on the original silhouette unless the user explicitly asks for a simplified tray glyph. |

## 2026-05-03 agent skills install path correction

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Fixed folder-based Agent Skills installs so the skills CLI runs with the app-managed workspace directory instead of the packaged executable working directory. | Packaged Windows runs can have `process.cwd()` under AppData Local / install location, so omitting `projectRoot` made `.agents/skills` appear beside the binary instead of in the Roaming/settings-backed workspace. | Any IPC path that shells out to `skills` must pass the resolved `workspaceDir` explicitly. Do not let install/list/remove operations fall back to `process.cwd()` in packaged Electron. |

## 2026-05-03 Windows userData Local path correction

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Moved Lilt-o's Windows Electron `userData` root from Electron's default Roaming path to `%LOCALAPPDATA%\\Lilt-o`, and added a first-run copy from legacy Roaming directories when the new Local directory does not exist. | Electron's default Windows `userData` path follows Roaming and may use the package-name casing, while this app's install location and expected app-owned data both belong under Local with product casing. Changing only call sites that use `app.getPath("userData")` would miss services that already correctly share that root. | For Electron storage-root changes, set `app.setPath("userData", ...)` before any service reads `app.getPath("userData")`. Keep the root decision in one small module, preserve product-name casing explicitly, and include a non-destructive migration from legacy roots when existing user state may be present. |

## 2026-05-03 windows transparent icon addendum

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Changed Windows app/installer icons back to transparent background while leaving Mac runtime icon behavior unchanged. | Windows taskbar/installer icon requirements can differ from macOS Dock expectations; forcing white backgrounds into Windows .ico assets was not desired. | Keep Windows .ico and BrowserWindow icons transparent unless explicitly requested otherwise. Preserve macOS icon behavior separately, and do not use one platform icon treatment as a blanket rule for all packages. |

## 2026-05-04 agent skills update check correction

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Moved the Agent Skills update check button next to the installed-skills refresh button, added startup update detection, and taught folder-sourced skills to detect version changes as well as `SKILL.md` mtime changes. | The original UI separated update checks into a described section, and local-folder updates could be missed when file mtime did not move but the skill version changed. | For Agent Skills update checks, keep manual recheck in the installed-skills toolbar, run a non-blocking check on settings startup, and compare local-source version before falling back to mtime. |
| Moved Agent Skills update results above the installed-skills list after user correction. | Showing the result below a long skills table makes the feedback feel hidden even when the button itself is in the right toolbar. | Render update-check status and result rows immediately under the installed-skills toolbar, before the installed skills table. |
| Stabilized Electron E2E around proxy-enabled sends after model-list requests temporarily changed proxy environment variables. | Concurrent UI requests that scoped `process.env` could erase proxy variables while the agent precheck was reading them, making a saved `useProxy=true` setting behave like direct network access. | When code scopes proxy environment variables, read proxy source values from a stable baseline plus current env fallback. GUI E2E should wait for persisted proxy settings before sending and then verify the proxy-required path both off and on. |

## 2026-10-22 Electron E2E must not depend on microphone permissions

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| GUI E2E triggered the real macOS speech recognizer while checking a separate settings change, so CI remained in the transcribing state and timed out. | OS microphone and speech permissions are environmental inputs, not stable UI test fixtures. | In `LILTO_E2E_MOCK=1` mode, stub the transcription response so GUI regression checks do not launch native recognition or depend on machine permissions. |
| CI's unit-test command auto-discovered `scripts/windows-sandbox-live-test.js`, which requires elevated Windows sandbox facilities absent from hosted runners. | Node 22's test runner treats a bare directory as a test file argument rather than discovering files within it, and default discovery includes matching files outside the unit-test directory. | Keep OS-dependent live smoke tests in dedicated scripts, and use a cross-platform runner that passes the unit-test files under `test/` explicitly to `node --test`. |
| Electron UI E2E showed the final assistant response briefly, then late tool progress events replaced it with the pending placeholder and left the status at “sending”. | The `submitPrompt` invoke response and loop events sent over a separate IPC channel can reach the renderer in a different order; late command details still need to appear when enabled, while the final text, pending state, and loop status remain complete. | Return the request ID with the invoke result, retain completed request context, merge late tool details into the completed message, and set the loop state from the invoke result. Keep an E2E assertion for the stable final response and configurable command details. |

## 2026-10-26 Windows release executable icon

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Windows リリース版のタスクバーが Electron アイコンになる設定を修正。 | 未署名配布のために `signAndEditExecutable=false` を渡し、署名と一緒に EXE のアイコン・メタデータ編集も停止していた。インストーラーや BrowserWindow のアイコン設定だけでは検出できなかった。 | 署名の無効化には証明書探索・資格情報の設定を使い、EXE のリソース編集を止めない。Windows 配布検証ではインストーラーの存在だけでなく、`win-unpacked/Lilt-o.exe` 内の全サイズのアイコンを生成元 ICO と照合する。 |

## 2026-11-10 Embedded browser resume session

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Resumed the embedded-browser work after an interrupted session. | `tasks.md` had T04–T14 and 16.1 ticked although none of the corresponding source files existed; trusting the checkboxes would have reported unfinished work as done. | When resuming, reconcile every ticked task against real files and a passing test before continuing; reset unverified ticks and only re-tick with evidence. |
| Verified the browser controller with fakes first, then with a real `WebContentsView`. | Fake-based tests were green while real runs exposed ordering bugs (relayout after an occlusion-clearing measurement; lease-wide `AbortSignal` making a run unusable after a non-user lease expiry). | Keep the real-Electron script (`scripts/verify-embedded-browser.js`, run under `xvfb-run -a electron --no-sandbox`) in the loop after every controller change, not only at the end. |
| Probed the bundled Codex App Server for MCP/skill behaviour. | Codex 0.163 re-syncs `CODEX_HOME/skills/.system` and deleted the app-placed `agent-browser`; only a same-named user-dir skill stayed visible. `mcpServer/tool/call` lets MCP be exercised without a model. | Test skill/MCP policy against the real binary with an isolated `CODEX_HOME`; treat `.system` as Codex-owned. |
| Environment notes. | `npm run prebuild` fails as root because Electron refuses to run without `--no-sandbox`; `assert.deepEqual` across `vm` contexts fails on prototype identity. | In this VM run `tsc` + `scripts/run-unit-tests.js` directly; normalise vm results through JSON before comparing. |
| Fixed the PR CI failures: Electron UI regression timed out waiting for `lilt-browser-panel`, and one renderer contract test failed only on Windows. | The panel was actually rendered (verified locally with a real Electron + CDP): Playwright keeps "pending navigation" bookkeeping for the host page after Electron cancels its navigation in `will-navigate`, and host-page locators stall until the CDP connection is reset. The Windows failure was a line-anchored regex over a CRLF checkout. | In E2E, reconnect CDP and re-find pages before asserting on host-page locators after an intercepted navigation. Source-reading contract tests must normalize CRLF in their read helper before applying line-anchored regexes. |

## 2026-11-11 browser_evaluate: unit suite hang under `node --test`

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Fixed the unit suite hanging (never exiting) after the browser_evaluate tests were added. | Tests created `BrowserBridgeServer`s / MCP children and called `bridge.stop()` as the last line of the test body. When an assertion or request threw (an `ECONNRESET` from the bridge's 413 path), the cleanup was skipped, the listening server kept the runner process alive, and `node --test` waited forever. The 413 path also destroyed the socket before the response was flushed and the client's keep-alive agent reused the dead socket, which made the failure intermittent. | Register every server, child process and timer for cleanup at creation time (`cleanups.push(...)` + top-level `test.after`), never as a trailing statement of a test. A test runner that does not exit is a leaked handle: find it before touching timeouts or concurrency. Servers that reject a request early must flush the response with `Connection: close` and destroy the socket on `finish`. |
| Fixed truncated `tools/list` output (cut at 8192 bytes) from the stdio MCP server. | The server called `process.exit(0)` on stdin `end`; replies still queued on a pipe were dropped, so large JSON-RPC responses were truncated under load and the isolated-layout test failed only sometimes. | A stdio server must drain stdout before exiting: `process.stdout.write("", () => process.exit(0))`. Never `process.exit()` right after writing to a pipe. |
| Live Electron verification scripts mixed up the machine's own environment with the app's behaviour. | `verify-app-server-mcp.js` flagged the user's own Chrome as an "external Chromium", the bundled codex path was Linux-only, and `evaluate` is gated on window focus, which another app can steal during a live run. | Live scripts must scope process checks to their own descendants, resolve platform binaries per platform, and re-focus the window before focus-gated calls. Take `documentEpoch` from `ownership.epochs`/tool-result `state`, not from the panel state. |
| The work tree handed over for this round was based on v0.1.14 and lacked the embedded-browser base files, so `tsc` failed. | Only the files changed by the feature were transferred; base files it depends on (browser-ownership, browser-bounds, browser-page-runtime, ...) were missing. | Before building a transferred work tree, compare it with the intended base (`git diff <base>`) and restore missing base files first; report the base mismatch explicitly. |

## 2026-11-13 Verification harness cleanup on CI

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Fixed `dispose()` of `scripts/helpers/instruction-lifecycle-lab.js` failing on CI (Windows `EBUSY`, macOS `ENOTEMPTY`). | A fixed 150 ms sleep after `kill()` was assumed to be enough for the App Server to stop; the temp CODEX_HOME was removed while the child still held/wrote it, and a throw in `finally` turned a cleanup problem into scenario failures. | Wait for the child's `exit` (SIGKILL after a grace period) before removing its directories, retry the removal, and downgrade a leftover temp dir to a warning so cleanup never decides the check result. |

## 2026-11-13 Windows minimized-browser fix round: distinguish a broken GUI sandbox from a real regression

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Implemented W1 (minimized layout fallback) and W2 (win32 screenshot frame-presentation gate) for Issue #42 from Windows CI logs alone, no Windows hands-on access this round. | `npm run verify:minimized-browser` failed with the same signature both before and after the fix (`rAF` stuck at 1 even in the very first non-minimized check, trusted-click arrays empty) — on first glance this looked like the fix had broken real-window behaviour. | Before blaming a code change for a failing GUI/Electron verify script, `git checkout` the pre-change commit and run the exact same script: if the unmodified tree fails identically, it is the sandbox/session (no real display/compositor), not the change. Only trust a GUI verify result after confirming the baseline passes in the same session. |
| Decided whether to keep retrying `verify:minimized-browser` after the first failed attempt. | An earlier session's `fix-report.md` recorded that a first `verify:minimized-browser` run failed from a screen lock and passed cleanly on retry (2nd/3rd run), which could tempt "just retry until green." | Retry once per that precedent, but compare the *failure signature*, not just pass/fail: a lock-induced failure shows mid-run `BROWSER_UNAVAILABLE`-style symptoms after some checks already passed; a sandbox-with-no-display failure shows `rAF` never advancing from the very first, pre-minimize check. The latter does not resolve on retry and should be reported as an environment gap for an interactive session to confirm, not retried indefinitely. |
| Split a single logical embedded-browser.ts change (W1 layout fallback, W2 screenshot gate) into two commits per the user's request to commit "in meaningful units." | Both edits landed in the same file in one working session; splitting after the fact by hand-reverting and reapplying per concern (rather than fighting `git add -p` across interleaved hunks) kept each commit buildable and test-passing on its own. | When asked for per-concern commits on a file edited in one pass, `git diff` to a patch file first, `git checkout --` back to HEAD, then reapply and commit one concern at a time (re-running tsc + unit tests before each commit) rather than trying to split hunks after the fact. |

## 2026-11-13 Windows minimized-browser fix round 3: measure, don't guess, the chrome offset — and don't relax a check without real data

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Fixed `repro:min-acquire`'s remaining `PANEL_NOT_READY` (chrome offset never cached before a true first-time minimize) by having `attachControllerToWindow` call a new `controller.primeChromeOffset()` at attach time and on `show`, instead of only caching the offset lazily inside `getContentSize()`. | The offset was only ever measured as a side effect of a call nothing was making yet in the cold-start path: the window is created, attached, and minimized before any tool ever reads the content size, so `getNormalContentSize()` stayed `null` forever once minimized. Confirmed root cause (not a timing race) by reading the actual call graph, then confirmed the fix end-to-end by running the real repro script under real Electron (`npx electron scripts/repro-min-acquire.js`) before and after. | When a cached-on-first-use value can be needed before any normal code path would populate it, prime it eagerly at the earliest safe, synchronous point (here: right after window construction, while geometry is guaranteed readable) rather than waiting for a lazy caller that may never come in time. Verify a real-Electron repro by actually running it (`npx electron <script>`), not just by reading the diff. |
| Investigated the reported Windows-only `viewport.width === 0` after a minimized auto-open, per the user's explicit "no hasty relaxation, confirm with repro data first" instruction. | Extended `scripts/repro-min-acquire.js` to capture `snapshot().result.viewport`, the `WebContentsView`'s real native bounds, and a direct `window.innerWidth/innerHeight` read after a successful minimized acquire, then ran it locally (macOS): bounds were real and non-zero, and critically `window.innerWidth/innerHeight` were *also* non-zero — macOS did not reproduce the Windows symptom at all. | A local run on a different OS than the one that reported the bug is evidence of "not reproduced here," not "fixed" or "root cause confirmed." Do not invent a product fix or relax a verify check for an OS-specific symptom you could not reproduce; ship the diagnostic instrumentation and leave the actual check alone until real data from the reporting OS confirms (or rules out) a genuine product bug vs. an OS/Chromium compositor limitation. |

## 2026-11-14 Windows minimized-browser fix round 4: a test fake that never calls its callback silently agrees with any production bug, and don't trust `process.platform` to match the host OS in a test

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Fixed PR CI's win32 `verify:minimized-browser` screenshot-freshness failures (`ok` but pixel stuck stale) by having `screenshot()` use the bitmap handed to `beginFrameSubscription`'s *second* callback directly on win32, instead of trusting that callback as a boolean gate and then calling `wc.capturePage()` separately right after it. | The W2 gate (round 1/2) only checked "was a frame presented" (boolean) and then re-fetched pixels through a different Electron API. On CI's software compositor those two reads diverge: the subscription confirms a fresh frame, but the separate `capturePage()` call right after can still return an older surface from a different pipeline. papa-win's interactive desktop never hit this divergence (146/146 passed there), which is why it only showed up in CI. The first subscription callback can also be an in-flight frame queued before the subscription started, so skip it and use the second. | When a "confirm X happened" signal and the "read the result of X" call are two separate API calls against the same underlying resource, don't assume they agree — especially across pipelines/compositors. If the confirming call already hands you the data (an image, a buffer, a return value), use that data directly instead of re-fetching through a second call that might read a different copy. |
| While fixing 4 failing Windows `node --test` unit tests (screenshot downsize/cap, no-focus minimized flow, MCP image content, and a "non-win32" test), found the fake's `beginFrameSubscription` never called its callback unless a test set `framePresents = true` first. | On macOS dev machines, `process.platform !== "win32"` so the real product gate using that fake method is skipped entirely — every screenshot test passed regardless of whether the fake correctly simulated frame presentation. On windows-latest CI, `process.platform` really is `win32`, so the gate ran for real against a fake that, by default, never presents a frame — every un-flagged screenshot test timed out into `SCREENSHOT_UNAVAILABLE`, including tests with no stated interest in win32 behavior at all. The "non-win32 platforms are unaffected" test had the same bug in reverse: it asserted non-win32 behavior while trusting the ambient `process.platform`, so on a real win32 runner it was testing win32 behavior under a false name and failed by design. | A platform-gated fake must default to the *common* real-world outcome (here: a desktop normally does present frames) so that unrelated tests aren't silently coupled to whether the gate fires. Any test whose assertions are written for one platform's behavior must pin `process.platform` explicitly (e.g. via a local `Object.defineProperty` + restore helper) rather than relying on whatever OS happens to run the suite — `node --test` on windows-latest is genuinely `win32`, not a simulation of it. |
| Relaxed two `verify-embedded-browser.js` checks (`unfocused:` / `covered:`) to accept an explicit `SCREENSHOT_UNAVAILABLE` as well as a fresh pixel, limited to `process.platform === "win32" && process.env.CI === "true"`. | These checks' real subject is "the host never steals focus for a screenshot," already proven by the `!window.isFocused()` assertion in the same check; capture freshness itself is covered exhaustively by five other "min:" checks (3 generations, post-navigation, post-soak, 20x loop) that already treat "fresh or honestly UNAVAILABLE" as success. Relaxing *only* these two, and *only* under the CI env var (never on an interactive papa-win run, where real frames are always available), avoided weakening the actual "never stale" invariant anywhere that could hide a real regression. | When a check mixes two invariants (e.g. "no focus theft" + "capture freshness") and only one of them is already guaranteed elsewhere, narrow any relaxation to the environment that actually needs it (a real, named condition like a CI env var — not a blanket platform check) and keep asserting the other invariant unconditionally. |

## 2026-11-14 Windows minimized-browser fix round 6: real-machine results outrank a plausible-sounding timing theory

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Reverted rounds 4/5's extra win32 freshness conditions (requiring a *second* post-settle frame, then requiring the frame to arrive *after* settleFrames's promise resolves) back to round 3's design: run `settleFrames`, then start `beginFrameSubscription` and trust whatever bitmap its first callback delivers, with no capturePage() call at all on win32. | Round 4 reasoned "the first subscription callback might be an in-flight frame queued before our call started, so wait for a second one"; round 5 narrowed that to "wait for the one post-settle delivery, trusting that settleFrames's microtask resolves before the matching compositor frame is composited." Both were argued from plausible Electron internals, not measured — and both failed identically on a real papa-win desktop (142/146, every win32 screenshot `SCREENSHOT_UNAVAILABLE`), because a static test page can legitimately present exactly one frame, and on real hardware that one frame is delivered *before* the main-thread microtask queue drains settleFrames's promise — the opposite of round 5's assumed ordering. Round 3's unconditional "trust the first callback" had already scored 146/146 on the same real machine; the only failure it ever had was on PR CI's software compositor, which round 4's root-cause note (separate `capturePage()` read diverging from the subscription's own data) already explains without any ordering condition. | When a real-machine run and a timing theory disagree, the real-machine run wins — don't add a second ordering condition on top of a theory that already failed a real run once. Re-check the regression table before extending a fix: if the simplest version of a gate already scored cleanly on the environment that matters most (the interactive desktop), and only a differently-caused failure (a separate stale-read API, not the gate itself) showed up elsewhere, fix that other cause instead of layering more conditions onto the gate.

## 2026-11-14 Windows minimized-browser fix round 7: an unresolved instrumentation plan is still a deliverable, even without the hardware to confirm the hypothesis

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Added a `dirtyRect`-emptiness gate on top of round 6's "trust the first subscription callback" design: a callback whose `dirtyRect` is interpretable (numeric width/height) and reports zero area is skipped in favor of the next callback, bounded by the unchanged 3000ms deadline; a missing/uninterpretable `dirtyRect` is deliberately treated as *not* empty so real desktops and every pre-existing fake/test keep today's behavior untouched. | Round 6 fixed the real-papa-win regression but left PR CI's software-compositor failure (`ok` but stale `[252,252,252]`) unexplained and unaddressed — CI's compositor apparently redelivers the pre-existing surface to a fresh subscription instead of erroring, so "first callback" isn't "first fresh frame" there. This session had no win32 machine or CI run to confirm the dirtyRect hypothesis against; writing the gate so the default/uninterpretable case is a no-op (not a new way to reject frames) meant the real-desktop-tested round-6 behavior couldn't regress even if the hypothesis is simply wrong, and shipping opt-in diagnostics logging (`LILTO_SCREENSHOT_DEBUG=1`, auto-enabled for win32 in the verify script) turns "we don't know if this works" into "the next win32 run will tell us," without blocking the round on hardware this session didn't have. | When asked to implement an unverified hypothesis-driven fix with no way to test it on the target platform this session, (a) make the new gate's "can't tell" branch a pass-through to the previously-proven behavior rather than a new rejection path, (b) ship free instrumentation alongside the fix so the very next real run on the target produces the evidence needed to confirm or refute the hypothesis, and (c) write out *in the handoff report* exactly what the logs will look like in each case (hypothesis right vs. wrong) so the next session doesn't have to re-derive how to read them. |

## 2026-11-15 Issue #48 thread pinning: cross-realm `vm` test fixtures, and transition-timing in CDP-driven DOM checks

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Added `test/agent-conversation-ipc.test.js` cases asserting exact `{ ok: true, isPinned: true }` shapes returned by handlers loaded via `vm.runInNewContext`. | `assert.deepEqual` (aliased to `deepStrictEqual` under `node:assert/strict`) failed with "same structure but not reference-equal" even though the printed objects were identical, because object literals created inside the `vm` context have a different realm's `Object.prototype` than the test file's own literals. | When comparing a return value produced inside `vm.runInNewContext`/a different realm against a plain object literal, always normalize through `JSON.parse(JSON.stringify(value))` first (the existing `test/agent-conversation-ipc.test.js` removal tests already did this — grep for the precedent before writing a new cross-realm assertion instead of reaching for `assert.deepEqual` directly). |
| Wrote `scripts/verify-chat-history-pins.js`'s real-CDP hover/focus checks (`.pin-btn` opacity via `:hover`/`:focus-within`) using Playwright `page.mouse.move()` + `page.keyboard.press("Tab")`. | First pass read `getComputedStyle(...).opacity` ~50ms after the mouse move / Tab press and got mid-transition values (e.g. `0.79`, `0.31`) instead of the settled `0`/`1`, because the component's CSS has a 120ms `opacity` transition — the DOM state (`:hover` applied) was already correct, only the animated value hadn't settled. | After a real pointer/keyboard action that triggers a CSS transition, wait at least the transition's declared duration (here 120ms; used ~220ms for margin) before reading the animated property — a flaky-looking assertion right after the input event is usually a transition-timing bug in the *test*, not the component. |
| Verified Issue #48's `定期タスク` (cron) grouping and restart persistence required a real scheduler daemon and seeded Codex rollout history; `test/scheduler-live-test.js` failed at session start with `scheduler binary not found` before any of this feature's code ran. | Assumed the missing native binary was an unrelated/pre-existing environment gap (it does also fail identically on a clean `git stash`), but running `npm run build:native` (Rust toolchain was already available) fixed it in under 3 seconds and turned a 623/624 unit suite into a clean 624/624 — worth trying before writing it off as a documented limitation. | Before reporting a failing test as "pre-existing/environment-only," check whether the project has a one-shot build step (`build:native`, codegen, etc.) that produces the missing artifact; a few seconds spent running it can turn an accepted gap into an actually-green suite. |

## 2026-11-30 Issue #52 browser-ON text rewrite: compute digests/lengths by running the real resolver, not by eyeballing the design doc's numbers

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Implemented #52's six string replacements in `agent-sdk-config.ts` (ON rules head/tail, both `UNSUPPORTED_WITH[OUT]_EVALUATE`, both evaluate instruction edges) from the design doc's "英語文面案と新旧対照" section. | The design doc commits to exact old/new SHA-256 digests and `text.length` figures computed by running `resolveBrowserInstructionUpdate` in a throwaway Node snippet before touching the source, not by hand-counting characters. Reused that same approach (a standalone `node -e` script with the literal old and new string arrays) both before editing, to confirm the baseline old-ON digests matched the doc exactly, and after editing, to confirm the new ON digests/lengths matched the doc's claimed −85/−51 character deltas — any mismatch would have meant a typo in the replacement text, not a design error. | When a design doc specifies exact digests or lengths for generated text, verify them by actually running the generator (even a throwaway inline script) before and after the edit, rather than trusting a visual diff of the string literals — a single missing/extra space changes the digest silently and a contract test with `assert.doesNotMatch`/`assert.match` on substrings won't catch a same-length wording drift. |
| Added a lifecycle test asserting a thread confirmed under the pre-#52 ON wording re-sends exactly once when `resolveBrowserInstructionUpdate`'s *current* code produces a different digest for the same `{browser, evaluate}` state. | Rather than hardcoding the real pre-#52 digest as a magic string (coupling the test to this one historical wording), seeded the store with `{ ...current.state, instructionDigest: "pre-issue-52-on-digest" }` — any prior digest works for this test's purpose (digest-only re-send trigger), so a synthetic placeholder is both correct and immune to future wording churn elsewhere in the ON text. | When a test only needs "a different digest than the one currently produced," synthesize a placeholder digest instead of hardcoding a real historical one — it tests the same digest-comparison behavior without creating a second place that must be kept in sync with the production wording. |

## 2026-12-21 Issue #65 composer model picker: in-page reload vs. real process restart, and dev-launch/CDP gotchas

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Live-verified that an unlisted stored `customProvider.modelId` (set directly via `providers:saveModel`, simulating a model-list change on another machine/session) gets prepended to the composer's `<select>` options on the next load. | First attempt called `location.reload()` via CDP `eval` inside the already-running renderer, then read `lilt-app.providerSettings`/`lilt-composer.modelId` moments later and saw the *previous* value, not the newly-saved one — looked like a real `_hydrate()`/dependency-key bug. Killing the Electron process and launching a genuinely fresh one (new `electron .` invocation, not a page-level reload) showed the correct unlisted ID immediately, prepended ahead of the fetched list, proving the renderer logic was always correct and the first result was a timing/methodology artifact of `eval`-driven `location.reload()` racing against async `_hydrate()`/CDP re-attach, not the app. | When a live-ui check after `location.reload()` shows stale state that contradicts a value you just confirmed on disk/via IPC, don't treat it as a confirmed bug — first redo the check with a full process restart (kill + relaunch `electron .`) before concluding `_hydrate()`/cache logic is broken; an in-page `reload()` driven by an external CDP `eval` is not equivalent to a cold app start for verification purposes. |
| Needed to run `npm run e2e:electron` to completion after the Issue #65 GUI change, but it timed out at the pre-existing dictation-status wait (`waitForDictationStatus`), before reaching the final screenshot. | This is the same documented mic-permission environment gap as earlier sessions (see 2026-10-22 and prior entries in this file) — confirmed by the identical error location/message, not by re-running a baseline `git stash` this time since the precedent was already strong. Reused the established workflow: temporarily added an `if (!process.env.LILTO_E2E_SKIP_DICTATION)` guard around the dictation block, ran `LILTO_E2E_SKIP_DICTATION=1 npm run e2e:electron` to confirm the rest of the suite (including unrelated regressions like steering, drafts, parallel conversations, scheduler) passes and `electron-e2e.png` is generated, then `git checkout --` the script to remove the temporary guard before finishing — never committed it. | The dictation mic-permission gap in this environment is stable enough across sessions that a fresh `git stash` baseline re-check is optional once the error signature matches prior documented occurrences exactly; go straight to the established temporary-bypass-then-revert workflow instead of re-deriving it. |
| Relaunched the dev Electron app multiple times via `npm start -- --remote-debugging-port=9222 --user-data-dir=...` across a long verification session. | A `run_in_background: true` Bash call running `npm start` chained `build:native && build && electron`, so it silently restarts the whole app (full rebuild) rather than just reloading when re-invoked, and the backgrounded task has a bounded lifetime after which it's reported "completed" and the process is gone — easy to mistake for a crash. Switched to launching the already-built `./node_modules/.bin/electron .` directly (skipping the `npm start` build chain) for repeat relaunches during the same verification session, which is faster and makes "is it still running" unambiguous via `ps`/`curl :9222/json/version`. | For repeated dev-relaunch-and-poke verification cycles in one session, launch `./node_modules/.bin/electron . --remote-debugging-port=<port> --user-data-dir=<isolated dir>` directly instead of `npm start -- ...` — it skips the rebuild chain on every relaunch and makes background-task lifetime/exit easier to reason about. |

## 2026-12-22 npm run e2e:electron が毎回別の場所で失敗する場合、既知の dictation ギャップと決め打ちせず空きメモリを疑う

| Change | Mistake/Context | Rule to repeat |
|---|---|---|
| Issue #67（composer 操作行の1行化）の最終 `npm run e2e:electron` を5回試行したが、毎回 Electron ログに `ERROR:content/browser/network_service_instance_impl.cc:650 Network service crashed or was terminated` が出て、失敗箇所が `verifyConversationHistory` → `verifyComposerDrafts` → `waitForResponse` → `verifyConversationSteering` → CDP `/json/version` タイムアウトと毎回ランダムに変わった。 | 最初は既知の dictation 環境ギャップ（マイク権限）と同種の話だと決め打ちしかけたが、今回は dictation チェックをバイパス済みにもかかわらず別箇所で落ち続けた。`git stash` でベースライン（`composer.ts` 未変更）でも同じ `Network service crashed` と別箇所失敗が再現し、`vm_stat` で `Pages free` が約 3581 ページ（16KB/ページ換算で約 58MB）しかないことを確認した。ユーザーの他の Electron アプリ（VSCode, Claude Desktop, Brave, Beeper, Grok Bot 等）が同時に動いており、システム全体のメモリ逼迫で Chromium の network service が繰り返しクラッシュしていた。 | `npm run e2e:electron` が複数回試行して毎回違う箇所・違うタイムアウトで失敗し、ログに `Network service crashed or was terminated` が出る場合は、既知の dictation ギャップと混同せず、まず `vm_stat` で `Pages free` を確認する。空きページが極端に少ない（数万ページ未満目安）ならシステム全体のメモリ逼迫が原因であり、スクリプトやアプリ側の回帰ではない。この場合は再試行を重ねず、環境要因として報告し、必要ならユーザーに他アプリの終了やマシン再起動を依頼する。 |
