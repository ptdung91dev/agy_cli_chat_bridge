import { escapeHtml } from "../shared/domUtils.js";
import { LEAD_NODE_ID, type GraphEdge } from "./types.js";

interface BoxRect {
  l: number;
  r: number;
  t: number;
  b: number;
}

interface NodeRect extends BoxRect {
  cx: number;
  cy: number;
}

const EDGE_COLORS: Record<GraphEdge["type"], string> = {
  directive: "#4da3ff",
  result: "#6ec890",
  flow: "#6ec890",
  error: "#f07864",
  pending: "#71717d",
};

function safeCssEscape(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

function rectsOverlap(a: BoxRect, b: BoxRect): boolean {
  return !(a.r < b.l || a.l > b.r || a.b < b.t || a.t > b.b);
}

export interface DrawGraphEdgesOptions {
  stage: HTMLElement;
  svg: SVGSVGElement;
  edges: GraphEdge[];
  selectedNodeId: string | null;
}

export function drawGraphEdges(options: DrawGraphEdgesOptions): void {
  const { stage, svg, edges, selectedNodeId } = options;
  const stRect = stage.getBoundingClientRect();
  const W = stRect.width;
  const H = stRect.height;
  if (W <= 0 || H <= 0) return;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const rectOf = (id: string): NodeRect | null => {
    const el = stage.querySelector<HTMLElement>(`[data-h-node="${safeCssEscape(id)}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      l: r.left - stRect.left,
      r: r.right - stRect.left,
      t: r.top - stRect.top,
      b: r.bottom - stRect.top,
      cx: r.left - stRect.left + r.width / 2,
      cy: r.top - stRect.top + r.height / 2,
    };
  };

  let defs = `<defs>`;
  (Object.entries(EDGE_COLORS) as Array<[GraphEdge["type"], string]>).forEach(([k, col]) => {
    defs += `<marker id="h-arr-${k}" viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse"><path d="M1 1.2L7 4L1 6.8z" fill="${col}"></path></marker>`;
  });
  defs += `</defs>`;

  let out = defs;
  const laneOffsetLeft = new Map<string, number>();
  const laneOffsetRight = new Map<string, number>();
  const placedLabels: BoxRect[] = [];
  const seenGroupLabels = new Set<string>();

  const allObstacles: BoxRect[] = [];
  stage.querySelectorAll<HTMLElement>("[data-h-node], .h-tier-label").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    allObstacles.push({
      l: r.left - stRect.left - 3,
      r: r.right - stRect.left + 3,
      t: r.top - stRect.top - 2,
      b: r.bottom - stRect.top + 2,
    });
  });

  const isClearRect = (rect: BoxRect): boolean => {
    if (rect.l < 1 || rect.r > W - 1 || rect.t < 0 || rect.b > H) return false;
    for (const obs of allObstacles) {
      if (rectsOverlap(rect, obs)) return false;
    }
    for (const placed of placedLabels) {
      if (rectsOverlap(rect, placed)) return false;
    }
    return true;
  };

  const getTierRowBounds = (id: string) => {
    const el = stage.querySelector<HTMLElement>(`[data-h-node="${safeCssEscape(id)}"]`);
    const group = el?.closest<HTMLElement>(".h-tier-group");
    const labelEl = group?.querySelector<HTMLElement>(".h-tier-label");
    const rowEl = group?.querySelector<HTMLElement>(".h-tier-row");
    const labelRect = labelEl?.getBoundingClientRect();
    const rowRect = rowEl?.getBoundingClientRect();
    return {
      labelTop: labelRect ? labelRect.top - stRect.top : null,
      rowTop: rowRect ? rowRect.top - stRect.top : null,
    };
  };

  const tryPlaceLabel = (
    cx: number,
    cy: number,
    text: string,
    col: string,
    candidates?: Array<{ x: number; y: number }>
  ): boolean => {
    const padW = Math.max(36, text.length * 6.2 + 12);
    const h = 15;
    const tries = candidates || [{ x: cx, y: cy }];
    for (const pt of tries) {
      const rect: BoxRect = {
        l: pt.x - padW / 2,
        r: pt.x + padW / 2,
        t: pt.y - h / 2,
        b: pt.y + h / 2,
      };
      if (isClearRect(rect)) {
        placedLabels.push(rect);
        out += `<rect x="${rect.l}" y="${rect.t}" width="${padW}" height="${h}" rx="3" fill="var(--vscode-editor-background, #141416)" stroke="${col}" stroke-width="0.9"></rect>`;
        out += `<text x="${pt.x}" y="${pt.y + 3.5}" text-anchor="middle" fill="${col}" font-size="10" font-family="var(--ag-mono, monospace)" font-weight="600">${escapeHtml(text)}</text>`;
        return true;
      }
    }
    return false;
  };

  // Track horizontal fan-out/fan-in offsets per target node so multiple edges never overlap
  const dirTargetOffsets = new Map<string, number>();
  const flowColEl = stage.querySelector<HTMLElement>(".h-flow-col");
  const flowColRect = flowColEl?.getBoundingClientRect();
  const flowColLeft = flowColRect ? flowColRect.left - stRect.left : null;
  const leadNodeRect = rectOf(LEAD_NODE_ID);
  const hasSideBySideLead = Boolean(
    leadNodeRect && flowColLeft !== null && flowColLeft > leadNodeRect.r + 12
  );
  const spineGutterX =
    hasSideBySideLead && leadNodeRect && flowColLeft !== null
      ? (leadNodeRect.r + flowColLeft) / 2
      : null;

  edges.forEach((e) => {
    const a = rectOf(e.from);
    const b = rectOf(e.to);
    if (!a || !b) return;

    const col = EDGE_COLORS[e.type];
    const isRelated = !selectedNodeId || e.from === selectedNodeId || e.to === selectedNodeId;
    const cls = isRelated ? "h-edge-group is-hi" : "h-edge-group is-dim";
    let d = "";
    let lx = 0;
    let ly = 0;
    let labelCandidates: Array<{ x: number; y: number }> | undefined;
    let labelDedupKey: string | null = null;

    if (hasSideBySideLead && spineGutterX !== null && (e.from === LEAD_NODE_ID || e.to === LEAD_NODE_ID)) {
      const isFromLead = e.from === LEAD_NODE_ID;
      const workerRect = isFromLead ? b : a;
      const workerId = isFromLead ? e.to : e.from;
      const workerEl = stage.querySelector<HTMLElement>(`[data-h-node="${safeCssEscape(workerId)}"]`);
      const rowEl = workerEl?.closest(".h-tier-row");
      let isLeftmostInRow = true;
      if (rowEl && workerEl) {
        for (const sib of Array.from(rowEl.querySelectorAll<HTMLElement>("[data-h-node]"))) {
          if (sib === workerEl) continue;
          const sibRect = sib.getBoundingClientRect();
          const sameVisualRow = Math.abs(sibRect.top - (workerRect.t + stRect.top)) < 16;
          if (sameVisualRow && sibRect.left < workerRect.l + stRect.left - 4) {
            isLeftmostInRow = false;
            break;
          }
        }
      }
      const { labelTop } = getTierRowBounds(workerId);
      const slotKey = `${workerId}:${isFromLead ? "in" : "out"}`;
      const idx = (isFromLead ? laneOffsetLeft : laneOffsetRight).size;
      (isFromLead ? laneOffsetLeft : laneOffsetRight).set(slotKey, idx);
      const xBus = isFromLead
        ? Math.max((leadNodeRect?.r ?? 0) + 6, spineGutterX - 4 - (idx % 2) * 3)
        : Math.min((flowColLeft ?? W) - 6, spineGutterX + 4 + (idx % 2) * 3);
      const leadY = a.cy + (isFromLead ? -8 : 8) + ((idx % 3) - 1) * 4;
      const padW = e.label ? Math.max(36, e.label.length * 6.2 + 12) : 40;

      if (isFromLead) {
        if (isLeftmostInRow) {
          const targetY = workerRect.cy - 6;
          d = `M ${a.r} ${leadY} L ${xBus} ${leadY} L ${xBus} ${targetY} L ${workerRect.l - 2} ${targetY}`;
          lx = workerRect.l - padW / 2 - 4;
          ly = targetY - 9;
          labelCandidates = [
            { x: xBus, y: targetY - 11 },
            { x: xBus, y: leadY - 11 },
          ];
        } else {
          const turnY = Math.max(12, (labelTop ?? workerRect.t) - 16);
          const slotIdx = dirTargetOffsets.get(workerId) ?? 0;
          dirTargetOffsets.set(workerId, slotIdx + 1);
          const targetX = workerRect.cx - 12 + slotIdx * 5;
          d = `M ${a.r} ${leadY} L ${xBus} ${leadY} L ${xBus} ${turnY} L ${targetX} ${turnY} L ${targetX} ${workerRect.t - 2}`;
          lx = (xBus + targetX) / 2;
          ly = turnY - 9;
          labelDedupKey = `dir:side:${Math.round(turnY / 16)}:${e.label || ""}`;
          labelCandidates = [
            { x: targetX, y: turnY - 10 },
            { x: xBus, y: turnY - 10 },
          ];
        }
      } else {
        if (isLeftmostInRow) {
          const exitY = workerRect.cy + 6;
          const bLeadY = b.cy + 8 + ((idx % 3) - 1) * 4;
          d = `M ${workerRect.l} ${exitY} L ${xBus} ${exitY} L ${xBus} ${bLeadY} L ${b.r + 2} ${bLeadY}`;
          lx = xBus;
          ly = exitY - 10;
          labelCandidates = [
            { x: xBus, y: exitY - 11 },
            { x: xBus, y: exitY + 11 },
          ];
        } else {
          const turnY = Math.max(12, (labelTop ?? workerRect.t) - 10);
          const bLeadY = b.cy + 8 + ((idx % 3) - 1) * 4;
          d = `M ${workerRect.cx + 12} ${workerRect.t} L ${workerRect.cx + 12} ${turnY} L ${xBus} ${turnY} L ${xBus} ${bLeadY} L ${b.r + 2} ${bLeadY}`;
          lx = (xBus + workerRect.cx) / 2;
          ly = turnY - 9;
          labelDedupKey = `res:side:${Math.round(turnY / 16)}:${e.label || ""}`;
          labelCandidates = [
            { x: workerRect.cx, y: turnY - 10 },
            { x: xBus, y: turnY - 10 },
          ];
        }
      }
    } else if (e.lane === "left") {
      const idx = laneOffsetLeft.size;
      laneOffsetLeft.set(`${e.from}->${e.to}`, idx);
      const xBus = Math.max(5, 7 + (idx % 2) * 3);
      const { labelTop } = getTierRowBounds(e.from);
      const exitY = a.cy;
      d = `M ${a.l} ${exitY} L ${xBus} ${exitY} L ${xBus} ${b.cy} L ${b.l - 2} ${b.cy}`;
      const padW = e.label ? Math.max(36, e.label.length * 6.2 + 12) : 40;
      lx = xBus + padW / 2 + 5;
      ly = exitY - 10;
      labelCandidates = [
        { x: lx, y: exitY - 10 },
        { x: lx, y: exitY + 10 },
        ...(labelTop !== null ? [{ x: lx, y: labelTop - 9 }] : []),
      ];
    } else if (e.lane === "right") {
      const idx = laneOffsetRight.size;
      laneOffsetRight.set(`${e.from}->${e.to}`, idx);
      const xBus = Math.min(W - 5, W - 7 - (idx % 2) * 3);
      const { labelTop } = getTierRowBounds(e.from);
      const exitY = a.cy;
      d = `M ${a.r} ${exitY} L ${xBus} ${exitY} L ${xBus} ${b.cy} L ${b.r + 2} ${b.cy}`;
      const padW = e.label ? Math.max(36, e.label.length * 6.2 + 12) : 40;
      lx = xBus - padW / 2 - 5;
      ly = exitY - 10;
      labelCandidates = [
        { x: lx, y: exitY - 10 },
        { x: lx, y: exitY + 10 },
        ...(labelTop !== null ? [{ x: lx, y: labelTop - 9 }] : []),
      ];
    } else if (e.lane === "left-in" || e.lane === "right-in") {
      // Route strictly in the side gutter and across the empty gap ABOVE the target tier label,
      // then drop vertically into the target card top edge so sibling cards are NEVER crossed.
      const isLeft = e.lane === "left-in";
      const xBus = isLeft ? 15 : W - 15;
      const startX = isLeft ? a.l + 10 : a.r - 10;
      const { labelTop, rowTop } = getTierRowBounds(e.to);
      const safeAnchorTop = Math.min(labelTop ?? b.t, rowTop ?? b.t, b.t);
      const turnY = Math.max(a.b + 8, safeAnchorTop - 24);
      const slotIdx = dirTargetOffsets.get(e.to) ?? 0;
      dirTargetOffsets.set(e.to, slotIdx + 1);
      const targetX = b.cx + (isLeft ? -18 : 18) + slotIdx * 5;
      d = `M ${startX} ${a.b} L ${startX} ${a.b + 7} L ${xBus} ${a.b + 7} L ${xBus} ${turnY} L ${targetX} ${turnY} L ${targetX} ${b.t - 2}`;
      const padW = e.label ? Math.max(36, e.label.length * 6.2 + 12) : 44;
      lx = isLeft ? xBus + padW / 2 + 6 : xBus - padW / 2 - 6;
      ly = turnY - 9;
      labelDedupKey = `dir:${e.lane}:${Math.round(turnY / 16)}:${e.label || ""}`;
      labelCandidates = [
        { x: lx, y: turnY },
        { x: isLeft ? b.l + padW / 2 : b.r - padW / 2, y: turnY },
      ];
    } else if (Math.abs(a.cy - b.cy) < 12) {
      if (a.cx < b.cx) {
        d = `M ${a.r} ${a.cy} L ${b.l - 2} ${b.cy}`;
        lx = (a.r + b.l) / 2;
      } else {
        d = `M ${a.l} ${a.cy} L ${b.r + 2} ${b.cy}`;
        lx = (a.l + b.r) / 2;
      }
      ly = a.cy - 10;
    } else {
      // Place the horizontal fan-out/fan-in bus cleanly ABOVE the target tier label (never across it).
      // For multi-tier skip edges (e.g. T1 -> T5), hug the gap just above the target tier so the
      // horizontal bend never cuts across an intermediate row.
      const { labelTop } = getTierRowBounds(e.to);
      const gapTop = a.b + 10;
      const gapBottom = labelTop !== null ? labelTop - 6 : b.t - 8;
      const isMultiTier = b.t - a.b > 110;
      const busY =
        gapBottom > gapTop
          ? isMultiTier
            ? Math.max(gapTop, gapBottom - 6)
            : (gapTop + gapBottom) / 2
          : labelTop !== null
          ? Math.max(a.b + 4, labelTop - 6)
          : (a.b + b.t) / 2;
      d = `M ${a.cx} ${a.b} L ${a.cx} ${busY} L ${b.cx} ${busY} L ${b.cx} ${b.t - 2}`;
      lx = (a.cx + b.cx) / 2;
      ly = busY;
      labelDedupKey = `flow:${e.to}:${e.type}:${e.label || ""}`;
      labelCandidates = [
        { x: lx, y: busY },
        { x: b.cx, y: busY },
        { x: a.cx, y: busY },
      ];
    }

    const dashed = e.type === "pending" || e.type === "error";
    const sw = e.type === "directive" || e.type === "error" ? 1.5 : 1.25;
    out += `<g class="${cls}">`;
    out += `<path d="${d}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"${dashed ? ' stroke-dasharray="4 3"' : ""}${e.anim ? ' class="h-edge-anim"' : ""} marker-end="url(#h-arr-${e.type})"></path>`;
    const isBusLane =
      e.lane === "left" ||
      e.lane === "right" ||
      e.lane === "left-in" ||
      e.lane === "right-in";
    const allowLabel =
      Boolean(e.label) &&
      (!isBusLane || W >= 340) &&
      (isRelated || e.type === "directive" || e.type === "error" || e.type === "pending") &&
      (!labelDedupKey || !seenGroupLabels.has(labelDedupKey));
    if (allowLabel && e.label) {
      const placed = tryPlaceLabel(lx, ly, e.label, col, labelCandidates);
      if (placed && labelDedupKey) {
        seenGroupLabels.add(labelDedupKey);
      }
    }
    out += `</g>`;
  });

  svg.innerHTML = out;
}
