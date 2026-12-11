"use strict";

let judgeCatalogRequest;
const effortNames = {none:"없음", minimal:"최소", low:"낮음", medium:"보통", high:"높음", xhigh:"매우 높음",
  max:"최대", ultra:"울트라"};

function judgeEffortLabel(effort) {
  return effortNames[effort] ? effortNames[effort] + " (" + effort + ")" : effort;
}

class CodexJudgePicker extends HTMLElement {
  #selection = {model:null, reasoning_effort:null};
  #catalog = {models:[]};

  get value() { return {...this.#selection}; }
  set value(value) {
    this.#selection = {model:value?.model || null, reasoning_effort:value?.reasoning_effort || null};
    if (this.modelSelect) this.renderOptions();
  }

  connectedCallback() {
    if (this.modelSelect) return;
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = "최종 판정 에이전트";
    group.append(legend);
    const fields = document.createElement("div");
    fields.className = "judge-fields";
    const select = (caption) => {
      const label = document.createElement("label");
      const control = document.createElement("select");
      label.append(caption, control); fields.append(label);
      return control;
    };
    this.modelSelect = select("Codex 모델");
    this.effortSelect = select("추론 강도");
    this.modelSelect.addEventListener("change", () => {
      this.value = {model:this.modelSelect.value};
    });
    this.effortSelect.addEventListener("change", () => {
      this.#selection.reasoning_effort = this.effortSelect.value || null;
    });
    this.notice = document.createElement("small");
    this.notice.setAttribute("role", "status");
    group.append(fields, this.notice); this.append(group);
    this.renderOptions();
    this.loadCatalog();
  }

  async loadCatalog() {
    this.notice.textContent = "모델 목록을 불러오는 중…";
    try {
      judgeCatalogRequest ??= fetch("/api/codex/models").then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Codex 모델 목록을 불러오지 못했습니다.");
        return data;
      }).catch(error => { judgeCatalogRequest = null; throw error; });
      this.#catalog = await judgeCatalogRequest;
      this.notice.textContent = "";
    } catch (error) {
      const retry = document.createElement("button");
      retry.type = "button"; retry.className = "text-button"; retry.textContent = "다시 조회";
      retry.addEventListener("click", () => this.loadCatalog());
      this.notice.replaceChildren(error.message + " ", retry);
    }
    this.renderOptions();
  }

  renderOptions() {
    const {models, default_model} = this.#catalog;
    const {model, reasoning_effort:effort} = this.#selection;
    const entry = models.find(item => item.id === (model || default_model));
    const defaultLabel = default_model ? "서버 기본값 · " + default_model : "Codex 기본 모델";
    this.modelSelect.replaceChildren(new Option(defaultLabel, ""), ...models.map(m => new Option(m.label, m.id)));
    if (model && !entry) this.modelSelect.add(new Option(model + " · 저장된 선택", model));
    this.modelSelect.value = model || "";
    const autoEffort = entry?.default_effort ? "모델 기본값 · " + judgeEffortLabel(entry.default_effort)
      : model || default_model ? "모델 기본값" : "모델 선택 후 변경";
    this.effortSelect.replaceChildren(new Option(autoEffort, ""),
      ...(entry?.efforts || []).map(id => new Option(judgeEffortLabel(id), id)));
    if (effort && !entry?.efforts.includes(effort)) this.effortSelect.add(new Option(effort + " · 저장된 선택", effort));
    this.effortSelect.value = effort || "";
    this.effortSelect.disabled = !entry?.efforts.length;
  }
}

customElements.define("codex-judge-picker", CodexJudgePicker);
