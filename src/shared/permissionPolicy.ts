import type { ReplyLanguageMode } from "./types.js";

export type DbAccessMode = "readonly" | "readwrite";

export interface PermissionPolicy {
  /** Allow creating/editing/deleting files and folders inside the current workspace. */
  allowWorkspaceFiles: boolean;
  /** Allow reading/modifying files and folders outside the current workspace. */
  allowOutsideWorkspaceFiles: boolean;
  /**
   * Database access mode across raw SQL and ORMs (Prisma, Drizzle, TypeORM, Sequelize, etc.).
   * - "readonly": allows read queries and non-mutating ORM codegen (e.g. `prisma generate`, `prisma validate`, `prisma format`, `SELECT`).
   * - "readwrite": allows data mutations, DDL schema changes, and ORM push/migrate commands.
   */
  dbAccessMode: DbAccessMode;
  /** Non-tech friendly mode: pick the best approach for the project and execute directly without asking A-or-B technical questions. */
  doFirstAskLess?: boolean;
  /** Turbo / YOLO mode: auto-approve all tools, commands, and Team AI steps without pausing for confirmation. */
  turboNoQuestion?: boolean;
}

export const DEFAULT_PERMISSION_POLICY: PermissionPolicy = {
  allowWorkspaceFiles: true,
  allowOutsideWorkspaceFiles: false,
  dbAccessMode: "readonly",
  doFirstAskLess: true,
  turboNoQuestion: false,
};

export function normalizePermissionPolicy(raw: Partial<PermissionPolicy> | undefined): PermissionPolicy {
  return {
    allowWorkspaceFiles:
      typeof raw?.allowWorkspaceFiles === "boolean"
        ? raw.allowWorkspaceFiles
        : DEFAULT_PERMISSION_POLICY.allowWorkspaceFiles,
    allowOutsideWorkspaceFiles:
      typeof raw?.allowOutsideWorkspaceFiles === "boolean"
        ? raw.allowOutsideWorkspaceFiles
        : DEFAULT_PERMISSION_POLICY.allowOutsideWorkspaceFiles,
    dbAccessMode: raw?.dbAccessMode === "readwrite" ? "readwrite" : "readonly",
    doFirstAskLess:
      typeof raw?.doFirstAskLess === "boolean"
        ? raw.doFirstAskLess
        : DEFAULT_PERMISSION_POLICY.doFirstAskLess,
    turboNoQuestion:
      typeof raw?.turboNoQuestion === "boolean"
        ? raw.turboNoQuestion
        : DEFAULT_PERMISSION_POLICY.turboNoQuestion,
  };
}

/**
 * Classify whether a shell command mutates a database (raw SQL or ORM push/migrate/seed).
 * Read-only ORM commands such as `prisma generate`, `prisma validate`, `prisma format`,
 * `prisma migrate status`, and `prisma --version` explicitly return `false`.
 */
export function isDbMutatingCommand(commandLine: string): boolean {
  const cmd = String(commandLine || "").trim();
  if (!cmd) return false;

  // Prisma: explicitly allow non-mutating commands (generate, validate, format, version, help, migrate status)
  if (/\bprisma\b/i.test(cmd)) {
    const isMutatingPrisma =
      /\bprisma\s+(?:db\s+(?:push|execute|seed)|migrate\s+(?:dev|deploy|reset|resolve))\b/i.test(cmd);
    if (isMutatingPrisma) return true;
  }

  // Other ORM mutating commands (Drizzle, TypeORM, Sequelize, Knex, Alembic, EF Core, Django)
  const ormMutating =
    /\b(?:drizzle-kit\s+(?:push|drop|migrate)|typeorm\s+(?:migration:run|migration:revert|schema:sync|schema:drop)|sequelize(?:-cli)?\s+(?:db:migrate|db:seed|db:drop)|knex\s+(?:migrate:latest|migrate:rollback|seed:run)|alembic\s+(?:upgrade|downgrade)|dotnet\s+ef\s+database\s+(?:update|drop)|manage\.py\s+migrate)\b/i;
  if (ormMutating.test(cmd)) return true;

  // Raw SQL data / schema mutations
  const sqlMutating =
    /\b(?:delete\s+from|insert\s+into|update\s+(?!set\b)\S+\s+set|drop\s+(?:table|database|schema|index|view)|truncate\s+(?:table\s+)?\S+|alter\s+(?:table|database|schema)|create\s+(?:table|database|schema|index))\b/i;
  return sqlMutating.test(cmd);
}

/**
 * Build dynamic rule lines injected into both `~/.gemini/GEMINI.md` and every outgoing prompt
 * so the AI always respects the user's current file & DB permission toggles.
 */
