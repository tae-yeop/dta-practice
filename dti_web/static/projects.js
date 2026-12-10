"use strict";

const byId = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const dialog = byId("create-dialog");
const dateFormat = new Intl.DateTimeFormat("ko-KR", {year:"numeric",month:"short",day:"numeric"});
const runTime = new Intl.DateTimeFormat("ko-KR", {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
const statuses = {success:"완료",partial:"일부 완료",error:"실패",queued:"대기 중",running:"실행 중"};
const resource = byId("resource-dialog");
let modelRequest;

function node(tag, label, className) {
  const item = document.createElement(tag);
  item.textContent = label;
  if (className) item.className = className;
  return item;
}

function workbenchUrl(id) {
  const url = new URL("/projects/" + encodeURIComponent(id), location.origin);
  if (params.get("example")) url.searchParams.set("example", params.get("example"));
  url.hash = location.hash;
  return url;
}

function projectLink(project) {
  const legacy = project.id === "legacy";
  const link = document.createElement("a");
  link.href = workbenchUrl(project.id);
  link.className = legacy ? "legacy" : "project";
  const name = document.createElement("strong");
  name.textContent = project.name;
  link.append(name);
  if (project.description) {
    const description = document.createElement("p");
    description.textContent = project.description;
    link.append(description);
  }
  const activity = document.createElement("small");
  activity.textContent = "실행 " + project.run_count + "건 · " + dateFormat.format(new Date(project.updated_at));
  const arrow = document.createElement("span");
  arrow.className = "arrow";
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "↗";
  link.append(activity, arrow);
  return link;
}

function activityLink(run) {
  const url = workbenchUrl(run.project_id);
  url.search = new URLSearchParams({run:run.id});
  url.hash = "";
  const link = document.createElement("a");
  link.href = url;
  link.className = "activity-row";
  const time = node("time", runTime.format(new Date(run.created_at)));
  time.dateTime = run.created_at;
  link.append(node("strong", run.models.join(" · ") || "분석 실행"),
    node("span", statuses[run.status] || run.status, "run-state " + run.status),
    node("small", run.project_name), time);
  return link;
}

function resumeProject(active) {
  const link = byId("resume");
  let last;
  try { last = localStorage.getItem("dti-last-project"); } catch { /* Browser storage is optional. */ }
  const project = active.find(p => p.id === last);
  link.hidden = !project || params.has("example");
  if (!link.hidden) {
    link.textContent = project.name + " 이어서 열기 →";
    link.href = workbenchUrl(project.id);
  }
}

async function loadProjects() {
  const list = byId("project-list"), older = byId("older"), notice = byId("page-notice");
  if (byId("refresh-activity").disabled) return;
  byId("refresh-activity").disabled = true;
  list.setAttribute("aria-busy", "true");
  byId("retry").hidden = true;
  notice.textContent = "프로젝트를 불러오는 중…";
  try {
    const response = await fetch("/api/projects?view=overview");
    if (!response.ok) throw new Error();
    const {projects, recent_runs} = await response.json();
    const active = projects.filter(p => p.id !== "legacy");
    const legacy = projects.find(p => p.id === "legacy");
    list.replaceChildren(...active.map(projectLink));
    older.replaceChildren();
    older.hidden = !legacy || params.has("example");
    if (legacy) older.append(projectLink(legacy));
    byId("project-count").textContent = String(active.length);
    byId("first-project").hidden = active.length !== 0;
    resumeProject(active);
    if (recent_runs?.length) byId("recent-activity").replaceChildren(...recent_runs.map(activityLink));
    else byId("recent-activity").replaceChildren(node("p", "분석을 실행하면 이곳에서 진행 상태와 결과를 열 수 있습니다.", "activity-empty"));
    const notes = [];
    if (params.has("missing")) notes.push("프로젝트를 찾을 수 없습니다.");
    if (params.has("example")) notes.push("선택한 예시를 열 프로젝트를 고르세요.");
    notice.textContent = notes.join(" ");
  } catch {
    notice.textContent = "프로젝트 목록을 불러오지 못했습니다.";
    byId("retry").hidden = false;
  } finally {
    list.setAttribute("aria-busy", "false");
    byId("refresh-activity").disabled = false;
  }
}

byId("activity").hidden = params.has("example");
byId("refresh-activity").addEventListener("click", loadProjects);
byId("close-resource").addEventListener("click", () => resource.close());
resource.addEventListener("close", () => {
  if (resource.open) return;
  modelRequest?.abort();
  byId("resource-body").replaceChildren();
});
function showDiagram(title, view) {
  modelRequest?.abort();
  byId("resource-title").textContent = title;
  resource.classList.add("map");
  resource.showModal();
  const diagram = document.createElement("dta-pipeline");
  if (view) diagram.setAttribute("view", view);
  byId("resource-body").replaceChildren(diagram);
}
byId("show-flow").addEventListener("click", () => showDiagram("분석 파이프라인"));
byId("show-evaluation").addEventListener("click", () => showDiagram("시스템 평가", "study"));
byId("show-models").addEventListener("click", async () => {
  modelRequest?.abort();
  const body = byId("resource-body");
  byId("resource-title").textContent = "모델 준비 상태";
  body.textContent = "로컬 모델 파일을 확인하는 중…";
  resource.classList.remove("map");
  resource.showModal();
  const request = new AbortController();
  modelRequest = request;
  try {
    const response = await fetch("/api/status", {signal:request.signal});
    if (!response.ok) throw new Error();
    const {models} = await response.json();
    if (request.signal.aborted) return;
    const rows = models.map(model => {
      const ready = model.checkpoint?.status === "ready";
      const row = node("div", "", "model-line");
      row.append(node("strong", model.display_name || model.model),
        node("span", ready ? "준비됨" : "준비 필요", "run-state " + (ready ? "success" : "partial")));
      if (!ready && model.checkpoint?.message) row.append(node("small", model.checkpoint.message));
      return row;
    });
    body.replaceChildren(...rows);
    if (!rows.length) body.textContent = "등록된 모델이 없습니다.";
  } catch {
    if (!request.signal.aborted) body.textContent = "준비 상태를 불러오지 못했습니다. 창을 닫고 다시 열어 주세요.";
  }
});

byId("retry").addEventListener("click", loadProjects);
byId("new-project").addEventListener("click", () => dialog.showModal());
byId("dismiss").addEventListener("click", () => dialog.close());
byId("project-name").addEventListener("input", event => event.target.setCustomValidity(""));
byId("create-project").addEventListener("submit", async event => {
  event.preventDefault();
  const button = byId("create-submit"), name = byId("project-name");
  if (button.disabled) return;
  if (!name.value.trim()) {
    name.setCustomValidity("프로젝트 이름을 입력하세요.");
    name.reportValidity();
    return;
  }
  button.disabled = true;
  byId("create-error").textContent = "";
  try {
    const response = await fetch("/api/projects", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({name:name.value, description:byId("project-description").value})});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "프로젝트를 만들지 못했습니다.");
    location.assign(workbenchUrl(data.id));
  } catch (error) {
    byId("create-error").textContent = error.message;
    button.disabled = false;
  }
});
window.addEventListener("pageshow", event => {
  if (event.persisted) {
    dialog.close();
    byId("create-project").reset();
    byId("create-submit").disabled = false;
    loadProjects();
  }
});
loadProjects();
