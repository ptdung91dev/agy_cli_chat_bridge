import type { ReplyLanguageMode } from "./types.js";

export type DbAccessMode = "readonly" | "readwrite";

export interface PermissionPolicy {
  /** Allow creating/editing/deleting (per allowFileEdit/allowFileDelete) inside the current workspace when Turbo is off. */
  allowWorkspaceFiles: boolean;
  /** Allow operations outside the current workspace when Turbo is off. */
  allowOutsideWorkspaceFiles: boolean;
  /** Independent toggle: allow creating and editing files/folders (default true). Read-only is always allowed. */
  allowFileEdit?: boolean;
  /** Independent toggle: allow deleting, moving, or renaming files/folders (default false). */
  allowFileDelete?: boolean;
  /**
   * Database access mode across raw SQL and ORMs (Prisma, Drizzle, TypeORM, Sequelize, etc.).
   * - "readonly": allows read queries and non-mutating ORM codegen (e.g. `prisma generate`, `prisma validate`, `prisma format`, `SELECT`).
   * - "readwrite": allows data mutations, DDL schema changes, and ORM push/migrate commands.
   */
  dbAccessMode: DbAccessMode;
  /** Non-tech friendly mode: pick the best approach for the project and execute directly without asking A-or-B technical questions. */
  doFirstAskLess?: boolean;
  /** Turbo / YOLO mode: auto-opens workspace + outside-workspace scopes, while still obeying independent EDIT/DELETE/DB settings. */
  turboNoQuestion?: boolean;
}

export const DEFAULT_PERMISSION_POLICY: PermissionPolicy = {
  allowWorkspaceFiles: true,
  allowOutsideWorkspaceFiles: false,
  allowFileEdit: true,
  allowFileDelete: false,
  dbAccessMode: "readonly",
  doFirstAskLess: true,
  turboNoQuestion: false,
};

export interface EffectiveFilePermissions {
  read: true;
  workspaceScope: boolean;
  outsideScope: boolean;
  allowEdit: boolean;
  allowDelete: boolean;
  workspaceEdit: boolean;
  workspaceDelete: boolean;
  outsideEdit: boolean;
  outsideDelete: boolean;
}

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
    allowFileEdit:
      typeof raw?.allowFileEdit === "boolean"
        ? raw.allowFileEdit
        : DEFAULT_PERMISSION_POLICY.allowFileEdit,
    allowFileDelete:
      typeof raw?.allowFileDelete === "boolean"
        ? raw.allowFileDelete
        : DEFAULT_PERMISSION_POLICY.allowFileDelete,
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
 * Resolve effective file permissions:
 * - READ is always allowed.
 * - Turbo automatically enables both workspace & outside-workspace scopes,
 *   while independent EDIT and DELETE flags continue to apply strictly.
 */
