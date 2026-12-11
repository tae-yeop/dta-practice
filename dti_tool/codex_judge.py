"""Request a final decision using the operator's ChatGPT login in Codex CLI."""

import json
import os
import shutil
import subprocess
import tempfile

from .final_agent import digest, prepare, submit
from .processes import process_options, terminate_process_tree
from .runs import append_event, read_json, run_dir


def codex_executable():
    executable = shutil.which("codex.exe" if os.name == "nt" else "codex")
    if not executable:
        raise RuntimeError("Codex CLI를 설치하고 codex login으로 ChatGPT 계정에 로그인하세요.")
    return executable


def judge_catalog():
    try:
        result = subprocess.run([codex_executable(), "debug", "models"], capture_output=True, check=True,
                                timeout=15, **process_options())
        models = [{"id": m["slug"], "label": m["display_name"], "default_effort": m.get("default_reasoning_level"),
                   "efforts": [level["effort"] for level in m.get("supported_reasoning_levels", [])]}
                  for m in json.loads(result.stdout)["models"] if m.get("visibility") == "list"]
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as exc:
        raise RuntimeError("Codex 모델 목록을 불러올 수 없습니다. CLI 설치 및 로그인 상태를 확인하세요.") from exc
    return {"models": models, "default_model": os.environ.get("DTI_CODEX_MODEL") or None}


def judge_settings(value):
    if not isinstance(value, dict) or value.keys() - {"model", "reasoning_effort"}:
        raise ValueError("최종 판정 설정의 모델과 추론 강도를 확인하세요.")
    model, effort = value.get("model"), value.get("reasoning_effort")
    if any(item is not None and (not isinstance(item, str) or not item.strip()) for item in (model, effort)):
        raise ValueError("최종 판정 모델과 추론 강도는 목록에서 선택하세요.")
    effective_model = model or os.environ.get("DTI_CODEX_MODEL") or None
    if model or effort:
        entry = next((m for m in judge_catalog()["models"] if m["id"] == effective_model), None)
        if not entry or (effort and effort not in entry["efforts"]):
            raise ValueError("선택한 Codex 모델과 추론 강도의 조합을 사용할 수 없습니다.")
    return {"model": effective_model, "reasoning_effort": effort}


def codex_reply(record, settings):
    executable = codex_executable()
    messages = record["messages"]
    if digest(messages) != record["input_sha256"]:
        raise ValueError("저장된 판정 입력의 해시가 일치하지 않습니다.")
    env = {key: value for key, value in os.environ.items()
           if key not in ("CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL")}
    with tempfile.TemporaryDirectory() as directory:
        login = subprocess.run([executable, "login", "status"], cwd=directory, env=env, capture_output=True,
                               timeout=20, **process_options())
        if login.returncode or b"chatgpt" not in (login.stderr + login.stdout).lower():
            raise RuntimeError("codex login에서 ChatGPT 계정으로 로그인한 뒤 다시 판정하세요.")
        args = [executable, "exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
                "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "apps",
                "-c", 'web_search="disabled"', "-c", 'forced_login_method="chatgpt"']
        model, effort = settings["model"], settings["reasoning_effort"]
        if model:
            args.extend(["--model", model])
        if effort:
            args.extend(["-c", "model_reasoning_effort=" + json.dumps(effort)])
        args.extend(["Apply the supplied system message to the supplied user data. Return only the decision JSON."])
        proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                cwd=directory, env=env, **process_options())
        try:
            output, _ = proc.communicate(json.dumps(messages, ensure_ascii=False).encode("utf8"), timeout=300)
        except subprocess.TimeoutExpired:
            terminate_process_tree(proc)
            raise RuntimeError("Codex 응답 대기 시간(5분)을 넘겼습니다.") from None
    completed, reply = False, None
    for line in output.splitlines():
        event = json.loads(line)
        item = event.get("item", {})
        if item.get("type") and item["type"] not in ("agent_message", "reasoning"):
            raise ValueError("판정 세션에서 외부 도구 사용이 감지되었습니다.")
        if event["type"] == "item.completed" and item.get("type") == "agent_message":
            reply = item["text"]
        if event["type"] == "turn.completed":
            completed = True
    if proc.returncode or not completed or not reply:
        raise RuntimeError("Codex 호출을 완료하지 못했습니다. 계정의 사용 한도와 연결 상태를 확인하세요.")
    return json.loads(reply), {"source": "codex_cli", "authentication": "chatgpt", "requested_model": model,
                               "reasoning_effort": effort}


def judge_saved_run(run_id):
    folder = run_dir(run_id)
    if (folder / "final-decision.json").is_file():
        return
    metadata = read_json(folder / "run.json")
    task = metadata.get("final_task", {})
    settings = metadata.get("judge_settings") or judge_settings({})
    if (folder / "final-input.json").is_file():
        packet = read_json(folder / "final-input.json")["packet"]
        sample, policy = packet["sample"]["sample_id"], packet["evidence_policy"]
    else:
        sample, policy = task.get("sample_id", run_id), task.get("evidence_policy", "with_assays")
    record = prepare(run_id, sample, policy)
    append_event(run_id, "final.started", "final_agent", "Codex에 최종 결합 판정을 요청했습니다.",
                 input_sha256=record["input_sha256"], **settings)
    decision, judge = codex_reply(record, settings)
    submit(run_id, record["input_sha256"], decision, judge=judge)
