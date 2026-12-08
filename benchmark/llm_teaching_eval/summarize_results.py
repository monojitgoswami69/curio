#!/usr/bin/env python3
"""Validate completed benchmark rows and compute non-quality metrics."""
import json
import math
import statistics
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
MODEL_PRICES = {
    "deepseek": {"input_inr_per_million": 14.0, "output_inr_per_million": 55.0},
    "glm": {"input_inr_per_million": 13.5, "output_inr_per_million": 45.0},
}
MODEL_NAMES = {
    "gemini": "gemini-3.5-flash-lite",
    "deepseek": "deepseekv4.1-flash-1017",
    "glm": "glm5.3-flash",
}


def stats(values):
    values = [float(v) for v in values if isinstance(v, (int, float))]
    if not values:
        return None
    values_sorted = sorted(values)
    return {
        "n": len(values),
        "mean": round(statistics.mean(values), 3),
        "median": round(statistics.median(values), 3),
        "min": round(min(values), 3),
        "max": round(max(values), 3),
        "p95_nearest_rank": round(values_sorted[math.ceil(0.95 * len(values)) - 1], 3),
        "total": round(sum(values), 3),
    }


def main():
    raw_path = RESULTS / "raw_results.jsonl"
    rows = [json.loads(line) for line in raw_path.read_text().splitlines() if line.strip()]
    summary = json.loads((RESULTS / "run_summary.json").read_text())
    provider_labels = json.loads((RESULTS / "provider_key.json").read_text())
    successful = [r for r in rows if r.get("ok")]
    failures = [r for r in rows if not r.get("ok")]

    keys = [(r["model_key"], r["mode"], r["context_id"], r["turn_index"]) for r in successful]
    duplicate_successes = [k for k, n in Counter(keys).items() if n != 1]
    expected = {(m, mode, f"C{i}", turn) for m in MODEL_NAMES for mode in ("standard", "teaching") for i in range(1, 6) for turn in range(1, 11)}
    missing = sorted(expected - set(keys))
    unexpected = sorted(set(keys) - expected)
    if duplicate_successes or missing or unexpected or len(successful) != 300:
        raise SystemExit(json.dumps({"duplicate_successes": duplicate_successes, "missing": missing, "unexpected": unexpected, "successful_rows": len(successful)}))

    by_model_mode = defaultdict(list)
    by_model = defaultdict(list)
    for row in successful:
        by_model_mode[(row["model_key"], row["mode"])].append(row)
        by_model[row["model_key"]].append(row)

    groups = []
    for (model_key, mode), group in sorted(by_model_mode.items()):
        input_tokens = sum((r.get("usage") or {}).get("prompt_tokens") or 0 for r in group)
        output_tokens = sum((r.get("usage") or {}).get("completion_tokens") or 0 for r in group)
        price = MODEL_PRICES.get(model_key)
        estimated_cost = None
        if price:
            estimated_cost = round(input_tokens * price["input_inr_per_million"] / 1_000_000 + output_tokens * price["output_inr_per_million"] / 1_000_000, 4)
        groups.append({
            "model_key": model_key,
            "model": MODEL_NAMES[model_key],
            "blind_label": provider_labels[model_key],
            "mode": mode,
            "successful_turns": len(group),
            "visible_answers": sum(bool(r.get("answer")) for r in group),
            "response_latency_ms": stats([r.get("response_latency_ms") for r in group]),
            "elapsed_including_retries_ms": stats([r.get("elapsed_ms") for r in group]),
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "estimated_sarvam_cost_inr": estimated_cost,
            "successful_response_attempts": dict(Counter(str(r.get("attempts", 1)) for r in group)),
        })

    models = []
    for model_key, group in sorted(by_model.items()):
        input_tokens = sum((r.get("usage") or {}).get("prompt_tokens") or 0 for r in group)
        output_tokens = sum((r.get("usage") or {}).get("completion_tokens") or 0 for r in group)
        price = MODEL_PRICES.get(model_key)
        cost = None if not price else round(input_tokens * price["input_inr_per_million"] / 1_000_000 + output_tokens * price["output_inr_per_million"] / 1_000_000, 4)
        models.append({
            "model_key": model_key,
            "model": MODEL_NAMES[model_key],
            "blind_label": provider_labels[model_key],
            "successful_turns": len(group),
            "successful_chats": len({r["session_id"] for r in group}),
            "visible_answers": sum(bool(r.get("answer")) for r in group),
            "response_latency_ms": stats([r.get("response_latency_ms") for r in group]),
            "elapsed_including_retries_ms": stats([r.get("elapsed_ms") for r in group]),
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "estimated_sarvam_cost_inr": cost,
            "response_attempts": sum(r.get("attempts", 1) for r in group),
            "all_http_attempts_including_failed_rows": sum(r.get("attempts", 1) for r in group) + sum(r.get("attempts", 1) for r in failures if r["model_key"] == model_key),
            "failed_request_rows": [{"mode":r.get("mode"),"context_id":r.get("context_id"),"turn":r.get("turn_index"),"status":r.get("status_code"),"attempts":r.get("attempts"),"elapsed_ms":r.get("elapsed_ms")} for r in failures if r["model_key"] == model_key],
        })

    blind = json.loads((RESULTS / "blind_transcripts.json").read_text())
    blind_chat_counts = Counter(s["blind_model_label"] for s in blind["sessions"])
    blind_turn_counts = Counter(s["blind_model_label"] for s in blind["sessions"] for _ in s["turns"])
    output = {
        "benchmark": summary["benchmark"],
        "created_at_utc": summary["created_at_utc"],
        "generation_settings": {"temperature":summary["temperature"],"max_output_tokens":summary["max_output_tokens"],"reasoning_effort":summary["reasoning_effort"],"transient_error_max_attempts":summary.get("max_attempts_for_transient_errors")},
        "corpus_validation": {"successful_responses":len(successful),"expected_responses":300,"failed_request_rows_preserved":len(failures),"duplicate_successes":len(duplicate_successes),"missing_expected_turns":len(missing),"unexpected_turns":len(unexpected),"blind_sessions":len(blind["sessions"]),"blind_turns":sum(len(s["turns"]) for s in blind["sessions"]),"blind_chat_counts_by_label":dict(blind_chat_counts),"blind_turn_counts_by_label":dict(blind_turn_counts),"all_visible":all(bool(r.get("answer")) for r in successful)},
        "latency_definition": {"response_latency_ms":"client-observed provider HTTP round-trip for the successful attempt; RPM pacing excluded","elapsed_including_retries_ms":"provider HTTP durations plus exponential retry waits for the response record; intentional RPM pacing excluded","ttft":"not measured because requests use non-streaming APIs"},
        "retry_policy_note":"Two initial Gemini high-demand 503 sequences each used the then-configured three attempts. After those events, the retry maximum was raised to five with exponential backoff; generation settings and prompts were unchanged.",
        "models":models,
        "by_model_and_mode":groups,
        "failure_summary":[{"model":MODEL_NAMES.get(r["model_key"],r["model_key"]),"mode":r.get("mode"),"context_id":r.get("context_id"),"turn":r.get("turn_index"),"status":r.get("status_code"),"attempts":r.get("attempts"),"error":r.get("error")} for r in failures],
        "pricing_note":"Sarvam cost is estimated from reported input/output tokens at public list rates and excludes GST or account-specific pricing. Gemini cost is not estimated here; the user supplied free-tier quota assumptions.",
    }
    out = RESULTS / "performance_summary.json"
    out.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps({"summary_path":str(out),"validated":output["corpus_validation"],"models":[{k:m[k] for k in ("model","blind_label","successful_turns","response_latency_ms","estimated_sarvam_cost_inr")} for m in models]},indent=2))


if __name__ == "__main__":
    main()
