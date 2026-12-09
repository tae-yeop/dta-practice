"""Project metadata lives alongside the run store selected by DTI_RUNS_DIR."""

import re
from uuid import uuid4

from dti_tool.models import MODELS
from dti_tool.runs import list_runs, now, read_json, run_dir, runs_root, write_json


def create_project(name, description):
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise ValueError("프로젝트 이름은 1~80자로 입력하세요.")
    if not isinstance(description, str) or len(description.strip()) > 400:
        raise ValueError("프로젝트 설명은 400자 이내로 입력하세요.")
    project = {"id": uuid4().hex, "name": name.strip(), "description": description.strip(), "created_at": now()}
    directory = runs_root() / "projects"
    directory.mkdir(parents=True, exist_ok=True)
    write_json(directory / (project["id"] + ".json"), project)
    return project


def legacy_project():
    return {"id": "legacy", "name": "기존 실행 기록", "description": "", "created_at": None}


def get_project(project_id):
    if project_id == "legacy" and list_runs(1, project_id="legacy"):
        return legacy_project()
    if not re.fullmatch(r"[0-9a-f]{32}", project_id):
        raise FileNotFoundError
    return read_json(runs_root() / "projects" / (project_id + ".json"))


def recent_activity(run, project):
    folder = run_dir(run["run_id"])
    try:
        route = folder / "routing.json"
        if route.is_file():
            models = read_json(route).get("selected_models", [])
        else:
            request = read_json(folder / "request.json")
            models = request.get("models", [request.get("model")]) if isinstance(request, dict) else []
    except (OSError, ValueError):
        models = []
    names = [MODELS.get(m, {}).get("display_name", m) for m in models if isinstance(m, str)] if isinstance(models, list) else []
    return {"id": run["run_id"], "project_id": project["id"], "project_name": project["name"],
            "models": names, "status": run["status"], "created_at": run["created_at"]}


def project_index(include_activity=False):
    projects = {}
    recent = []
    for path in (runs_root() / "projects").glob("*.json"):
        project = read_json(path)
        projects[project["id"]] = {**project, "run_count": 0, "updated_at": project["created_at"]}
    for run in list_runs(None):
        project_id = run.get("project_id", "legacy")
        if project_id == "legacy" and project_id not in projects:
            projects[project_id] = {**legacy_project(), "run_count": 0, "updated_at": ""}
        if project_id in projects:
            project = projects[project_id]
            project["run_count"] += 1
            project["updated_at"] = max(project["updated_at"], run.get("finished_at") or run["created_at"])
            if include_activity and len(recent) < 4:
                recent.append(recent_activity(run, project))
    index = {"projects": sorted(projects.values(), key=lambda p: p["updated_at"], reverse=True)}
    if include_activity:
        index["recent_runs"] = recent
    return index
