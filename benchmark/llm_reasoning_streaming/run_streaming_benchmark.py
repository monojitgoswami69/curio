#!/usr/bin/env python3
"""Matched streamed reasoning-effort benchmark for Curio's three chat models."""
import argparse
import concurrent.futures
import json
import os
import random
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
RESULTS = HERE / "results"
CASES = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))["cases"]
PROMPTS = json.loads((ROOT / "benchmark/llm_teaching_eval/prompts.json").read_text(encoding="utf-8"))
TEMPERATURE = 0.4
MAX_OUTPUT_TOKENS = 4096
TIMEOUT_S = 180
MAX_ATTEMPTS = 5
GEMINI_INTERVAL_S = 4.5  # 13.33 RPM, below the stated 15 RPM cap.
SARVAM_INTERVAL_S = 1.25  # 48 RPM combined across both models, below 55 RPM.

MODELS = {
    "gemini": {"provider": "google", "model": "gemini-3.5-flash-lite", "kind": "gemini"},
    "deepseek": {"provider": "sarvam", "model": "deepseekv4.1-flash-1017", "kind": "sarvam"},
    "glm": {"provider": "sarvam", "model": "glm5.3-flash", "kind": "sarvam"},
}
EFFORTS = {
    "gemini": ["minimal", "low", "medium", "high"],
    "deepseek": ["none", "low", "medium", "high"],
    "glm": ["low", "high"],
}


def dotenv_value(path, name):
    if not path.exists():
        return None
    for line in path.read_text(errors="ignore").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        if key.strip() == name:
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            return value or None
    return None


def get_secret(name):
    return os.environ.get(name) or dotenv_value(ROOT / ".env.local", name)


class RateLimiter:
    """Reserve starts under one shared provider-key rate limit."""
    def __init__(self, interval):
        self.interval = interval
        self.last_start = 0.0
        self.lock = threading.Lock()

    def wait(self):
        with self.lock:
            now = time.monotonic()
            delay = self.last_start + self.interval - now if self.last_start else 0
            if delay > 0:
                time.sleep(delay)
            self.last_start = time.monotonic()


LIMITERS = {
    "google": RateLimiter(GEMINI_INTERVAL_S),
    "sarvam": RateLimiter(SARVAM_INTERVAL_S),
}
WRITE_LOCK = threading.Lock()


def system_prompt(case):
    return (
        PROMPTS["shared_rules"] + "\n\n" + PROMPTS["modes"][case["mode"]]
        + "\n\n## Study Context: " + case["book"] + " — " + ", ".join(case["sections"])
        + "\n" + case["context"]
    )


def append_jsonl(path, record):
    with WRITE_LOCK, path.open("a", encoding="utf-8") as out:
        out.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
        out.flush()
        os.fsync(out.fileno())


def read_rows(path):
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            rows.append(json.loads(line))
        except Exception:
            continue
    return rows


def safe_error(body, secret):
    if isinstance(body, bytes):
        body = body.decode("utf-8", errors="replace")
    return str(body).replace(secret, "[REDACTED]")[:2500] if secret else str(body)[:2500]


def sse_data_lines(response):
    for raw_line in response:
        line = raw_line.decode("utf-8", errors="replace").strip()
        if line.startswith("data:"):
            yield line[5:].strip()