export function buildPermissionRuleLines(
  policy: PermissionPolicy,
  mode: ReplyLanguageMode
): string[] {
  const doFirst = policy.doFirstAskLess !== false;
  if (mode === "vi") {
    const lines = [
      policy.allowWorkspaceFiles
        ? "*** Cho phép tạo, sửa, xóa file/thư mục bên trong workspace hiện tại."
        : "*** KHÔNG được tạo, sửa hoặc xóa file/thư mục bên trong workspace hiện tại (chỉ đọc).",
      policy.allowOutsideWorkspaceFiles
        ? "*** Cho phép thao tác file/thư mục bên ngoài workspace hiện tại khi cần thiết."
        : "*** KHÔNG được thao tác (tạo/sửa/xóa) file/thư mục bên ngoài workspace hiện tại.",
      policy.dbAccessMode === "readwrite"
        ? "*** Cơ sở dữ liệu: Cho phép đọc VÀ chỉnh sửa (bao gồm raw SQL và ORM như Prisma push/migrate/seed)."
        : "*** Cơ sở dữ liệu (Read-only): CHỈ cho phép đọc dữ liệu và lệnh không ảnh hưởng DB (như prisma generate, prisma validate, prisma format, SELECT). CẤM mọi thao tác thêm/sửa/xóa dữ liệu, sửa/xóa bảng hoặc ORM push/migrate.",
    ];
    if (doFirst) {
      lines.push(
        "*** Chủ động làm trước, ít hỏi: Khi yêu cầu tạo/sửa/cải tiến, tự khảo sát dự án, chọn 1 phương án tốt nhất phù hợp nhất và làm thẳng luôn, KHÔNG hỏi kiểu 'Bạn muốn A hay B?'. Chỉ dừng hỏi khi thiếu thông tin bí mật/tài khoản, sắp phá hủy dữ liệu không khôi phục được, hoặc yêu cầu mâu thuẫn nhau. Nếu người dùng chỉ hỏi/nghiên cứu thì chỉ trả lời, không tự ý sửa code."
      );
    }
    if (policy.turboNoQuestion) {
      lines.push(
        "*** CHẾ ĐỘ TURBO (NO-QUESTION / YOLO): KHÔNG dừng lại hỏi xác nhận, KHÔNG đưa ra câu hỏi lựa chọn; tự quyết định phương án tốt nhất và thực thi từ đầu đến cuối."
      );
    }
    return lines;
  }
  if (mode === "ja") {
    const lines = [
      policy.allowWorkspaceFiles
        ? "*** 現在のワークスペース内のファイル／フォルダ操作（作成・編集・削除）を許可します。"
        : "*** 現在のワークスペース内のファイル／フォルダの作成・編集・削除は禁止します（読み取り専用）。",
      policy.allowOutsideWorkspaceFiles
        ? "*** 必要な場合、ワークスペース外のファイル／フォルダ操作を許可します。"
        : "*** ワークスペース外のファイル／フォルダへの作成・編集・削除は禁止します。",
      policy.dbAccessMode === "readwrite"
        ? "*** データベース: 読み取り・編集（raw SQL および Prisma push/migrate 等の ORM 操作を含む）を許可します。"
        : "*** データベース (Read-only): 読み取りおよび DB に影響しないコマンド（prisma generate、prisma validate、prisma format、SELECT 等）のみ許可します。データの追加・更新・削除、テーブル変更・削除、ORM push/migrate は禁止します。",
    ];
    if (doFirst) {
      lines.push(
        "*** 先に実行して質問を減らす: 実装・修正依頼では、プロジェクトに最適な案を 1 つ自分で選んでそのまま実行してください（「A と B のどちらにしますか？」と尋ねない）。質問してよいのは認証情報不足・復元不能な破壊操作・要件の直接矛盾のときだけです（純粋な質問や調査依頼ではコードを変更しない）。"
      );
    }
    if (policy.turboNoQuestion) {
      lines.push(
        "*** TURBO (NO-QUESTION / YOLO) モード: 確認や選択の質問で停止せず、最適な案を自分で決定して最後まで一気に実行してください。"
      );
    }
    return lines;
  }
  const lines = [
    policy.allowWorkspaceFiles
      ? "*** Allow creating, editing, and deleting files/folders inside the current workspace."
      : "*** Do NOT create, edit, or delete files/folders inside the current workspace (read-only).",
    policy.allowOutsideWorkspaceFiles
      ? "*** Allow file/folder operations outside the current workspace when needed."
      : "*** Do NOT create, edit, or delete files/folders outside the current workspace.",
    policy.dbAccessMode === "readwrite"
      ? "*** Database (Allow Edit): Read and write operations are allowed (raw SQL and ORMs such as Prisma push/migrate/seed)."
      : "*** Database (Read-only): Allow only read queries and non-mutating ORM commands (e.g. prisma generate, prisma validate, prisma format, SELECT). Do NOT run INSERT/UPDATE/DELETE, DDL schema changes, or ORM push/migrate commands.",
  ];
  if (doFirst) {
    lines.push(
      "*** Do first, ask less: For build/edit tasks, inspect the project, choose the single best-fitting approach, and implement it directly; do NOT ask 'Do you want A or B?'. Ask only when blocked by missing secrets/credentials, irreversible destructive actions, or directly contradictory requirements. For pure questions or research requests, answer concisely without modifying code."
    );
  }
  if (policy.turboNoQuestion) {
    lines.push(
      "*** TURBO (NO-QUESTION / YOLO) MODE: Do NOT pause to ask for confirmation or choices; pick the best approach and execute end-to-end immediately."
    );
  }
  return lines;
}