export function resolveEffectiveFilePermissions(policy: PermissionPolicy): EffectiveFilePermissions {
  const turbo = policy.turboNoQuestion === true;
  const workspaceScope = turbo ? true : policy.allowWorkspaceFiles;
  const outsideScope = turbo ? true : policy.allowOutsideWorkspaceFiles;
  const allowEdit = policy.allowFileEdit !== false;
  const allowDelete = policy.allowFileDelete === true;
  return {
    read: true,
    workspaceScope,
    outsideScope,
    allowEdit,
    allowDelete,
    workspaceEdit: workspaceScope && allowEdit,
    workspaceDelete: workspaceScope && allowDelete,
    outsideEdit: outsideScope && allowEdit,
    outsideDelete: outsideScope && allowDelete,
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
  const eff = resolveEffectiveFilePermissions(policy);
  const formatScopeRuleVi = (scopeName: string, editOn: boolean, delOn: boolean): string => {
    if (editOn && delOn) {
      return `*** ${scopeName}: Luôn cho phép ĐỌC (READ); cho phép TẠO / SỬA (EDIT) và XÓA / DI CHUYỂN (DELETE) file/thư mục.`;
    }
    if (editOn && !delOn) {
      return `*** ${scopeName}: Luôn cho phép ĐỌC (READ) và TẠO / SỬA (EDIT) file/thư mục; KHÔNG được xóa/di chuyển file/thư mục (DELETE đang tắt).`;
    }
    if (!editOn && delOn) {
      return `*** ${scopeName}: Luôn cho phép ĐỌC (READ) và XÓA / DI CHUYỂN (DELETE) file/thư mục; KHÔNG được tạo mới hoặc sửa nội dung (EDIT đang tắt).`;
    }
    return `*** ${scopeName}: CHỈ cho phép ĐỌC (READ luôn mở); KHÔNG được tạo, sửa hoặc xóa file/thư mục.`;
  };
  const formatScopeRuleJa = (scopeName: string, editOn: boolean, delOn: boolean): string => {
    if (editOn && delOn) {
      return `*** ${scopeName}: 読み取り (READ) は常に許可。作成・編集 (EDIT) および削除・移動 (DELETE) を許可します。`;
    }
    if (editOn && !delOn) {
      return `*** ${scopeName}: 読み取り (READ) と作成・編集 (EDIT) を許可します。削除・移動 (DELETE) は禁止します。`;
    }
    if (!editOn && delOn) {
      return `*** ${scopeName}: 読み取り (READ) と削除・移動 (DELETE) を許可します。新規作成や内容編集 (EDIT) は禁止します。`;
    }
    return `*** ${scopeName}: 読み取り専用 (READ のみ常に許可)。作成・編集・削除は禁止します。`;
  };
  const formatScopeRuleEn = (scopeName: string, editOn: boolean, delOn: boolean): string => {
    if (editOn && delOn) {
      return `*** ${scopeName}: READ always allowed; allow creating/editing (EDIT) and deleting/moving (DELETE) files/folders.`;
    }
    if (editOn && !delOn) {
      return `*** ${scopeName}: READ always allowed; allow creating/editing (EDIT) files/folders; do NOT delete or move files/folders (DELETE is disabled).`;
    }
    if (!editOn && delOn) {
      return `*** ${scopeName}: READ always allowed; allow deleting/moving (DELETE) files/folders; do NOT create or edit file contents (EDIT is disabled).`;
    }
    return `*** ${scopeName}: READ-only (READ always allowed); do NOT create, edit, or delete files/folders.`;
  };

  if (mode === "vi") {
    const lines = [
      formatScopeRuleVi("Trong workspace hiện tại", eff.workspaceEdit, eff.workspaceDelete),
      formatScopeRuleVi("Ngoài workspace hiện tại", eff.outsideEdit, eff.outsideDelete),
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
        "*** CHẾ ĐỘ TURBO (NO-QUESTION / YOLO): KHÔNG dừng lại hỏi xác nhận; tự động mở phạm vi trong và ngoài workspace nhưng vẫn tuân thủ nghiêm ngặt tùy chọn độc lập EDIT, DELETE và DB ở trên."
      );
    }
    return lines;
  }
  if (mode === "ja") {
    const lines = [
      formatScopeRuleJa("現在のワークスペース内", eff.workspaceEdit, eff.workspaceDelete),
      formatScopeRuleJa("ワークスペース外", eff.outsideEdit, eff.outsideDelete),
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
        "*** TURBO (NO-QUESTION / YOLO) モード: 確認の質問で停止せず、ワークスペース内外の対象範囲を自動で有効化しますが、独立した EDIT / DELETE / DB 設定は厳密に遵守してください。"
      );
    }
    return lines;
  }
  const lines = [
    formatScopeRuleEn("Inside current workspace", eff.workspaceEdit, eff.workspaceDelete),
    formatScopeRuleEn("Outside current workspace", eff.outsideEdit, eff.outsideDelete),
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
      "*** TURBO (NO-QUESTION / YOLO) MODE: Do NOT pause for confirmation; workspace and outside-workspace scopes are auto-enabled while strictly obeying the independent EDIT, DELETE, and DB settings above."
    );
  }
  return lines;
}