def stream_gemini(model, secret, case, effort):
    body = {
        "systemInstruction": {"parts": [{"text": system_prompt(case)}]},
        "contents": [{"role": "user", "parts": [{"text": case["student_turn"]}]}],
        "generationConfig": {
            "temperature": TEMPERATURE,
            "maxOutputTokens": MAX_OUTPUT_TOKENS,
            "thinkingConfig": {"thinkingLevel": effort.upper()},
        },
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model['model']}:streamGenerateContent?alt=sse"
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={
        "Content-Type": "application/json", "x-goog-api-key": secret,
    })
    start = time.perf_counter()
    answer, usage, finish, provider_model = [], {}, None, None
    first_visible = None
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as response:
            status = response.status
            for data in sse_data_lines(response):
                if not data or data == "[DONE]":
                    continue
                try:
                    obj = json.loads(data)
                except json.JSONDecodeError:
                    continue
                candidates = obj.get("candidates") or []
                if candidates:
                    candidate = candidates[0]
                    finish = candidate.get("finishReason") or finish
                    for part in ((candidate.get("content") or {}).get("parts") or []):
                        if part.get("text") and not part.get("thought"):
                            if first_visible is None:
                                first_visible = (time.perf_counter() - start) * 1000
                            answer.append(part["text"])
                usage.update(obj.get("usageMetadata") or {})
                provider_model = obj.get("modelVersion") or provider_model
        elapsed = (time.perf_counter() - start) * 1000
        meta = {
            "prompt_tokens": usage.get("promptTokenCount"),
            "completion_tokens": usage.get("candidatesTokenCount"),
            "reasoning_tokens": usage.get("thoughtsTokenCount"),
            "total_tokens": usage.get("totalTokenCount"),
            "provider_model": provider_model,
        }
        return {"status": status, "answer": "".join(answer), "ttft_ms": first_visible,
                "full_response_ms": elapsed, "usage": meta, "finish_reason": finish,
                "error": None}
    except urllib.error.HTTPError as exc:
        return {"status": exc.code, "answer": "", "ttft_ms": None,
                "full_response_ms": (time.perf_counter() - start) * 1000, "usage": {},
                "finish_reason": None, "error": safe_error(exc.read(), secret)}
    except Exception as exc:
        return {"status": 0, "answer": "", "ttft_ms": None,
                "full_response_ms": (time.perf_counter() - start) * 1000, "usage": {},
                "finish_reason": None, "error": safe_error(repr(exc), secret)}


