#!/usr/bin/env python3
"""Recompute retrieval metrics and summarize raw Docker stats for the matrix."""
from __future__ import annotations

import argparse
import json
import math
import re
import statistics
from pathlib import Path
from typing import Any

BASE = Path(__file__).parent
SCENARIOS = ["current_rerank", "small_rerank", "current_no_rerank", "small_no_rerank"]
ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
MEM = re.compile(r"([0-9.]+)\s*(B|KiB|MiB|GiB|kB|MB|GB)")


def summary(values: list[float]) -> dict[str, float | int | None]:
    if not values:
        return {"n": 0, "mean": None, "median": None, "p50": None, "p95": None, "min": None, "max": None}
    ordered = sorted(values)
    def at(p: float) -> float:
        return ordered[max(0, math.ceil(p * len(ordered)) - 1)]
    return {"n": len(values), "mean": round(statistics.mean(values), 4),
            "median": round(statistics.median(values), 4), "p50": round(at(.5), 4),
            "p95": round(at(.95), 4), "min": round(min(values), 4), "max": round(max(values), 4)}


def quality(rows: list[dict[str, Any]]) -> dict[str, Any]:
    rows = [r for r in rows if r["gold_ids"]]
    out: dict[str, Any] = {"queries": len(rows)}
    for k in (1, 5, 10):
        hit = []
        recall = []
        for row in rows:
            found = sum(chunk_id in row["gold_ids"] for chunk_id in row["ranked_ids"][:k])
            hit.append(found > 0)
            recall.append(found / len(row["gold_ids"]))
        out[f"hit_rate_at_{k}"] = round(statistics.mean(hit), 5) if hit else None
        out[f"recall_at_{k}"] = round(statistics.mean(recall), 5) if recall else None
    candidate_recalls, rr, ndcg = [], [], []
    for row in rows:
        candidate_recalls.append(sum(x in row["gold_ids"] for x in row["candidate_ids"][:40]) / len(row["gold_ids"]))
        ranks = [i + 1 for i, x in enumerate(row["ranked_ids"][:10]) if x in row["gold_ids"]]
        rr.append(1 / ranks[0] if ranks else 0.0)
        dcg = sum(1 / math.log2(position + 1) for position in ranks)
        idcg = sum(1 / math.log2(position + 1) for position in range(1, min(len(row["gold_ids"]), 10) + 1))
        ndcg.append(dcg / idcg if idcg else 0.0)
    out["candidate_recall_at_40"] = round(statistics.mean(candidate_recalls), 5) if candidate_recalls else None
    out["mrr_at_10"] = round(statistics.mean(rr), 5) if rr else None
    out["ndcg_at_10"] = round(statistics.mean(ndcg), 5) if ndcg else None
    return out


def bytes_value(value: str) -> float:
    number, unit = MEM.fullmatch(value.strip()).groups()
    factor = {"B": 1, "KiB": 1024, "MiB": 1024**2, "GiB": 1024**3,
              "kB": 1000, "MB": 1000**2, "GB": 1000**3}[unit]
    return float(number) * factor


def docker_stats(name: str) -> dict[str, Any]:
    path = BASE / "results" / f"{name}.docker_stats.csv"
    if not path.exists():
        return {"samples": 0, "sample_interval_s": "about 1", "memory_peak_mib": None, "cpu_peak_percent": None}
    text = ANSI.sub("", path.read_text(errors="replace")).replace("\x00", "")
    usage_mib, cpu = [], []
    for line in text.splitlines():
        fields = [x.strip() for x in line.split(",")]
        if len(fields) < 4 or name not in fields[0]:
            continue
        try:
            cpu.append(float(fields[1].rstrip("%")))
            memory_match = MEM.search(fields[2])
            if memory_match:
                usage_mib.append(bytes_value(memory_match.group(0)) / (1024**2))
        except (ValueError, AttributeError):
            continue
    return {"samples": len(cpu), "sample_interval_s": "about 1",
            "memory_peak_mib": round(max(usage_mib), 2) if usage_mib else None,
            "memory_min_mib": round(min(usage_mib), 2) if usage_mib else None,
            "cpu_peak_percent": round(max(cpu), 2) if cpu else None,
            "raw_file": str(path.relative_to(BASE))}


def load_result(name: str) -> dict[str, Any]:
    path = BASE / "results" / f"{name}.json"
    data = json.loads(path.read_text())
    rows = data["evaluation"]["query_observations"]
    answerable = [r for r in rows if r["gold_ids"]]
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in answerable:
        groups.setdefault(row["scenario"], []).append(row)
    data["evaluation"]["quality"] = {
        "all_answerable": quality(answerable),
        "by_scenario": {key: quality(value) for key, value in sorted(groups.items())},
    }
    latency_by_scenario = {}
    for key in sorted({r["scenario"] for r in rows}):
        subset = [r for r in rows if r["scenario"] == key]
        latency_by_scenario[key] = {
            field: summary([float(r[field]) for r in subset])
            for field in ("embedding_http_ms", "database_ms", "reranker_http_ms", "end_to_end_ms")
        }
    data["evaluation"]["latency_by_scenario_ms"] = latency_by_scenario
    unsupported = [r for r in rows if r["scenario"] == "unsupported"]
    scores = [float(r["top_score"]) for r in unsupported if r["top_score"] is not None]
    data["evaluation"]["unsupported_reranker_scores"] = summary(scores)
    data["evaluation"]["unsupported_above_app_threshold_minus_3"] = sum(x >= -3 for x in scores) if scores else None
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    return data


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", type=Path, default=BASE / "results" / "summary.json")
    args = ap.parse_args()
    data = {name: load_result(name) for name in SCENARIOS}
    compact = {}
    for name, result in data.items():
        ev = result["evaluation"]
        compact[name] = {
            "embedding_model": result["embedding_model"], "reranker_enabled": result["reranker_enabled"],
            "corpus": result["corpus"], "ingestion": result["ingestion"],
            "quality": ev["quality"], "latency_ms": ev["latency_ms"],
            "latency_by_scenario_ms": ev["latency_by_scenario_ms"],
            "unsupported_reranker_scores": ev["unsupported_reranker_scores"],
            "unsupported_above_app_threshold_minus_3": ev["unsupported_above_app_threshold_minus_3"],
            "docker_stats": docker_stats(name),
        }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(compact, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({name: {"quality": compact[name]["quality"]["all_answerable"],
                            "latency_ms": compact[name]["latency_ms"]["end_to_end_retrieval"],
                            "docker_stats": compact[name]["docker_stats"]}
                      for name in SCENARIOS}, indent=2))


if __name__ == "__main__":
    main()
