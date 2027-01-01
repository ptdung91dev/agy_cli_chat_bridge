import type { UiMessageKey } from "./en.js";

export const JA: Record<UiMessageKey, string> = {
  appTitle: "Antigravity CLI Chat Bridge",
  harnessBtn: "Harness",
  harnessBtnTitle: "自律オーケストレーション Harness (A→Z)",
  btnHistoryTitle: "セッション履歴",
  btnNewChatTitle: "新しいチャット",
  btnSettingsTitle: "設定（言語・権限・スキル）",
  btnManualTitle: "マニュアル・使い方",
  btnRestartTitle: "再起動・リロードメニュー",
  restartCliItem: "Antigravity CLI を再起動",
  teamRefreshRunsItem: "Team AI の状態を更新",
  restartExtItem: "拡張機能を再起動",
  reloadWindowItem: "Antigravity / VS Code を再読み込み",
  reloadWindowTitle: "Developer: Reload Window",

  dropTitle: "ここにドロップしてファイルを添付",
  dropSub: "ファイルは直接埋め込み・フォルダはフルパス入力（Explorer はドラッグ中に Shift 保持）",

  trustRegionLabel: "フォルダの信頼設定",
  trustTitle: "このフォルダはまだ信頼されていません",
  trustDesc: "安全のため自動承認・ローカル設定・MCP サーバーが制限されています。信頼範囲を選択してください（保存後に CLI を自動で再起動します）。",
  trustVscodeNote: "※ エディタ側でもワークスペースの信頼確認が必要です。",
  trustFolderBtn: "このフォルダを信頼する",
  trustParentBtn: "親フォルダを信頼する",
  trustParentBtnTitle: "親フォルダ「{path}」とその配下を信頼する",
  trustDismissBtn: "信頼しない",
  trustNoParentError: "親フォルダを取得できないため、このフォルダのみを信頼してください。",
  trustSavedNotice: "フォルダの信頼設定を保存しました。現在の応答完了後に Antigravity CLI を再起動すると適用されます。",

  historyTitle: "チャット履歴",
  historyEmpty: "保存されたセッションはありません。",
  historyNoMatches: "一致する項目がありません。",
  historySearchPlaceholder: "チャット内容で検索...",
  teamHistorySearchPlaceholder: "依頼内容で検索...",
  historyDateFilterTitle: "日付で絞り込み",
  historyClearFilterTitle: "フィルターを解除",
  historyViewBtn: "表示",
  historyBackBtn: "戻る",
  historyBackTitle: "履歴に戻る",
  historyRenameTitle: "チャット名を変更",
  historyDeleteTitle: "履歴から削除",
  historyEmptyHint: "下の入力欄にメッセージを入力するか、+ を押して新しいチャットを開始してください。",
  closeTitle: "閉じる",

  quotaTitle: "クォータ・使用状況",
  quotaRefreshBtn: "↻ 更新",
  quotaRefreshTitle: "/usage 情報を再取得",
  quotaCtxTitle: "コンテキスト使用率（現セッション）",
  quotaCtxTooltip: "コンテキスト使用率: {pct}%",
  quotaDailyTooltip: "本日使用量: {pct}%",
  quotaUsedLabel: "使用:",
  quotaFreeLabel: "空き:",
  quotaLimitLabel: "上限:",
  quotaDailyTitle: "本日の使用状況 ({date})",
  quotaMeasuring: "測定中",
  quotaRequestsLabel: "利用回数:",
  quotaRequestsUnit: " 回",
  quotaRemainingEst: "残り目安:",
  quotaTierCap: "上限枠:",
  quotaPlanLimit: "プラン上限:",
  quotaDailyTokens: "本日トークン:",
  quotaAgyCardTitle: "Antigravity (agy) クォータ",
  quotaWeeklyLabel: "週間",
  quotaWeeklyShort: "週間",
  quotaPendingRefresh: "更新待ち",
  quotaTierLabel: "プラン",
  quotaGemAria: "Gemini クォータ",
  quotaClaAria: "Claude クォータ",
  workspaceModeAria: "ワークスペースモード",
  extVersionTitle: "拡張機能バージョン",
  quotaByModelTitle: "モデル別トークン使用比率（現セッション）",
  quotaDetailsTitle: "セッション詳細 & アカウント情報",
  quotaInputOutput: "入力 / 出力",
  quotaCacheThought: "キャッシュ / 思考",
  quotaAccount: "アカウント",
  quotaAuthProject: "認証 / プロジェクト",
  quotaCliVersion: "CLI バージョン",
  quotaOpenTerminalBtn: "ターミナルで agy usage を開く",
  quotaNoData: "使用データがありません。メッセージを送信するか「更新」を押してください。",

  harnessTitle: "Team AI",
  backToChat: "← チャットへ戻る",
  backToChatTitle: "チャット画面に戻る",
  harnessStopAll: "■ すべて停止",
  harnessStopAllTitle: "全ワーカー・サブプロセスを緊急停止",
  harnessBootstrapSkills: "↻ スキル",
  harnessBootstrapSkillsTitle: "プロジェクトのスタックを検出して .agents/skills/stack-* を自動生成・更新",
  harnessRefreshTitle: "リソース・状態を更新",
  harnessPlaceholder: "1つの指示を入力すると Spec → Review → 並列実行 → Test → 受入判定まで自動実行します...",
  harnessHint: "同一ワークツリーで Lease + PreToolUse Hook により衝突を防止",
  harnessStartRun: "▶ 自動実行",
  harnessNoActiveRun: "現在アクティブな Run はありません。下の入力欄から指示を開始できます。",
  harnessStoppedTitle: "停止済み: 変更されたファイル ({count} 件)",
  harnessKeepBtn: "変更を保持",
  harnessRollbackBtn: "Pre-image へ復元",
  harnessResumeBtn: "▶ 再開 (Resume)",
  harnessStackTitle: "検出スタック / スキル健全性",
  harnessEmptyPromptHint: "先に指示を入力してください。",
  composerModeChat: "Chat",
  composerModeHarness: "Team AI",
  composerModeHarnessPlaceholder: "Team AI へ依頼するタスクを入力 (Spec → Review → 並列実行 → Test → 受入)...",
  harnessActivityLogTitle: "ライブ活動ログ ({count})",
  harnessActiveNow: "実行中",
  harnessNoActivityYet: "CLI からの最初のイベントを待機中...",
  harnessRecentRunsTitle: "最近の実行",
  harnessSkillsRefreshBtn: "↻ スキル",
  harnessStepSpec: "仕様作成",
  harnessStepPlan: "タスク分割",
  harnessStepExec: "実行・テスト",
  harnessStepAccept: "最終受入",
  harnessCoordLabel: "親CLI (統括)",
  harnessCoordIdle: "指示を待機中。",
  harnessCoordWaitingUser: "一時停止（ユーザー判断待ち）",
  harnessCoordStopped: "停止しました。",
  harnessCoordDone: "全工程が完了しました。",
  harnessCoordFailed: "エラーで停止しました。",
  harnessCoordWorking: "調整中: {detail}",
  harnessRoleSpecWriter: "仕様作成担当",
  harnessRoleSpecReviewer: "仕様レビュー担当",
  harnessRolePlanner: "計画担当",
  harnessRoleWorker: "実装ワーカー",
  harnessRoleTester: "テスト担当",
  harnessRoleCodeReviewer: "コードレビュー担当",
  harnessRoleAcceptor: "最終受入担当",
  harnessStatusPending: "待機中",
  harnessStatusRunning: "実行中",
  harnessStatusDone: "完了",
  harnessStatusFailed: "失敗",
  harnessStatusStopped: "停止",
  harnessStatusNeedsCoord: "要判断",
  harnessWaitsFor: "待機対象: {deps}",
  harnessParallelBadge: "並列",
  harnessViewLogBtn: "ログ",
  harnessStopWorkerBtn: "停止",
  harnessTreeTitle: "子CLIツリー (Wave別)",
  harnessMilestonesTitle: "主なマイルストーン ({count})",
  harnessArtifactsTitle: "成果物",
  harnessRawToolsTitle: "ツール ({count})",
  harnessViewFlow: "フロー図",
  harnessViewReport: "レポート",
  harnessViewConsole: "Console",
  harnessLegendDirective: "↓ 指示",
  harnessLegendResult: "↑ 結果",
  harnessLegendError: "✕ エラー",
  harnessLegendPending: "○ 待機",
  harnessInspDirective: "← 統括CLIからの指示",
  harnessInspResult: "→ 返却結果",
  harnessOpenConsoleBtn: "Console で表示",
  harnessAllFilter: "すべて",
  harnessNoConsoleLogs: "このフィルタのログはまだありません。",
  harnessNoToolsYet: "まだツール実行はありません。",
  tabChat: "Chat",
  tabTeamAi: "Team AI",
  checkpointsBtn: "履歴 ({count})",
  checkpointsTitle: "復元ポイント",
  checkpointsEmpty: "復元ポイントはまだありません。",
  revertBtn: "↺ 復元",
  revertConfirmTitle: "このプロンプト前の状態へ復元",
  revertFilesAndPromptBtn: "ファイルを復元して再編集",
  revertFilesOnlyBtn: "ファイルのみ復元",
  redoBtn: "↪ やり直す",
  chatTeamConflictNotice: "競合のためチャット側の編集を中止しました: '{path}' は Team AI ({taskId}) がロック中です。",
  traceToggleLabel: "処理完了 ({sec}s) · {count} 件",
  statusChatCliLabel: "Chat CLI (独立)",
  statusTeamCliLabel: "Team AI CLI プール",

  settingsTitle: "設定",
  settingsTabGeneral: "一般",
  settingsTabSkills: "スキル",
  geminiMdUnsyncedTitle: "共通ルールに未同期の変更があります",
  replyLangLabel: "言語（AI回答 & UI）",
  langOptEn: "English（既定）",
  langOptVi: "Tiếng Việt",
  langOptJa: "日本語",
  langOptCustom: "カスタム",
  langLabelEn: "English",
  langLabelVi: "Tiếng Việt",
  langLabelJa: "日本語",
  langLabelCustom: "カスタム",
  langDescEn: "AI replies in English and UI uses English.",
  langDescVi: "AI trả lời bằng tiếng Việt và giao diện tiếng Việt.",
  langDescJa: "AI が日本語で回答し、UI も日本語になります。",
  langDescCustom: "設定画面の自由入力ルールを使用します（UI は英語）。",
  replyLangHint: "変更は UI・次のメッセージ・共通ルールへ即座に反映されます（スラッシュコマンド除く）。",
  customLangLabel: "カスタム言語・回答指示",
  customLangPlaceholder: "例: 韓国語で簡潔に回答 / 日本語（丁寧語）",
  customLangSaveBtn: "保存",
  customLangHint: "空欄の場合、追加の言語指示は送信されません。",
  langConflictBanner: "⚠ 共通ルール内に別の言語指示があります: 「{conflict}」（選択中の言語が優先されますが、必要に応じて整理してください）",

  commonRulesTitle: "共通ルール",
  unsyncedBadge: "未同期",
  refreshTitle: "再読み込み",
  lockedRulesLabel: "🔒 固定ルール（削除・編集不可）",
  lockedRulesHint: "選択した言語と権限スイッチに合わせて自動で切り替わります。",
  permSectionTitle: "権限ルール",
  permReadAlwaysLabel: "ファイル／フォルダの読み取り (READ): 常に許可",
  permWorkspaceLabel: "ワークスペース内での操作",
  permOutsideLabel: "ワークスペース外での操作",
  permTurboScopeNotice: "Turbo モードではワークスペース内外が自動で許可されますが、下の EDIT と DELETE の設定は厳密に維持されます。",
  permFileEditLabel: "作成・編集を許可 (EDIT)",
  permFileDeleteLabel: "削除・移動・改名を許可 (DELETE)",
  permDoFirstLabel: "先に実行して質問を減らす",
  permDbLabel: "DB アクセス (SQL / ORM)",
  permDbReadonly: "読み取り専用",
  permDbReadwrite: "編集を許可",
  permDbHint: "raw SQL と ORM（Prisma 等）に適用。prisma generate 等は read-only 扱いです。",
  permDetailsBtn: "詳細",
  permAllowOnceBtn: "許可して続行",
  permAbortBtn: "停止",
  customRulesLabel: "追加カスタムルール（自由編集）",
  customRulesPlaceholder: "例: *** 回答は簡潔に箇条書きにしてください。",
  savedRestartNotice: "保存しました（既存セッションに反映するには CLI を再起動してください）",
  restartBtn: "↻ 再起動",
  restartingBtn: "再起動中...",
  saveBtn: "保存",
  saveSyncBtn: "保存（同期）",
  savingBtn: "保存中...",
  settingsNoteHtml: "スキルの編集・有効/無効切替は現在開いているワークスペースの <code>.agents/skills</code> および <code>.agents/skills.json</code> のみを対象とします。",
  geminiMdSyncError: "共通ルールの同期に失敗しました: {err}",
  geminiMdSaveError: "共通ルールを保存できませんでした: {err}",

  skillsRestartNotice: "変更を反映するには CLI の再起動が必要です",
  skillsRestartBtn: "↻ 再起動して適用",
  skillsSearchPlaceholder: "スキルを検索...",
  skillsRefreshTitle: "一覧を再読み込み",
  skillsAddBtn: "＋ 追加",
  skillsAddTitle: "新規スキルを追加",
  skillsNoWorkspace: "ワークスペースが開かれていないため、スキルを管理できません。",
  skillsNoMatch: "「{query}」に一致するスキルはありません。",
  skillsEmptyHtml: "このワークスペースの <code>.agents/skills</code> にスキルがありません。「＋ 追加」から作成できます。",
  skillsOverrideBadge: "上書き済",
  skillsOverrideTitle: ".agents/skills 側の同名スキルが優先されています",
  skillsUserDisabledBadge: "無効化済",
  skillsUserDisabledTitle: ".agents/skills.json の exclude で無効化されています",
  skillsLegacyBadge: "旧形式",
  skillsLegacyTitle: "旧 .gemini/skills 配下です（agy は .agents/skills のみ自動読込）",
  skillsCannotEnableTitle: "グローバル側で無効化されているため、ここからは有効化できません",
  skillsDisableAction: "無効化する",
  skillsEnableAction: "有効化する",
  skillsNoDesc: "（説明なし）",
  skillsEditTitle: "編集",
  skillsOpenTitle: "SKILL.md をエディタで開く",
  skillsDeleteTitle: "削除",
  skillEditorBack: "← 一覧へ",
  skillEditorAddTitle: "新規スキルを追加",
  skillEditorEditTitle: "スキルを編集",
  skillEditorOpenFile: "↗ 開く",
  skillEditorNameLabel: "スキル名 (name)",
  skillEditorNamePlaceholder: "例: code-reviewer",
  skillEditorNameHintHtml: "小文字英数字・ハイフン・アンダースコアのみ。<code>.agents/skills/&lt;name&gt;/SKILL.md</code> に保存されます。",
  skillEditorNameRequired: "スキル名を入力してください。",
  skillEditorDescLabel: "説明 (description)",
  skillEditorDescPlaceholder: "Antigravity がこのスキルを使う判断基準を簡潔に記述",
  skillEditorDescRequired: "説明 (description) を入力してください。",
  skillEditorBodyLabel: "本文 (Markdown)",
  skillEditorBodyPlaceholder: "手順・ルール・注意事項を記述...",
  skillEditorDeleteBtn: "🗑 削除",
  skillEditorCancelBtn: "キャンセル",
  skillEditorSaveBtn: "保存",
  skillEditorCreateBtn: "作成",
  skillLoadError: "スキルを読み込めませんでした。",
  skillSaveNoWorkspace: "ワークスペースが開かれていないため、スキルを保存できません。",
  skillDeleteNoWorkspace: "ワークスペースが開かれていないため、スキルを削除できません。",
  skillToggleNoWorkspace: "ワークスペースが開かれていないため、スキル設定を変更できません。",

  manualTitle: "マニュアル・使い方ガイド",
  manualTabOverview: "画面構成・ボタン",
  manualTabFeatures: "主な機能",
  manualTabSafety: "安全ルール",
  manualBodyHtml: `
        <div class="manual-section" data-manual-view="overview">
          <div class="manual-card">
            <h3>2つのメインタブ &amp; トップバー</h3>
            <div class="manual-table">
              <div class="manual-row"><span class="manual-key"><code>Chat</code></span><span>単独 CLI との通常チャット（プロンプトごとの復元ポイントを自動保存）。</span></div>
              <div class="manual-row"><span class="manual-key"><code>Team AI</code></span><span>複数エージェント自動調停ワークスペース（分析・設計 → 計画 → 並列実装 → レビュー → 受入）。</span></div>
              <div class="manual-row"><span class="manual-key"><code>⏱ チェックポイント</code></span><span>保存済みの復元ポイントからターン単位でファイルを復元・再適用。</span></div>
              <div class="manual-row"><span class="manual-key"><code>⏱</code></span><span>セッション履歴（復元・名前変更・削除）。</span></div>
              <div class="manual-row"><span class="manual-key"><code>＋</code></span><span>新しいチャットセッションを開始。</span></div>
              <div class="manual-row"><span class="manual-key"><code>⚙</code></span><span>設定画面（言語・権限ルール・共通ルール・ワークスペーススキル）。</span></div>
              <div class="manual-row"><span class="manual-key"><code>？</code></span><span>本マニュアルを表示。</span></div>
              <div class="manual-row"><span class="manual-key"><code>↻</code></span><span>再起動メニュー（CLI / 拡張機能 / ウィンドウリロード）。</span></div>
            </div>
          </div>
          <div class="manual-card">
            <h3>ステータスバー</h3>
            <ul class="manual-list">
              <li><strong>ステータス表示</strong>: 接続・実行状態を <code>AGY 待機中</code> / <code>AGY 思考中...</code> / <code>AGY 回答生成中...</code> で表示します。</li>
              <li><strong>クォータリング</strong>: <code>agy usage</code> の残り % を表示。ホバーで詳細ツールチップ、クリックで詳細パネルを開きます。</li>
              <li><strong>プロセス一覧・経過時間</strong>: 子プロセス監視ドロワーを開閉し、必要時は強制停止できます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>チャット入力・添付操作</h3>
            <ul class="manual-list">
              <li><code>Enter</code> で送信（IME 変換中は誤送信を防止）、<code>Shift+Enter</code> で改行。</li>
              <li>応答生成中も <code>Enter</code> で送信待ちキュー (FIFO) に追加できます。</li>
              <li>先頭/末尾行の <code>↑</code> / <code>↓</code> で入力履歴を移動できます。</li>
              <li>下部ツールバーから <strong>AI モデル</strong>（ファミリー別）・<strong>言語</strong>（<code>English</code> / <code>Tiếng Việt</code> / <code>日本語</code> / <code>カスタム</code>）・<strong>承認モード</strong>を切替できます。</li>
              <li><code>＋</code>、<code>Ctrl+V</code>、ドラッグ＆ドロップ（Explorer からは <code>Shift</code> 保持）、右クリックメニューから添付できます。</li>
              <li><code>@</code> でファイル/フォルダ指定、<code>/</code> でスラッシュコマンド補完。</li>
            </ul>
          </div>
        </div>
        <div class="manual-section hidden" data-manual-view="features">
          <div class="manual-card">
            <h3>チャット &amp; 復元ポイント (Checkpoint)</h3>
            <ul class="manual-list">
              <li>プロンプト送信ごとにファイル編集前の状態を自動で記録します。</li>
              <li>メッセージの<strong>復元</strong>または <code>⏱ チェックポイント</code> から編集前へ戻し、必要に応じて<strong>再適用</strong>できます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Team AI (AIオフィス)</h3>
            <ul class="manual-list">
              <li>同一ワークツリー上で 分析・設計 → 設計レビュー → 計画 → 並列実装 → QA テスト → コードレビュー → 受入 を自動調停します。</li>
              <li>排他的 Lease・<code>PreToolUse</code> Hook ガード・リソース監視・全停止 / ロールバック機能を備えます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>言語・権限ルール・共通ルール（<code>⚙ 設定 → 一般</code>）</h3>
            <ul class="manual-list">
              <li>既定の言語は <strong>English</strong> です。切替時に AI 回答言語と UI が即座に切り替わります（<code>カスタム</code> 時 UI は英語）。</li>
              <li>4 つの権限スイッチ（<strong>ワークスペース内</strong> / <strong>ワークスペース外</strong> / <strong>先に実行して質問を減らす</strong> / <strong>DB アクセス</strong> <code>読み取り専用</code> ・ <code>編集を許可</code>）を管理できます。</li>
              <li>カスタムルールと権限状態は <code>~/.gemini/GEMINI.md</code> へ自動同期されます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>ワークスペーススキル（<code>⚙ 設定 → スキル</code>）</h3>
            <ul class="manual-list">
              <li><code>.agents/skills</code> と <code>.agents/skills.json</code> の <code>exclude</code> を管理します。</li>
              <li>変更後は CLI を再起動して反映してください。</li>
            </ul>
          </div>
        </div>
        <div class="manual-section hidden" data-manual-view="safety">
          <div class="manual-card manual-warn-card">
            <h3>権限ルール &amp; Hook ガード</h3>
            <ul class="manual-list">
              <li>ルールはプロンプト指示と <code>PreToolUse</code> Hook ガードの双方で強制されます。</li>
              <li>DB アクセスは既定で <strong>読み取り専用</strong> です。非破壊コマンド（<code>prisma generate</code>・<code>prisma validate</code>・<code>prisma format</code>・<code>SELECT</code>）は許可され、<code>INSERT</code>/<code>UPDATE</code>/<code>DELETE</code>・DDL・<code>migrate</code>/<code>push</code> は <strong>編集を許可</strong> に切り替えない限りブロックされます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>Chat と Team AI の衝突保護</h3>
            <ul class="manual-list">
              <li>Team AI 実行中に Chat タブがロック中のファイルを編集しようとすると、編集をブロックして Chat ターンを自動中止し衝突を防ぎます。</li>
            </ul>
          </div>
          <div class="manual-card">
            <h3>キュー &amp; プロセス安全機構</h3>
            <ul class="manual-list">
              <li>エラーまたは手動キャンセル時は送信待ちキューを自動で一時停止します。</li>
              <li>安全上限と<strong>すべて停止</strong>により、孤立・ハングした CLI プロセスを防ぎます。</li>
            </ul>
          </div>
        </div>`,

  emptyDescHtml: "日本語 IME の変換を邪魔せずそのまま入力でき、<code>Ctrl+V</code>／<code>Shift+ドロップ</code>／<code>＋</code>ボタンで画像・PDF・テキストファイルを添付、<code>@ファイル</code>指定が行えます。",
  chipOverview: "プロジェクト概要",
  chipOverviewPrompt: "現在のプロジェクト構成を分かりやすく説明してください",
  chipUsage: "クォータ確認 (/usage)",
  chipHelp: "コマンド一覧 (/help)",

  composerResizeTitle: "上下にドラッグして入力欄の高さを調整（ダブルクリックで既定サイズに戻す）",
  composerPlaceholder: "メッセージを入力 (IME対応) · @ファイル · Ctrl+V貼付 · Enter送信",
  attachMenuTitle: "画像やコンテキストを添付",
  attachPickFile: "📎 ファイルを選択（画像・PDF・テキスト）...",
  attachActiveFile: "📄 開いているファイルを添付",
  attachSelection: "✂ 選択範囲を添付",
  modelPickerTitle: "AI モデルを選択",
  modelMenuHeader: "AI モデル",
  langPickerTitle: "回答・UI 言語",
  langPickerLabelTitle: "言語: {label}",
  langMenuHeader: "言語",
  modePickerTitle: "承認モードを選択",
  modePickerLabelTitle: "承認モード: {label} ({desc})",
  modeMenuHeader: "承認モード",
  modeDescDefault: "編集・コマンド実行の前に毎回承認を求めます。",
  modeDescAcceptEdits: "ワークスペース内のファイル編集を自動承認し、コマンド実行時のみ確認します。",
  modeDescAuto: "編集と安全なコマンドを自動承認し、不可逆な操作のみ確認します。",
  modeDescTurbo: "質問なしモード (Turbo / YOLO): すべてのツール・コマンド・Team AI 工程を自動承認し、確認で停止しません。",
  modeDescYolo: "すべてのツール・コマンドを制限なく自動承認します。",
  modeDescPlan: "計画作成・調査を優先し、承認前にコードを変更しません。",
  modeDescFallback: "この承認モードで実行します。",
  sendBtnTitle: "送信 (Enter)",
  stopBtnTitle: "生成を停止",
  folderEmbedError: "フォルダは直接埋め込みできないため、@ で指定するか Explorer 右クリックメニューからパスを追加してください。",

  queueTitle: "送信待ち ({count})",
  queuePaused: "一時停止中",
  queueResumeBtn: "▶ 再開",
  queueClearBtn: "すべて削除",
  queueCollapseTitle: "キューを折りたたみ / 展開",
  queueEditTitle: "行内で編集",
  queueDeleteTitle: "キューから削除",
  queueSaveBtn: "保存",
  queueCancelBtn: "キャンセル",
  queuePausedNotice: "エラーが発生したため、送信待ちキューの自動実行を一時停止しました。",
  permissionMoreWaiting: "他 {count} 件待機中",
  permissionTitleFallback: "承認が必要です",
  permissionOnceBtn: "許可",

  processDockLabel: "チャットおよび子プロセス状態",
  processDrawerTitle: "プロセス監視 & 実行状態",
  processRefreshTitle: "OS 子プロセス一覧を更新",
  forceStopBtn: "強制停止",
  forceStopBtnTitle: "CLI と全サブプロセスを即座に強制終了",
  quickRestartBtn: "↻ CLI を起動",
  quickRestartBtnTitle: "Antigravity CLI を起動／再起動",
  processCountLabel: "プロセス: {count}",
  processCountSubLabel: "子プロセス: {count}",
  processCountToolLabel: "実行ツール: {count}",
  processToggleTitle: "子プロセス一覧と実行状態を表示",
  processToggleSubTitle: "実行中のツール・子プロセス ({count} 件) を表示",
  elapsedTitle: "現在のターン経過時間",
  elapsedUnit: "{sec}秒",
  phaseChipStarting: "AGY 起動中...",
  phaseChipWaiting: "AGY 応答待機中...",
  phaseChipThinking: "AGY 思考中...",
  phaseChipTool: "AGY ツール実行中...",
  phaseChipAnswering: "AGY 回答生成中...",
  phaseChipCancelling: "AGY 停止中...",
  phaseChipError: "AGY エラー",
  phaseChipStopped: "AGY 停止",
  phaseChipIdle: "AGY 待機中",
  phaseStarting: "Antigravity CLI を起動中...",
  bootStep1: "ステップ 1/3: CLI プロセスを起動中...",
  bootStep2: "ステップ 2/3: ACP プロトコルに接続中...",
  bootStep3: "ステップ 3/3: セッションとモデルを初期化中...",
  bootCardTitle: "Antigravity CLI に接続中...",
  bootCardErrorTitle: "CLI に接続できません",
  bootCardTeamHint: "待機中でも Team AI タブは利用できます。",
  bootRetryBtn: "CLI を再起動",
  bootSwitchTeamBtn: "Team AI を開く",
  bootDisabledTooltip: "CLI の起動完了を待機中...",
  bootComposerPlaceholder: "CLI を起動中... 先に入力でき、Enter で準備完了後に自動送信されます",
  bootPendingSendLabel: "CLI の準備ができ次第自動送信します",
  bootCancelPendingBtn: "キャンセル",
  teamLeadModelTag: "統括",
  teamWorkerModelTag: "実行",
  teamLeadModelHeader: "統括CLIモデル（計画・レビュー・検収）",
  teamWorkerModelHeader: "実行CLIモデル（分析・実装・修正）",
  teamLeadModelTitle: "統括CLIのモデル",
  teamWorkerModelTitle: "実行CLIのモデル",
  phaseWaiting: "応答を待機中...",
  phaseThinking: "思考中...",
  phaseTool: "ツールを実行中...",
  phaseToolDetail: "ツール実行中: {detail}",
  phaseAnswering: "回答を生成中...",
  phaseCancelling: "停止中...（再クリックで強制停止）",
  phaseError: "Antigravity CLI でエラーが発生しました",
  phaseErrorDetail: "CLI エラー: {detail}",
  phaseStopped: "Antigravity CLI は停止しています",
  phaseIdle: "待機中",
  procStatusRunning: "稼働中",
  procStatusStarting: "起動中",
  procStatusError: "エラー",
  procStatusStopped: "停止",
  procMainName: "agy acp (メイン ACP)",
  procMainMeta: "稼働時間: {uptime} · 状態: {state}",
  procMainEmpty: "メイン CLI プロセスは停止中です。",
  procActiveToolsTitle: "実行中のツール ({count})",
  procToolRunning: "実行中",
  procToolWaiting: "待機中",
  procDescendantsTitle: "OS 子孫プロセス ({count})",
  procRoleTool: "ツール",
  procRoleMcp: "MCP",
  procRoleOther: "その他",
  procProtectedBtn: "保護",
  procProtectedTitle: "MCP サーバーはセッション共用のため個別終了は無効です",
  procKillBtn: "強制終了",
  procKillingBtn: "終了中...",
  procKillTitle: "PID {pid} と配下プロセスを強制終了",
  procDescendantsEmpty: "現在アクティブな OS 子プロセスはありません。",
  procParentTitle: "親プロセス",

  thoughtTruncated: "...（先頭の思考ログはメモリ節約のため省略されました）\n",
  thoughtTitle: "思考プロセス",
  toolsSummary: "実行したタスク ({count}件)",
  copyBtn: "コピー",
  copiedBtn: "コピー済",
  errorBannerPrefix: "エラー:",
  defaultNewChatTitle: "新しいチャット",
  restoredSessionTitle: "復元されたセッション",
  noWorkspaceLabel: "ワークスペースなし",
  diffTruncated: "...（出力が長いため省略されました）",

  confirmDeleteTitle: "スキルを削除しますか？",
  confirmDeleteBodyHtml: "スキル <strong>{name}</strong>（<code>{folder}/{dirName}</code>）を完全に削除します。<br />フォルダ内の補助ファイルも削除され、元に戻せません。",
  confirmCancelBtn: "キャンセル",
  confirmDeleteBtn: "削除する",
  lightboxAlt: "画像プレビュー",
};
