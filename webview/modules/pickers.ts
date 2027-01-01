import type { ModeOption, ModelOption, ReplyLanguageMode } from "../../src/shared/types.js";
import { t } from "../../src/shared/i18n.js";
import { groupModelsByFamily } from "../../src/shared/chatFeatures.js";
import { clampMenuIntoViewport, escapeHtml } from "../shared/domUtils.js";
import {
  PICKER_CHECK_SVG,
  PICKER_GLOBE_SVG,
  type WebviewContext,
} from "./state.js";

export interface PickersCallbacks {
  renderReplyLanguageUI: () => void;
  applyUiLocaleToDom: () => void;
  closeAllOverlays: () => void;
  openSettingsPanel: (tab: "general" | "skills", skipGeminiMdRefresh?: boolean) => void;
  updateActiveModelIndicator: (runningLabel?: string) => void;
  isHarnessRunning: () => boolean;
  showHarnessNotice: (message: string, level: "info" | "warn" | "error") => void;
}

export function createPickersController(ctx: WebviewContext, callbacks: PickersCallbacks) {
  const { dom, state, post, getUiLocale } = ctx;

  function getLangOptions(): Array<{ value: ReplyLanguageMode; label: string; desc: string }> {
    const loc = getUiLocale();
    return [
      { value: "en", label: t(loc, "langLabelEn"), desc: t(loc, "langDescEn") },
      { value: "vi", label: t(loc, "langLabelVi"), desc: t(loc, "langDescVi") },
      { value: "ja", label: t(loc, "langLabelJa"), desc: t(loc, "langDescJa") },
      { value: "custom", label: t(loc, "langLabelCustom"), desc: t(loc, "langDescCustom") },
    ];
  }

  function getLangDisplayLabel(mode: ReplyLanguageMode): string {
    const loc = getUiLocale();
    if (mode === "vi") return t(loc, "langLabelVi");
    if (mode === "ja") return t(loc, "langLabelJa");
    if (mode === "custom") return t(loc, "langLabelCustom");
    return t(loc, "langLabelEn");
  }

  function closeLangMenu(): void {
    dom.langMenu.classList.add("hidden");
    dom.langPickerBtn.setAttribute("aria-expanded", "false");
  }

  function renderLangPicker(): void {
    const loc = getUiLocale();
    const options = getLangOptions();
    const active = options.find((o) => o.value === state.replyLanguageState.mode) || options[0];
    dom.langPickerLabel.textContent = active.label;
    dom.langPickerBtn.title = t(loc, "langPickerLabelTitle", { label: active.label });

    dom.langMenu.innerHTML = `
      <div class="mode-menu-header">${escapeHtml(t(loc, "langMenuHeader"))}</div>
      ${options.map((opt) => {
        const isActive = opt.value === active.value;
        return `
          <button type="button" class="mode-menu-item${isActive ? " is-active" : ""}" data-lang-value="${opt.value}" role="option" aria-selected="${isActive}">
            <span class="mode-item-icon">${PICKER_GLOBE_SVG}</span>
            <span class="mode-item-body">
              <span class="mode-item-name">${escapeHtml(opt.label)}</span>
              <span class="mode-item-desc">${escapeHtml(opt.desc)}</span>
            </span>
            <span class="mode-item-check">${isActive ? PICKER_CHECK_SVG : ""}</span>
          </button>
        `;
      }).join("")}
    `;

    dom.langMenu.querySelectorAll<HTMLButtonElement>("[data-lang-value]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.getAttribute("data-lang-value") as ReplyLanguageMode | null;
        closeLangMenu();
        if (nextMode && nextMode !== state.replyLanguageState.mode) {
          state.replyLanguageState = { ...state.replyLanguageState, mode: nextMode };
          callbacks.renderReplyLanguageUI();
          callbacks.applyUiLocaleToDom();
          post({ type: "setReplyLanguage", mode: nextMode });
          if (nextMode === "custom" && !state.replyLanguageState.custom.trim()) {
            callbacks.closeAllOverlays();
            callbacks.openSettingsPanel("general", true);
            dom.settingsCustomLangInput.focus();
          }
        }
      });
    });
  }

  function getModeIconSvg(modeId: string): string {
    if (modeId === "turbo") {
      return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.2 1.8L3.4 9h4.1l-.7 5.2L12.6 7H8.5l.7-5.2Z"/></svg>`;
    }
    if (modeId === "yolo" || modeId === "auto") {
      return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8l5 2v4c0 3.2-2.1 5.6-5 6.5-2.9-.9-5-3.3-5-6.5v-4l5-2Z"/><path d="M8 5.2v3.3M8 10.6h.01"/></svg>`;
    }
    if (modeId === "accept-edits" || modeId === "autoEdit" || modeId === "auto_edit") {
      return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.6 2.4a1.6 1.6 0 0 1 2.2 2.2L5.6 12.8l-3 .8.8-3 8.2-8.2Z"/></svg>`;
    }
    if (modeId === "plan") {
      return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 2.5h9v11h-9zM6 6h4M6 8.5h4M6 11h2.5"/></svg>`;
    }
    return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.4"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`;
  }

  function getModeDescription(mode: ModeOption): string {
    const loc = getUiLocale();
    switch (mode.id) {
      case "default":
        return t(loc, "modeDescDefault");
      case "accept-edits":
      case "autoEdit":
      case "auto_edit":
        return t(loc, "modeDescAcceptEdits");
      case "auto":
        return t(loc, "modeDescAuto");
      case "turbo":
        return t(loc, "modeDescTurbo");
      case "yolo":
        return t(loc, "modeDescYolo");
      case "plan":
        return t(loc, "modeDescPlan");
      default:
        return mode.description || t(loc, "modeDescFallback");
    }
  }

  function closeModeMenu(): void {
    dom.modeMenu.classList.add("hidden");
    dom.modePickerBtn.setAttribute("aria-expanded", "false");
  }

  function renderModePicker(): void {
    const loc = getUiLocale();
    const modeList =
      state.availableModes.length > 0
        ? state.availableModes
        : [{ id: state.currentModeIdState || "auto", name: state.currentModeIdState === "default" ? "Default" : state.currentModeIdState === "accept-edits" ? "Accept edits" : state.currentModeIdState === "turbo" ? "Turbo" : state.currentModeIdState === "plan" ? "Plan" : "Auto" }];
    const active =
      modeList.find((m) => m.id === state.currentModeIdState) || modeList[0];

    dom.modePickerIcon.innerHTML = getModeIconSvg(active.id);
    dom.modePickerLabel.textContent = active.name || active.id;
    dom.modePickerBtn.classList.toggle("is-turbo", active.id === "turbo" || active.id === "yolo");
    dom.modePickerBtn.title = t(loc, "modePickerLabelTitle", {
      label: active.name || active.id,
      desc: getModeDescription(active),
    });

    const checkSvg = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>`;
    dom.modeMenu.innerHTML = `
      <div class="mode-menu-header">${escapeHtml(t(loc, "modeMenuHeader"))}</div>
      ${modeList
        .map((mode) => {
          const isActive = mode.id === active.id;
          return `
            <button type="button" class="mode-menu-item${isActive ? " is-active" : ""}" data-mode-id="${escapeHtml(mode.id)}" role="option" aria-selected="${isActive}">
              <span class="mode-item-icon">${getModeIconSvg(mode.id)}</span>
              <span class="mode-item-body">
                <span class="mode-item-name">${escapeHtml(mode.name || mode.id)}</span>
                <span class="mode-item-desc">${escapeHtml(getModeDescription(mode))}</span>
              </span>
              <span class="mode-item-check">${isActive ? checkSvg : ""}</span>
            </button>
          `;
        })
        .join("")}
    `;

    dom.modeMenu.querySelectorAll<HTMLButtonElement>("[data-mode-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextModeId = btn.getAttribute("data-mode-id");
        closeModeMenu();
        if (nextModeId && nextModeId !== state.currentModeIdState) {
          state.currentModeIdState = nextModeId;
          renderModePicker();
          post({ type: "setMode", modeId: nextModeId });
        }
      });
    });
  }

  function closeModelMenu(): void {
    dom.modelMenu.classList.add("hidden");
    dom.modelPickerBtn.setAttribute("aria-expanded", "false");
  }

  function closeTeamModelMenus(): void {
    dom.teamLeadModelMenu?.classList.add("hidden");
    dom.teamLeadModelBtn?.setAttribute("aria-expanded", "false");
    dom.teamWorkerModelMenu?.classList.add("hidden");
    dom.teamWorkerModelBtn?.setAttribute("aria-expanded", "false");
  }

  function buildGroupedModelMenuHtml(list: ModelOption[], activeId: string, headerText: string): string {
    const groups = groupModelsByFamily(list);
    return `
      <div class="mode-menu-header">${escapeHtml(headerText)}</div>
      ${groups
        .map((g) => {
          if (g.variants.length === 1 && !g.variants[0].shortLabel) {
            const m = g.variants[0].model;
            const isActive = m.modelId === activeId;
            return `
              <button type="button" class="mode-menu-item${isActive ? " is-active" : ""}" data-model-id="${escapeHtml(m.modelId)}" role="option" aria-selected="${isActive}">
                <span class="mode-item-icon model-menu-spark">✦</span>
                <span class="mode-item-body">
                  <span class="mode-item-name">${escapeHtml(g.family)}</span>
                  ${m.description ? `<span class="mode-item-desc">${escapeHtml(m.description)}</span>` : ""}
                </span>
                <span class="mode-item-check">${isActive ? PICKER_CHECK_SVG : ""}</span>
              </button>
            `;
          }
          const familyActive = g.variants.some((v) => v.model.modelId === activeId);
          return `
            <div class="model-group-row${familyActive ? " is-active" : ""}">
              <div class="model-group-head">
                <span class="model-menu-spark">✦</span>
                <span class="model-group-name">${escapeHtml(g.family)}</span>
              </div>
              <div class="model-variant-pills">
                ${g.variants
                  .map((v) => {
                    const isActive = v.model.modelId === activeId;
                    return `<button type="button" class="model-variant-pill${isActive ? " is-active" : ""}" data-model-id="${escapeHtml(v.model.modelId)}" role="option" aria-selected="${isActive}" title="${escapeHtml(v.model.displayName || v.model.name || v.model.modelId)}">${escapeHtml(v.shortLabel || v.model.modelId)}</button>`;
                  })
                  .join("")}
              </div>
            </div>
          `;
        })
        .join("")}
    `;
  }

  function formatTeamModelShortLabel(m: ModelOption): string {
    const full = m.displayName || m.name || m.modelId;
    return full.replace(/^Gemini\s+(?:4\s+)?/i, "").trim() || full;
  }

  function getTeamModelCandidates(): ModelOption[] {
    const list: ModelOption[] = state.availableModels.filter((m) => m.modelId !== "auto").map((m) => ({ ...m }));
    const friendlyNames: Record<string, string> = {
      "gemini-4-neon-medium": "Gemini 4 Neon (Medium)",
      "gemini-helium-high": "Gemini Helium (High)",
    };
    const ensureModel = (id: string) => {
      const trimmed = id.trim();
      if (!trimmed) return;
      if (!list.some((m) => m.modelId === trimmed)) {
        const label = friendlyNames[trimmed] || trimmed;
        list.push({ modelId: trimmed, name: label, displayName: label });
      }
    };
    if (list.length === 0) {
      ensureModel("gemini-4-neon-medium");
      ensureModel("gemini-helium-high");
    }
    ensureModel(state.teamLeadModelId);
    ensureModel(state.teamWorkerModelId);
    return list;
  }

  function renderTeamModelPickers(): void {
    const loc = getUiLocale();
    const list = getTeamModelCandidates();

    const renderOne = (
      role: "lead" | "worker",
      btn: HTMLButtonElement | null,
      labelEl: HTMLElement | null,
      menuEl: HTMLElement | null,
      selectedId: string,
      headerKey: "teamLeadModelHeader" | "teamWorkerModelHeader"
    ) => {
      if (!btn || !labelEl || !menuEl) return;
      const active = list.find((m) => m.modelId === selectedId) || list[0];
      const fullName = active.displayName || active.name || active.modelId;
      labelEl.textContent = formatTeamModelShortLabel(active);
      btn.title = `${t(loc, headerKey)}: ${fullName}`;
      menuEl.innerHTML = buildGroupedModelMenuHtml(list, active.modelId, t(loc, headerKey));
      menuEl.querySelectorAll<HTMLButtonElement>("[data-model-id]").forEach((optBtn) => {
        optBtn.addEventListener("click", () => {
          const nextId = optBtn.getAttribute("data-model-id");
          closeTeamModelMenus();
          if (!nextId) return;
          if (role === "lead" && nextId !== state.teamLeadModelId) {
            state.teamLeadModelId = nextId;
            renderTeamModelPickers();
            post({ type: "orchestratorSetModels", leadModel: nextId });
            if (callbacks.isHarnessRunning()) {
              const curLoc = getUiLocale();
              callbacks.showHarnessNotice(
                curLoc === "vi"
                  ? "Model Điều phối mới sẽ áp dụng từ lượt chạy hoặc Resume kế tiếp."
                  : curLoc === "ja"
                  ? "新しい統括モデルは次回実行または再開時から適用されます。"
                  : "New Lead model will apply on the next run or resume.",
                "info"
              );
            }
          } else if (role === "worker" && nextId !== state.teamWorkerModelId) {
            state.teamWorkerModelId = nextId;
            renderTeamModelPickers();
            post({ type: "orchestratorSetModels", workerModel: nextId });
            if (callbacks.isHarnessRunning()) {
              const curLoc = getUiLocale();
              callbacks.showHarnessNotice(
                curLoc === "vi"
                  ? "Model Thực thi mới sẽ áp dụng từ lượt chạy hoặc Resume kế tiếp."
                  : curLoc === "ja"
                  ? "新しい実行モデルは次回実行または再開時から適用されます。"
                  : "New Worker model will apply on the next run or resume.",
                "info"
              );
            }
          }
        });
      });
    };

    renderOne("lead", dom.teamLeadModelBtn, dom.teamLeadModelLabel, dom.teamLeadModelMenu, state.teamLeadModelId, "teamLeadModelHeader");
    renderOne("worker", dom.teamWorkerModelBtn, dom.teamWorkerModelLabel, dom.teamWorkerModelMenu, state.teamWorkerModelId, "teamWorkerModelHeader");
  }

  function renderModelPicker(): void {
    const list =
      state.availableModels.length > 0
        ? state.availableModels
        : [{ modelId: state.currentModelId || "auto", name: state.currentModelId || "Auto" }];
    const active = list.find((m) => m.modelId === state.currentModelId) || list[0];
    const activeLabel = active.displayName || active.name || active.modelId;

    dom.modelPickerLabel.textContent = activeLabel;
    dom.modelPickerBtn.title = `${t(getUiLocale(), "modelMenuHeader")}: ${activeLabel}${active.description ? ` (${active.description})` : ""}`;
    dom.modelMenu.innerHTML = buildGroupedModelMenuHtml(list, active.modelId, t(getUiLocale(), "modelMenuHeader"));

    dom.modelMenu.querySelectorAll<HTMLButtonElement>("[data-model-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextModelId = btn.getAttribute("data-model-id");
        closeModelMenu();
        if (nextModelId && nextModelId !== state.currentModelId) {
          state.currentModelId = nextModelId;
          renderModelPicker();
          callbacks.updateActiveModelIndicator();
          post({ type: "setModel", modelId: nextModelId });
        }
      });
    });
  }

  function renderModelAndModeSelects(
    models: ModelOption[],
    activeModelId: string,
    modes: ModeOption[],
    currentModeId: string
  ): void {
    state.availableModels = models;
    state.currentModelId = activeModelId || "auto";
    renderModelPicker();
    renderTeamModelPickers();

    state.availableModes = modes;
    state.currentModeIdState = currentModeId || "auto";
    renderModePicker();

    callbacks.updateActiveModelIndicator();
  }

  function bindEvents(): void {
    dom.langPickerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dom.attachMenu.classList.add("hidden");
      closeModeMenu();
      closeModelMenu();
      closeTeamModelMenus();
      const willOpen = dom.langMenu.classList.contains("hidden");
      if (willOpen) {
        renderLangPicker();
        dom.langMenu.classList.remove("hidden");
        dom.langPickerBtn.setAttribute("aria-expanded", "true");
      } else {
        closeLangMenu();
      }
    });

    dom.modePickerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dom.attachMenu.classList.add("hidden");
      closeModelMenu();
      closeTeamModelMenus();
      closeLangMenu();
      const willOpen = dom.modeMenu.classList.contains("hidden");
      if (willOpen) {
        renderModePicker();
        dom.modeMenu.classList.remove("hidden");
        dom.modePickerBtn.setAttribute("aria-expanded", "true");
      } else {
        closeModeMenu();
      }
    });

    dom.teamLeadModelBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      dom.attachMenu.classList.add("hidden");
      closeModeMenu();
      closeModelMenu();
      closeLangMenu();
      const willOpen = dom.teamLeadModelMenu?.classList.contains("hidden");
      closeTeamModelMenus();
      if (willOpen && dom.teamLeadModelMenu) {
        renderTeamModelPickers();
        dom.teamLeadModelMenu.classList.remove("hidden");
        clampMenuIntoViewport(dom.teamLeadModelMenu);
        dom.teamLeadModelBtn?.setAttribute("aria-expanded", "true");
      }
    });

    dom.teamWorkerModelBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      dom.attachMenu.classList.add("hidden");
      closeModeMenu();
      closeModelMenu();
      closeLangMenu();
      const willOpen = dom.teamWorkerModelMenu?.classList.contains("hidden");
      closeTeamModelMenus();
      if (willOpen && dom.teamWorkerModelMenu) {
        renderTeamModelPickers();
        dom.teamWorkerModelMenu.classList.remove("hidden");
        clampMenuIntoViewport(dom.teamWorkerModelMenu);
        dom.teamWorkerModelBtn?.setAttribute("aria-expanded", "true");
      }
    });

    dom.modelPickerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dom.attachMenu.classList.add("hidden");
      closeModeMenu();
      closeTeamModelMenus();
      closeLangMenu();
      const willOpen = dom.modelMenu.classList.contains("hidden");
      if (willOpen) {
        renderModelPicker();
        dom.modelMenu.classList.remove("hidden");
        dom.modelPickerBtn.setAttribute("aria-expanded", "true");
      } else {
        closeModelMenu();
      }
    });
  }

  return {
    getLangDisplayLabel,
    closeLangMenu,
    renderLangPicker,
    closeModeMenu,
    renderModePicker,
    closeModelMenu,
    closeTeamModelMenus,
    renderTeamModelPickers,
    renderModelPicker,
    renderModelAndModeSelects,
    bindEvents,
  };
}
