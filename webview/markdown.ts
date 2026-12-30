export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return escapeHtml(trimmed);
  }
  return null;
}

function renderInline(raw: string): string {
  // インラインコード内の記法が二重解釈されないよう先に退避する
  const tokens: string[] = [];
  let work = raw.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = tokens.length;
    tokens.push(`<code class="inline-code">${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  work = escapeHtml(work);

  // リンク: [ラベル](https://...)
  work = work.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, url: string) => {
    const safe = sanitizeHref(url);
    if (!safe) return label;
    return `<a href="${safe}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  // 太字・斜体・取り消し線
  work = work.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  work = work.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  work = work.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  work = work.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  // 退避したインラインコードを復元する
  work = work.replace(/\u0000CODE(\d+)\u0000/g, (_m, idxStr: string) => {
    return tokens[Number(idxStr)] ?? "";
  });

  return work;
}

/**
 * ストリーミング応答向けの軽量・XSS 対策済み Markdown レンダラー。
 * 生の HTML は変換前に必ずエスケープする。
 */
export function renderMarkdown(markdown: string, copyLabel: string = "Copy"): string {
  if (!markdown) return "";

  const normalized = markdown.replace(/\r\n/g, "\n");
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  const segments: Array<{ type: "text" | "code"; lang?: string; content: string }> = [];

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        type: "text",
        content: normalized.slice(lastIndex, match.index),
      });
    }
    segments.push({
      type: "code",
      lang: match[1] || "text",
      content: match[2],
    });
    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < normalized.length) {
    const tail = normalized.slice(lastIndex);
    // ストリーミング途中で未閉じのコードブロックも描画する
    const openFence = tail.match(/^([\s\S]*?)```([a-zA-Z0-9_+-]*)\n([\s\S]*)$/);
    if (openFence) {
      if (openFence[1]) {
        segments.push({ type: "text", content: openFence[1] });
      }
      segments.push({
        type: "code",
        lang: openFence[2] || "text",
        content: openFence[3],
      });
    } else {
      segments.push({ type: "text", content: tail });
    }
  }

  return segments
    .map((seg) => {
      if (seg.type === "code") {
        const lang = escapeHtml(seg.lang || "text");
        const codeHtml = escapeHtml(seg.content.replace(/\n$/, ""));
        return `<div class="code-block"><div class="code-header"><span class="code-lang">${lang}</span><button class="copy-code-btn" type="button">${escapeHtml(copyLabel)}</button></div><pre><code>${codeHtml}</code></pre></div>`;
      }
      return renderTextBlocks(seg.content);
    })
    .join("");
}

function renderTextBlocks(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      out.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      out.push("</ol>");
      inOl = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeLists();
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      closeLists();
      out.push("<hr />");
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      closeLists();
      out.push(`<blockquote>${renderInline(quote[1])}</blockquote>`);
      continue;
    }

    const ulMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        out.push("<ul>");
        inUl = true;
      }
      out.push(`<li>${renderInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        out.push("<ol>");
        inOl = true;
      }
      out.push(`<li>${renderInline(olMatch[1])}</li>`);
      continue;
    }

    if (!line.trim()) {
      closeLists();
      continue;
    }

    closeLists();
    out.push(`<p>${renderInline(line)}</p>`);
  }

  closeLists();
  return out.join("");
}
