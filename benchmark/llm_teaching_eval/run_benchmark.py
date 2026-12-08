#!/usr/bin/env python3
"""Run the Curio standard-chat vs teaching-mode benchmark.

API keys are read at runtime from GEMINI_API_KEY (or project .env.local) and
SARVAM_API_KEY. They are never written to output files or printed.
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
import random
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
RESULTS = HERE / "results"
SCENARIOS = json.loads((HERE / "scenarios.json").read_text())
PROMPTS = json.loads((HERE / "prompts.json").read_text())
MODELS = {
    "gemini": {
        "provider": "Google AI Studio",
        "model": "gemini-3.5-flash-lite",
        "kind": "gemini",
        "interval_s": 4.25,
        "price_inr_per_million_input": 0.0,
        "price_inr_per_million_output": 0.0,
    },
    "deepseek": {
        "provider": "Sarvam Token Factory",
        "model": "deepseekv4.1-flash-1017",
        "kind": "sarvam",
        "interval_s": 1.30,
        "price_inr_per_million_input": 14.0,
        "price_inr_per_million_output": 55.0,
    },
    "glm": {
        "provider": "Sarvam Token Factory",
        "model": "glm5.3-flash",
        "kind": "sarvam",
        "interval_s": 1.30,
        "price_inr_per_million_input": 13.5,
        "price_inr_per_million_output": 45.0,
    },
}
TEMPERATURE = 0.4
MAX_OUTPUT_TOKENS = 4096
MAX_ATTEMPTS = 5
TIMEOUT_S = 120


def load_dotenv_key(path, key_name):
    if not path.exists():
        return None
    for line in path.read_text(errors="ignore").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        if key.strip() == key_name:
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            return value or None
    return None


def get_secret(name):
    value = os.environ.get(name)
    if value:
        return value
    if name == "GEMINI_API_KEY":
        return load_dotenv_key(ROOT / ".env.local", name)
    return None


def append_jsonl(path, record):
    line = json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n"
    with WRITE_LOCK:
        with path.open("a", encoding="utf-8") as f:
            f.write(line)
            f.flush()
            os.fsync(f.fileno())


WRITE_LOCK = threading.Lock()


def stable_key(model_key, mode, context_id, turn_index):
    return f"{model_key}|{mode}|{context_id}|{turn_index:02d}"


def load_completed(raw_path):
    completed = set()
    if not raw_path.exists():
        return completed
    for line in raw_path.read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(line)
        except Exception:
            continue
        if row.get("ok"):
            completed.add(stable_key(row["model_key"], row["mode"], row["context_id"], row["turn_index"]))
    return completed


def full_system(mode, context):
    return (
        PROMPTS["shared_rules"]
        + "\n\n"
        + PROMPTS["modes"][mode]
        + "\n\n## Study Context: "
        + context["book"]
        + " — "
        + ", ".join(context["sections"])
        + "\n"
        + context["context"]
    )


def http_post(url, headers, body):
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as response:
            raw = response.read()
            duration = (time.perf_counter() - started) * 1000
            return response.status, dict(response.headers), raw, duration
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        duration = (time.perf_counter() - started) * 1000
        return exc.code, dict(exc.headers or {}), raw, duration


def run_gemini(model, api_key, system, history, user_text):
    contents = []
    for message in history:
        contents.append({
            "role": "model" if message["role"] == "assistant" else "user",
            "parts": [{"text": message["content"]}],
        })
    contents.append({"role": "user", "parts": [{"text": user_text}]})
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": contents,
        "generationConfig": {
            "temperature": TEMPERATURE,
            "maxOutputTokens": MAX_OUTPUT_TOKENS,
            "thinkingConfig": {"thinkingLevel": "LOW"},
        },
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model['model']}:generateContent"
    status, headers, raw, duration = http_post(url, {
        "Content-Type": "application/json",
        "x-goog-api-key": api_key,
    }, body)
    obj = json.loads(raw.decode("utf-8", errors="replace")) if raw else {}
    if status < 200 or status >= 300:
        return status, headers, obj, duration, None, None
    candidate = (obj.get("candidates") or [{}])[0]
    parts = ((candidate.get("content") or {}).get("parts") or [])
    answer = "".join(part.get("text", "") for part in parts if not part.get("thought"))
    usage = obj.get("usageMetadata") or {}
    metadata = {
        "finish_reason": candidate.get("finishReason"),
        "prompt_tokens": usage.get("promptTokenCount"),
        "completion_tokens": usage.get("candidatesTokenCount"),
        "reasoning_tokens": usage.get("thoughtsTokenCount"),
        "total_tokens": usage.get("totalTokenCount"),
        "provider_model": obj.get("modelVersion"),
    }
    return status, headers, obj, duration, answer, metadata


def run_sarvam(model, api_key, system, history, user_text):
    messages = [{"role": "system", "content": system}]
    messages.extend(history)
    messages.append({"role": "user", "content": user_text})
    body = {
        "model": model["model"],
        "messages": messages,
        "temperature": TEMPERATURE,
        "max_tokens": MAX_OUTPUT_TOKENS,
        "reasoning_effort": "low",
        "stream": False,
    }
    status, headers, raw, duration = http_post("https://api.sarvam.ai/v2/chat/completions", {
        "Content-Type": "application/json",
        "api-subscription-key": api_key,
    }, body)
    obj = json.loads(raw.decode("utf-8", errors="replace")) if raw else {}
    if status < 200 or status >= 300:
        return status, headers, obj, duration, None, None
    choice = (obj.get("choices") or [{}])[0]
    message = choice.get("message") or {}
    answer = message.get("content") or ""
    usage = obj.get("usage") or {}
    metadata = {
        "finish_reason": choice.get("finish_reason"),
        "prompt_tokens": usage.get("prompt_tokens"),
        "completion_tokens": usage.get("completion_tokens"),
        "reasoning_tokens": usage.get("completion_tokens_details", {}).get("reasoning_tokens"),
        "total_tokens": usage.get("total_tokens"),
        "provider_model": obj.get("model"),
    }
    return status, headers, obj, duration, answer, metadata


def safe_error(obj, secret):
    text = json.dumps(obj, ensure_ascii=False)
    if secret:
        text = text.replace(secret, "[REDACTED]")
    return text[:2000]


class RateLimiter:
    def __init__(self, interval):
        self.interval = interval
        self.last_start = None

    def wait(self):
        if self.last_start is not None:
            delay = self.interval - (time.monotonic() - self.last_start)
            if delay > 0:
                time.sleep(delay)
        self.last_start = time.monotonic()


def request_with_retries(model_key, model, api_key, system, history, user_text):
    attempt_durations = []
    retry_wait_ms = 0.0
    limiter = LIMITERS[model_key]
    last_status = None
    last_headers = {}
    last_obj = {}
    for attempt in range(1, MAX_ATTEMPTS + 1):
        limiter.wait()
        try:
            if model["kind"] == "gemini":
                status, headers, obj, duration, answer, metadata = run_gemini(model, api_key, system, history, user_text)
            else:
                status, headers, obj, duration, answer, metadata = run_sarvam(model, api_key, system, history, user_text)
        except Exception as exc:
            status, headers, obj, duration, answer, metadata = 0, {}, {"error": str(exc)[:1000]}, 0.0, None, None
        attempt_durations.append(round(duration, 3))
        last_status, last_headers, last_obj = status, headers, obj
        if status >= 200 and status < 300:
            return {
                "ok": True,
                "status_code": status,
                "answer": answer or "",
                "visible_answer": bool(answer),
                "usage": metadata or {},
                "attempts": attempt,
                "attempt_durations_ms": attempt_durations,
                # Exclude deliberate RPM pacing; keep provider response and retry time.
                "response_latency_ms": round(duration, 3),
                "elapsed_ms": round(sum(attempt_durations) + retry_wait_ms, 3),
                "provider_response_id": obj.get("id"),
                "provider_system_fingerprint": obj.get("system_fingerprint"),
            }
        retriable = status in (0, 429, 500, 502, 503, 504)
        if not retriable or attempt == MAX_ATTEMPTS:
            break
        retry_after = last_headers.get("Retry-After") or last_headers.get("retry-after")
        try:
            pause = float(retry_after) if retry_after else min(30.0, 2.0 ** attempt)
        except (TypeError, ValueError):
            pause = min(30.0, 2.0 ** attempt)
        retry_wait_ms += max(0.0, pause) * 1000
        time.sleep(max(0.0, pause))
    return {
        "ok": False,
        "status_code": last_status,
        "error": safe_error(last_obj, api_key),
        "attempts": len(attempt_durations),
        "attempt_durations_ms": attempt_durations,
        "response_latency_ms": attempt_durations[-1] if attempt_durations else None,
        "elapsed_ms": round(sum(attempt_durations) + retry_wait_ms, 3),
    }


def build_sessions():
    sessions = []
    for context in SCENARIOS["context_packs"]:
        for mode in ("standard", "teaching"):
            sessions.append({"context": context, "mode": mode})
    random.Random(20261208).shuffle(sessions)
    return sessions


def run_model_worker(model_key, api_key, sessions, raw_path, completed, smoke=False):
    model = MODELS[model_key]
    LIMITERS[model_key] = RateLimiter(model["interval_s"])
    if smoke:
        result = request_with_retries(model_key, model, api_key, "Reply exactly READY.", [], "Reply exactly READY.")
        return {"model_key": model_key, "model": model["model"], "ok": result["ok"], "visible_answer": result.get("visible_answer"), "status_code": result.get("status_code"), "elapsed_ms": result.get("elapsed_ms"), "answer": result.get("answer", "")[:100]}
    total_completed = 0
    failures = 0
    for session in sessions:
        context = session["context"]
        mode = session["mode"]
        system = full_system(mode, context)
        history = []
        for turn_index, user_text in enumerate(context["turns"], start=1):
            key = stable_key(model_key, mode, context["context_id"], turn_index)
            if key in completed:
                existing = find_existing_row(raw_path, key)
                if existing:
                    history.extend([
                        {"role": "user", "content": existing["student_turn"]},
                        {"role": "assistant", "content": existing["answer"]},
                    ])
                    total_completed += 1
                    continue
            result = request_with_retries(model_key, model, api_key, system, history, user_text)
            row = {
                "ok": result["ok"],
                "model_key": model_key,
                "provider": model["provider"],
                "model": model["model"],
                "mode": mode,
                "context_id": context["context_id"],
                "subject": context["subject"],
                "book": context["book"],
                "session_id": f"{context['context_id']}-{mode}",
                "turn_index": turn_index,
                "student_turn": user_text,
                "answer": result.get("answer"),
                "visible_answer": result.get("visible_answer", False),
                "usage": result.get("usage", {}),
                "finish_reason": result.get("usage", {}).get("finish_reason"),
                "status_code": result.get("status_code"),
                "attempts": result.get("attempts"),
                "attempt_durations_ms": result.get("attempt_durations_ms", []),
                "elapsed_ms": result.get("elapsed_ms"),
                "response_latency_ms": result.get("response_latency_ms"),
                "error": result.get("error"),
                "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "system_prompt_sha256": hashlib.sha256(system.encode("utf-8")).hexdigest(),
                "student_turn_sha256": hashlib.sha256(user_text.encode("utf-8")).hexdigest(),
            }
            append_jsonl(raw_path, row)
            if result["ok"]:
                completed.add(key)
                history.extend([
                    {"role": "user", "content": user_text},
                    {"role": "assistant", "content": result["answer"]},
                ])
                total_completed += 1
                if total_completed % 10 == 0:
                    print(f"progress model={model['model']} responses={total_completed}/100", flush=True)
            else:
                failures += 1
                print(f"failure model={model['model']} session={row['session_id']} turn={turn_index} status={row['status_code']}", flush=True)
                # A missing assistant turn breaks the paired conversation; stop this provider worker for diagnosis.
                return {"model_key": model_key, "model": model["model"], "ok": False, "completed_turns": total_completed, "failures": failures, "failed_session": row["session_id"], "failed_turn": turn_index}
    return {"model_key": model_key, "model": model["model"], "ok": failures == 0, "completed_turns": total_completed, "failures": failures}


def find_existing_row(raw_path, key):
    if not raw_path.exists():
        return None
    for line in raw_path.read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(line)
        except Exception:
            continue
        if row.get("ok") and stable_key(row["model_key"], row["mode"], row["context_id"], row["turn_index"]) == key:
            return row
    return None


def make_blind_files(raw_path):
    rows = []
    for line in raw_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        if row.get("ok"):
            rows.append(row)
    # Keep only the latest successful response for a provider/mode/context/turn in resumable runs.
    keyed = {}
    for row in rows:
        key = stable_key(row["model_key"], row["mode"], row["context_id"], row["turn_index"])
        keyed[key] = row
    sessions = {}
    contexts = {c["context_id"]: c for c in SCENARIOS["context_packs"]}
    for row in keyed.values():
        session_id = f"{row['context_id']}-{row['mode']}-{row['model_key']}"
        session = sessions.setdefault(session_id, {
            "session_id": hashlib.sha256(os.urandom(32)).hexdigest()[:12],
            "blind_model_label": None,
            "mode": row["mode"],
            "context_id": row["context_id"],
            "subject": row["subject"],
            "book_title": row["book"],
            "context": contexts[row["context_id"]]["context"],
            "shared_rules": PROMPTS["shared_rules"],
            "mode_instruction": PROMPTS["modes"][row["mode"]],
            "turns": [],
        })
        session["turns"].append({
            "turn_index": row["turn_index"],
            "student": row["student_turn"],
            "assistant": row["answer"],
        })
    mapping_path = RESULTS / "provider_key.json"
    if mapping_path.exists():
        mapping = json.loads(mapping_path.read_text())
    else:
        labels = ["Model A", "Model B", "Model C"]
        random.SystemRandom().shuffle(labels)
        mapping = {key: label for key, label in zip(MODELS.keys(), labels)}
        mapping_path.write_text(json.dumps(mapping,indent=2)+'\n')
    for session_id, session in sessions.items():
        model_key = session_id.rsplit("-", 1)[-1]
        session["blind_model_label"] = mapping[model_key]
        session["turns"].sort(key=lambda x: x["turn_index"])
    bundle = {
        "benchmark": "Curio Standard Chat vs Teaching Mode",
        "blind": True,
        "scoring_instruction": "Score only visible student/assistant conversation behavior, not inferred provider identity.",
        "factor_weights": {
            "accuracy_context_grounding": 25,
            "intent_recognition_completion": 15,
            "explanation_reasoning_transfer": 15,
            "mode_fit": 15,
            "adaptation_continuity": 10,
            "analogy_real_world_application": 10,
            "clarity_organization": 5,
            "calibration_boundaries": 5,
        },
        "sessions": sorted(sessions.values(),key=lambda s:(s["mode"],s["context_id"],s["blind_model_label"]))
    }
    blind_path = RESULTS / "blind_transcripts.json"
    blind_path.write_text(json.dumps(bundle,indent=2,ensure_ascii=False)+'\n')
    return len(sessions), len(keyed), blind_path


LIMITERS = {}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args()
    RESULTS.mkdir(parents=True, exist_ok=True)
    raw_path = RESULTS / "raw_results.jsonl"
    if args.dry_run:
        print(json.dumps({"models": {k: {"model": v["model"], "interval_s": v["interval_s"]} for k,v in MODELS.items()}, "contexts": len(SCENARIOS["context_packs"]), "turns_each": len(SCENARIOS["context_packs"][0]["turns"]), "modes": list(PROMPTS["modes"]), "expected_calls_per_model": 100, "expected_total_calls": 300},indent=2))
        return
    secrets = {key: get_secret("GEMINI_API_KEY" if key == "gemini" else "SARVAM_API_KEY") for key in MODELS}
    missing = [key for key, value in secrets.items() if not value]
    if missing:
        raise SystemExit("Missing runtime API key(s) for: " + ", ".join(missing) + ". No provider calls were made.")
    sessions = build_sessions()
    if args.smoke:
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            futures = [pool.submit(run_model_worker,k,secrets[k],sessions,raw_path,set(),True) for k in MODELS]
            results = [f.result() for f in futures]
        print("SMOKE_RESULTS " + json.dumps(results,ensure_ascii=False))
        if not all(r["ok"] and r.get("visible_answer") for r in results):
            raise SystemExit("One or more model smoke checks failed; full benchmark not started.")
        return
    completed = load_completed(raw_path)
    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futures = [pool.submit(run_model_worker,k,secrets[k],sessions,raw_path,completed,False) for k in MODELS]
        for future in concurrent.futures.as_completed(futures):
            results.append(future.result())
    summary = {
        "benchmark": "Curio Standard Chat vs Teaching Mode",
        "models": {k: {k2:v2 for k2,v2 in v.items() if k2 != "kind"} for k,v in MODELS.items()},
        "temperature": TEMPERATURE,
        "max_output_tokens": MAX_OUTPUT_TOKENS,
        "max_attempts_for_transient_errors": MAX_ATTEMPTS,
        "reasoning_effort": "low",
        "expected_turns_per_model": 100,
        "worker_results": results,
        "created_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),
    }
    (RESULTS / "run_summary.json").write_text(json.dumps(summary,indent=2,ensure_ascii=False)+'\n')
    session_count, turn_count, blind_path = make_blind_files(raw_path)
    print("RUN_SUMMARY " + json.dumps({"worker_results":results,"successful_sessions_in_blind_bundle":session_count,"successful_turns_in_blind_bundle":turn_count,"blind_bundle":str(blind_path)},ensure_ascii=False))
    if session_count != 30 or turn_count != 300:
        raise SystemExit("Benchmark incomplete; not all 30 chats / 300 turns were captured.")

if __name__ == "__main__":
    main()
