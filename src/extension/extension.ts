import * as vscode from "vscode";
import { WorkspaceIndexer } from "../services/workspaceIndexer.js";
import { GeminiChatViewProvider } from "./chatViewProvider.js";

const AUTO_OPEN_VIEW_KEY = "geminiCliChat.didAutoOpenView.v1";
let activeProvider: GeminiChatViewProvider | null = null;

/** VS Code 拡張機能のエントリーポイント: チャットビューと各種コマンドを登録する */
export function activate(context: vscode.ExtensionContext): void {
  const indexer = new WorkspaceIndexer();
  indexer.initialize();

  const provider = new GeminiChatViewProvider(context, indexer);
  activeProvider = provider;

  context.subscriptions.push(
    indexer,
    provider,
    vscode.window.registerWebviewViewProvider(
      GeminiChatViewProvider.viewType,
      provider,
      {
        webviewOptions: {
          retainContextWhenHidden: true,
        },
      }
    ),
    vscode.commands.registerCommand("geminiCliChat.openChat", async () => {
      await vscode.commands.executeCommand("geminiCliChat.chatView.focus");
    }),
    vscode.commands.registerCommand("geminiCliChat.newSession", async () => {
      await vscode.commands.executeCommand("geminiCliChat.chatView.focus");
      await provider.createNewSession();
    }),
    vscode.commands.registerCommand("geminiCliChat.addActiveFile", async () => {
      await vscode.commands.executeCommand("geminiCliChat.chatView.focus");
      await provider.attachActiveFileToComposer();
    }),
    vscode.commands.registerCommand("geminiCliChat.addSelection", async () => {
      await vscode.commands.executeCommand("geminiCliChat.chatView.focus");
      await provider.attachSelectionToComposer();
    }),
    vscode.commands.registerCommand(
      "geminiCliChat.insertPathFromExplorer",
      async (clickedUri?: vscode.Uri, selectedUris?: vscode.Uri[]) => {
        await vscode.commands.executeCommand("geminiCliChat.chatView.focus");
        const targets =
          Array.isArray(selectedUris) && selectedUris.length > 0
            ? selectedUris
            : clickedUri
            ? [clickedUri]
            : [];
        if (targets.length > 0) {
          await provider.insertExplorerPaths(targets);
        }
      }
    ),
    vscode.commands.registerCommand("geminiCliChat.openQuotaStats", () => {
      provider.openQuotaStatsInTerminal();
    }),
    vscode.commands.registerCommand("geminiCliChat.restartCli", async () => {
      await provider.restartCli();
    })
  );

  // 初回インストール後の起動時のみ自動でビューを表示する（以降はユーザーの開閉状態を尊重）
  if (!context.globalState.get<boolean>(AUTO_OPEN_VIEW_KEY, false)) {
    void context.globalState.update(AUTO_OPEN_VIEW_KEY, true).then(
      async () => {
        if (activeProvider !== provider) return;
        try {
          await vscode.commands.executeCommand("geminiCliChat.chatView.focus");
        } catch {
          // ビューフォーカス失敗時は起動を妨げない
        }
      },
      () => {
        // globalState 更新失敗時は無視
      }
    );
  }
}

/** 拡張機能終了時に ACP プロセスとリソースを解放する */
export function deactivate(): void {
  if (activeProvider) {
    activeProvider.dispose();
    activeProvider = null;
  }
}
