"use strict";

const byId = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const dialog = byId("create-dialog");
const dateFormat = new Intl.DateTimeFormat("ko-KR", {year:"numeric",month:"short",day:"numeric"});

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

async function loadProjects() {
  const list = byId("project-list"), older = byId("older"), notice = byId("page-notice");
  list.setAttribute("aria-busy", "true");
  byId("retry").hidden = true;
  notice.textContent = "프로젝트를 불러오는 중…";
  try {
    const response = await fetch("/api/projects");
    if (!response.ok) throw new Error();
    const {projects} = await response.json();
    const active = projects.filter(p => p.id !== "legacy");
    const legacy = projects.find(p => p.id === "legacy");
    list.replaceChildren(...active.map(projectLink));
    older.replaceChildren();
    older.hidden = !legacy || params.has("example");
    if (legacy) older.append(projectLink(legacy));
    byId("project-count").textContent = String(active.length);
    const notes = [];
    if (params.has("missing")) notes.push("프로젝트를 찾을 수 없습니다.");
    if (params.has("example")) notes.push("선택한 예시를 열 프로젝트를 고르세요.");
    else if (!active.length) notes.push("아직 만든 프로젝트가 없습니다.");
    notice.textContent = notes.join(" ");
  } catch {
    notice.textContent = "프로젝트 목록을 불러오지 못했습니다.";
    byId("retry").hidden = false;
  } finally {
    list.setAttribute("aria-busy", "false");
  }
}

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