def stream_sarvam(model, secret, case, effort):
    body = {
        "model": model["model"],
        "messages": [
            {"role": "system", "content": system_prompt(case)},
            {"role": "user", "content": case["student_turn"]},
        ],
        "temperature": TEMPERATURE,
        "max_tokens": MAX_OUTPUT_TOKENS,
        "reasoning_effort": effort,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    req = urllib.request.Request("https://api.sarvam.ai/v2/chat/completions",
        data=json.dumps(body).encode(), method="POST", headers={
            "Content-Type": "application/json", "api-subscription-key": secret,
        })
    start = time.perf_counter()
    answer, usage, finish, provider_model = [], {}, None, None
    first_visible = None
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as response:
            status = response.status
            for data in sse_data_lines(response):
                if not data or data == "[DONE]":
                    continue
                try:
                    obj = json.loads(data)
                except json.JSONDecodeError:
                    continue
                # Never read/store hidden reasoning_content; only visible content is evaluated.
                for choice in obj.get("choices") or []:
                    finish = choice.get("finish_reason") or finish
                    delta = choice.get("delta") or {}
                    visible = delta.get("content")
                    if isinstance(visible, str) and visible:
                        if first_visible is None:
                            first_visible = (time.perf_counter() - start) * 1000
                        answer.append(visible)
                usage.update(obj.get("usage") or {})
                provider_model = obj.get("model") or provider_model
        elapsed = (time.perf_counter() - start) * 1000
        details = usage.get("completion_tokens_details") or {}
        meta = {
            "prompt_tokens": usage.get("prompt_tokens"),
            "completion_tokens": usage.get("completion_tokens"),
            "reasoning_tokens": details.get("reasoning_tokens"),
            "total_tokens": usage.get("total_tokens"),
            "provider_model": provider_model,
        }
        return {"status": status, "answer": "".join(answer), "ttft_ms": first_visible,
                "full_response_ms": elapsed, "usage": meta, "finish_reason": finish,
                "error": None}
    except urllib.error.HTTPError as exc:
        return {"status": exc.code, "answer": "", "ttft_ms": None,
                "full_response_ms": (time.perf_counter() - start) * 1000, "usage": {},
                "finish_reason": None, "error": safe_error(exc.read(), secret)}
    except Exception as exc:
        return {"status": 0, "answer": "", "ttft_ms": None,
                "full_response_ms": (time.perf_counter() - start) * 1000, "usage": {},
                "finish_reason": None, "error": safe_error(repr(exc), secret)}


def key_for(model_key, effort, case_id):
    return f"{model_key}|{effort}|{case_id}"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    jobs = [(mk, effort, case) for mk, efforts in EFFORTS.items()
            for effort in efforts for case in CASES]
    print(f"Matrix: {len(MODELS)} models, {sum(map(len, EFFORTS.values()))} supported settings, "
          f"{len(CASES)} prompts/setting, {len(jobs)} total completions.")
    if args.dry_run:
        for mk, efforts in EFFORTS.items():
            print(f"{mk}: {', '.join(efforts)}")
        print("Sarvam medium for DeepSeek is accepted but documented as an alias of high; "
              "Gemini minimal is the closest available value to off; GLM supports only low/high.")
        return

    secrets = {"google": get_secret("GEMINI_API_KEY"), "sarvam": get_secret("SARVAM_API_KEY")}
    missing = ["GEMINI_API_KEY" if key == "google" else "SARVAM_API_KEY"
               for key, value in secrets.items() if not value]
    if missing:
        raise SystemExit("Missing API credentials for: " + ", ".join(missing)
                         + ". Set them in the process environment (Gemini may also use .env.local).")

    RESULTS.mkdir(parents=True, exist_ok=True)
    raw_path = RESULTS / "streaming_raw.jsonl"
    existing = read_rows(raw_path)
    completed = {key_for(r["model_key"], r["effort"], r["case_id"])
                 for r in existing if r.get("ok")}
    rand = random.Random(1312)
    conditions = [(mk, effort) for mk, efforts in EFFORTS.items() for effort in efforts]
    blind_names = [f"C{x:02d}" for x in range(1, len(conditions) + 1)]
    rand.shuffle(blind_names)
    condition_labels = {f"{mk}|{effort}": blind_names[i]
                        for i, (mk, effort) in enumerate(conditions)}
    job_list = [(mk, effort, case) for mk, effort, case in jobs
                if key_for(mk, effort, case["case_id"]) not in completed]
    print(f"Resuming missing/failed work: {len(job_list)} completions remain.", flush=True)
    rand.shuffle(job_list)
    grouped = {mk: [] for mk in MODELS}
    for job in job_list:
        grouped[job[0]].append(job)

    def run_model(mk):
        model = MODELS[mk]
        secret = secrets[model["provider"]]
        for _, effort, case in grouped[mk]:
            limiter = LIMITERS[model["provider"]]
            attempt_times, error = [], None
            result = None
            for attempt in range(1, MAX_ATTEMPTS + 1):
                limiter.wait()
                result = (stream_gemini(model, secret, case, effort) if model["kind"] == "gemini"
                          else stream_sarvam(model, secret, case, effort))
                attempt_times.append(round(result["full_response_ms"], 3))
                if 200 <= result["status"] < 300:
                    error = None
                    break
                error = result.get("error")
                if result["status"] not in (0, 408, 425, 429) and result["status"] < 500:
                    break
                if attempt < MAX_ATTEMPTS:
                    time.sleep(min(2 ** (attempt - 1), 12))
            rec = {
                "model_key": mk, "provider": model["provider"], "model_id": model["model"],
                "effort": effort, "condition_key": f"{mk}|{effort}",
                "blind_condition": condition_labels[f"{mk}|{effort}"],
                "case_id": case["case_id"], "context_id": case["context_id"],
                "subject": case["subject"], "mode": case["mode"],
                "answer": result["answer"] if result else "", "ok": bool(result and 200 <= result["status"] < 300),
                "status_code": result["status"] if result else 0,
                "ttft_visible_ms": result["ttft_ms"] if result else None,
                "full_response_ms": result["full_response_ms"] if result else None,
                "usage": result["usage"] if result else {},
                "finish_reason": result["finish_reason"] if result else None,
                "attempts": len(attempt_times), "attempt_durations_ms": attempt_times,
                "error": error,
                "temperature": TEMPERATURE, "max_output_tokens": MAX_OUTPUT_TOKENS,
                "completed_at": datetime.now(timezone.utc).isoformat(),
            }
            append_jsonl(raw_path, rec)
            print(f"{mk}/{effort}/{case['case_id']}: {'ok' if rec['ok'] else 'FAILED'} "
                  f"TTFT={rec['ttft_visible_ms']}ms total={rec['full_response_ms']:.0f}ms", flush=True)

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futures = [pool.submit(run_model, mk) for mk in MODELS]
        for future in futures:
            future.result()

    all_rows = read_rows(raw_path)
    # Use the most recent record for each stable key, so a resumed run supersedes a failed row.
    latest = {}
    for row in all_rows:
        stable = key_for(row["model_key"], row["effort"], row["case_id"])
        prior = latest.get(stable)
        # An interrupted older process can append a terminal network failure after a
        # successful run. Preserve successful evidence in preference to later failures.
        if prior is None or row.get("ok") or not prior.get("ok"):
            latest[stable] = row
    rows = list(latest.values())
    (RESULTS / "condition_key.json").write_text(json.dumps({
        "warning": "Do not provide this file to the blind judge.",
        "condition_labels": condition_labels,
        "conditions": {f"{mk}|{effort}": {"model_key": mk, "model_id": MODELS[mk]["model"],
                      "provider": MODELS[mk]["provider"], "effort": effort}
                       for mk, efforts in EFFORTS.items() for effort in efforts},
    }, indent=2), encoding="utf-8")
    cases_by_id = {case["case_id"]: case for case in CASES}
    blind = []
    for row in rows:
        if not row.get("ok"):
            continue
        case = cases_by_id[row["case_id"]]
        blind.append({
            "blind_condition": row["blind_condition"], "case_id": row["case_id"],
            "context_id": case["context_id"], "subject": case["subject"],
            "book": case["book"], "sections": case["sections"], "sources": case["sources"],
            "study_context": case["context"], "mode": case["mode"],
            "shared_rules": PROMPTS["shared_rules"],
            "mode_instruction": PROMPTS["modes"][case["mode"]],
            "student_prompt": case["student_turn"], "answer": row["answer"],
        })
    rand.shuffle(blind)
    (RESULTS / "blind_streaming_transcripts.json").write_text(json.dumps({
        "instructions": "Blind single-turn evaluation corpus. Contains no model/effort/latency/token labels.",
        "responses": blind,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    summary = {
        "run_completed_at": datetime.now(timezone.utc).isoformat(),
        "requested_cases_per_condition": len(CASES), "condition_count": len(conditions),
        "total_requested_completions": len(jobs), "successful_unique_completions": sum(r["ok"] for r in rows),
        "failed_unique_completions": sum(not r["ok"] for r in rows),
        "blind_judgable_responses": len(blind),
        "temperature": TEMPERATURE, "max_output_tokens": MAX_OUTPUT_TOKENS,
        "provider_rate_limits": {"gemini_rpm_max": 13.33, "sarvam_rpm_max_combined": 48},
        "condition_counts": {},
    }
    for mk, efforts in EFFORTS.items():
        for effort in efforts:
            k = f"{mk}|{effort}"
            subset = [r for r in rows if r["condition_key"] == k]
            summary["condition_counts"][k] = {
                "blind_condition": condition_labels[k], "success": sum(r["ok"] for r in subset),
                "failed": sum(not r["ok"] for r in subset),
                "standard_success": sum(r["ok"] and r["mode"] == "standard" for r in subset),
                "teaching_success": sum(r["ok"] and r["mode"] == "teaching" for r in subset),
            }
    (RESULTS / "run_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"Finished: {summary['successful_unique_completions']}/{len(jobs)} successful; "
          f"blind corpus has {len(blind)} responses.")


if __name__ == "__main__":
    main()
