/** 拡張ホストと Webview の双方から安全に利用できる純粋パス／URI 整形ユーティリティ */

/**
 * `text/uri-list` 形式の文字列から有効な URI／パス行を抽出する。
 */
export function parseUriListText(rawText: string): string[] {
  if (!rawText) return [];
  const results: string[] = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    results.push(trimmed);
  }
  return results;
}

/**
 * VS Code Explorer が出力する `resourceurls` (JSON 文字列配列) から URI 一覧を抽出する。
 */
export function parseResourceUrlsJson(rawJson: string): string[] {
  const trimmed = (rawJson || "").trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    const results: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string") {
        const s = item.trim();
        if (s) results.push(s);
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const candidate =
          (typeof obj.uri === "string" && obj.uri) ||
          (typeof obj.external === "string" && obj.external) ||
          (typeof obj.fsPath === "string" && obj.fsPath) ||
          (typeof obj.path === "string" && obj.path) ||
          "";
        if (candidate.trim()) results.push(candidate.trim());
      }
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * テキストエリアの指定選択範囲にパストークン群を前後の余白を整えて挿入する。
 */
export function insertPathsIntoPromptText(
  currentValue: string,
  selectionStart: number,
  selectionEnd: number,
  tokens: string[]
): { nextValue: string; nextCursor: number } {
  const cleanedTokens = Array.from(
    new Set(tokens.map((t) => t.trim()).filter(Boolean))
  );
  if (cleanedTokens.length === 0) {
    return { nextValue: currentValue, nextCursor: selectionEnd };
  }

  const start = Math.max(0, Math.min(selectionStart, currentValue.length));
  const end = Math.max(start, Math.min(selectionEnd, currentValue.length));
  const before = currentValue.slice(0, start);
  const after = currentValue.slice(end);

  const joined = cleanedTokens.join(" ");
  const needLeadingSpace = before.length > 0 && !/\s$/.test(before);
  const needTrailingSpace = after.length === 0 || !/^\s/.test(after);

  const insertion = `${needLeadingSpace ? " " : ""}${joined}${needTrailingSpace ? " " : ""}`;
  const nextValue = `${before}${insertion}${after}`;
  const nextCursor = before.length + insertion.length;
  return { nextValue, nextCursor };
}
