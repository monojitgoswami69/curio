"""Structure-constrained semantic selection for quiz source context."""
from __future__ import annotations

import math
import re
from typing import Any

SOURCE_CHUNK_LIMIT = 500
CONTEXT_PART_MAX_CHARS = 80_000


def quiz_source_chunk_budget(requested_questions: int) -> int:
    count = min(20, max(3, int(requested_questions)))
    if count <= 5:
        return 60
    if count <= 10:
        return 100
    return 150


def _text(row: dict[str, Any]) -> str:
    return str(row.get("raw_content") or "").strip()


def _number(value: Any, fallback: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return fallback


def _vector(value: Any) -> list[float]:
    if isinstance(value, (list, tuple)):
        try:
            return [float(item) for item in value]
        except (TypeError, ValueError):
            return []
    if not isinstance(value, str):
        return []
    try:
        return [float(item.strip()) for item in value.strip().strip("[]").split(",") if item.strip()]
    except (TypeError, ValueError):
        return []


def _mean_vector(rows: list[dict[str, Any]]) -> list[float]:
    vectors = [v for v in (_vector(row.get("embedding_local")) for row in rows) if v]
    if not vectors or any(len(vector) != len(vectors[0]) for vector in vectors):
        return []
    mean = [sum(vector[i] for vector in vectors) / len(vectors) for i in range(len(vectors[0]))]
    norm = math.sqrt(sum(value * value for value in mean))
    return [value / norm for value in mean] if norm else []


def _cosine(left: list[float], right: list[float]) -> float | None:
    if not left or len(left) != len(right):
        return None
    left_norm = math.sqrt(sum(value * value for value in left))
    right_norm = math.sqrt(sum(value * value for value in right))
    if not left_norm or not right_norm:
        return None
    return sum(a * b for a, b in zip(left, right)) / (left_norm * right_norm)


def _lexical_similarity(left: str, right: str) -> float:
    a = set(re.findall(r"[a-z0-9]{3,}", left.lower()))
    b = set(re.findall(r"[a-z0-9]{3,}", right.lower()))
    return len(a & b) / max(1, len(a | b))


def _quality(text: str) -> float:
    lower = text.lower()
    patterns = (
        r"\b(definition|defined as|refers to|is called|means that)\b",
        r"\b(because|therefore|thus|consequently|results? in|causes?)\b",
        r"\b(for example|example|such as|illustrates?)\b",
        r"\b(whereas|unlike|in contrast|compared with|difference between)\b",
        r"\b(equation|formula|theorem|principle|law)\b",
    )
    signals = sum(len(re.findall(pattern, lower)) for pattern in patterns)
    sentences = len(re.findall(r"[.!?](?:\s|$)", text))
    readable_ratio = len(re.findall(r"[a-z0-9]", text, re.I)) / max(1, len(text))
    boilerplate = bool(re.search(r"\b(table of contents|bibliography|references|index|all rights reserved|copyright \d{4})\b", lower))
    score = (
        0.35 + min(0.25, len(text) / 3600) + min(0.24, signals * 0.06)
        + min(0.12, sentences * 0.015) + min(0.08, readable_ratio * 0.08)
        - (0.45 if boilerplate else 0) - (0.25 if len(text) < 180 else 0)
    )
    return max(0.0, min(1.0, score))


def _same_sequence(left: dict[str, Any], right: dict[str, Any]) -> bool:
    return (
        str(left.get("document_id") or "") == str(right.get("document_id") or "")
        and str(left.get("chapter_id") or "") == str(right.get("chapter_id") or "")
        and _number(right.get("chunk_index"), -1) == _number(left.get("chunk_index"), -2) + 1
    )


def _non_quiz_chapter(row: dict[str, Any]) -> bool:
    label = f"{row.get('chapter_id') or ''} {row.get('chapter_title') or ''}".lower()
    return bool(re.search(r"\b(front\s*matter|preface|table\s+of\s+contents|bibliography|references|index)\b", label))


def _groups(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ordered = sorted(
        (row for row in rows if _text(row)),
        key=lambda row: (
            str(row.get("document_id") or row.get("file_name") or "document"),
            str(row.get("chapter_id") or "unassigned"),
            _number(row.get("chunk_index")),
        ),
    )
    has_substantive_chapters = any(not _non_quiz_chapter(row) for row in ordered)
    quiz_rows = [row for row in ordered if not _non_quiz_chapter(row)] if has_substantive_chapters else ordered
    grouped: dict[str, dict[str, Any]] = {}
    for row in quiz_rows:
        document_id = str(row.get("document_id") or row.get("file_name") or "document")
        chapter_id = str(row.get("chapter_id") or "unassigned")
        key = f"{document_id}\0{chapter_id}"
        chapter_index = row.get("chapter_index")
        chapter_label = row.get("chapter_title") or (f"Chapter {_number(chapter_index) + 1}" if chapter_index is not None else "Unassigned chapter")
        group = grouped.setdefault(key, {
            "key": key,
            "label": f"{row.get('title') or row.get('file_name') or document_id} · {chapter_label}",
            "rows": [],
            "windows": [],
        })
        group["rows"].append(row)

    result = list(grouped.values())
    for group in result:
        cursor = 0
        while cursor < len(group["rows"]):
            bundle = [group["rows"][cursor]]
            while len(bundle) < 3 and cursor + len(bundle) < len(group["rows"]):
                previous = bundle[-1]
                candidate = group["rows"][cursor + len(bundle)]
                if not _same_sequence(previous, candidate):
                    break
                bundle.append(candidate)
            content = "\n".join(_text(row) for row in bundle)
            group["windows"].append({
                "group_key": group["key"],
                "group_label": group["label"],
                "rows": bundle,
                "vector": _mean_vector(bundle),
                "quality": _quality(content),
                "start_index": _number(bundle[0].get("chunk_index")),
                "end_index": _number(bundle[-1].get("chunk_index")),
            })
            cursor += len(bundle)
    return result


def _allocate_slots(groups: list[dict[str, Any]], slots: int) -> dict[str, int]:
    quotas = {group["key"]: 0 for group in groups}
    remaining = max(0, slots)
    active = [group for group in groups if group["windows"]]
    if remaining >= len(active):
        for group in active:
            quotas[group["key"]] = 1
        remaining -= len(active)
    while remaining and active:
        active = [group for group in active if quotas[group["key"]] < len(group["windows"])]
        if not active:
            break
        total_weight = sum(math.sqrt(len(group["rows"])) for group in active)
        shares = []
        assigned = 0
        for group in active:
            exact = remaining * math.sqrt(len(group["rows"])) / total_weight
            amount = min(len(group["windows"]) - quotas[group["key"]], math.floor(exact))
            shares.append((group, exact % 1, amount))
            if amount:
                quotas[group["key"]] += amount
                assigned += amount
        remaining -= assigned
        if not remaining:
            break
        fractional_assigned = 0
        for group, _, _ in sorted(shares, key=lambda share: (-share[1], share[0]["key"])):
            if not remaining:
                break
            if quotas[group["key"]] >= len(group["windows"]):
                continue
            quotas[group["key"]] += 1
            remaining -= 1
            fractional_assigned += 1
        if not assigned and not fractional_assigned:
            break
    return quotas


def _choose_windows(windows: list[dict[str, Any]], count: int) -> list[dict[str, Any]]:
    remaining = list(windows)
    chosen: list[dict[str, Any]] = []
    span = max(1, max((window["end_index"] for window in windows), default=0) - min((window["start_index"] for window in windows), default=0))
    while remaining and len(chosen) < count:
        best = None
        best_score = -1.0
        for candidate in remaining:
            max_similarity = 0.0
            min_distance = 1.0
            for previous in chosen:
                similarity = _cosine(candidate["vector"], previous["vector"])
                if similarity is None:
                    similarity = _lexical_similarity(
                        " ".join(_text(row) for row in candidate["rows"]),
                        " ".join(_text(row) for row in previous["rows"]),
                    )
                max_similarity = max(max_similarity, similarity)
                center_a = (candidate["start_index"] + candidate["end_index"]) / 2
                center_b = (previous["start_index"] + previous["end_index"]) / 2
                min_distance = min(min_distance, abs(center_a - center_b) / span)
            novelty = max(0.0, 1.0 - max_similarity) if chosen else 0.5
            spatial = min_distance if chosen else 0.5
            score = candidate["quality"] * 0.55 + novelty * 0.30 + spatial * 0.15
            if score > best_score or (score == best_score and candidate["start_index"] < (best or {}).get("start_index", math.inf)):
                best, best_score = candidate, score
        if best is None:
            break
        chosen.append(best)
        remaining.remove(best)
    return chosen


def _render_window(window: dict[str, Any], index: int) -> str:
    pages = [int(row["page_start"]) for row in window["rows"] if row.get("page_start") is not None]
    page_label = f"pages {min(pages)}-{max(pages)}" if pages else "page unknown"
    rendered_chunks = []
    for row in window["rows"]:
        chunk_id = row.get("id") or f"{row.get('document_id') or 'doc'}:{row.get('chunk_index', 'x')}"
        rendered_chunks.append(f"[[chunk:{chunk_id} page:{row.get('page_start') or 'unknown'}]]\n{_text(row)}")
    chunks = "\n\n".join(rendered_chunks)
    return f"=== CONTEXT WINDOW {index + 1} | {window['group_label']} | {page_label} ===\n{chunks}"


def select_quiz_context(
    rows: list[dict[str, Any]], max_chunks: int = SOURCE_CHUNK_LIMIT, part_max_chars: int = CONTEXT_PART_MAX_CHARS
) -> dict[str, Any]:
    max_chunks = max(3, min(SOURCE_CHUNK_LIMIT, int(max_chunks)))
    part_max_chars = max(1_000, int(part_max_chars))
    groups = _groups(rows)
    all_windows = [window for group in groups for window in group["windows"]]
    target_windows = min(len(all_windows), max_chunks // 3)
    quotas = _allocate_slots(groups, target_windows)
    selected = [
        window
        for group in groups
        for window in _choose_windows(group["windows"], quotas.get(group["key"], 0))
    ]
    selected_count = sum(len(window["rows"]) for window in selected)
    if selected_count < max_chunks:
        selected_set = set(id(window) for window in selected)
        remainder = sorted(
            (window for window in all_windows if id(window) not in selected_set and len(window["rows"]) <= max_chunks - selected_count),
            key=lambda window: (-window["quality"], window["group_key"], window["start_index"]),
        )
        for window in remainder:
            if selected_count + len(window["rows"]) > max_chunks:
                continue
            selected.append(window)
            selected_count += len(window["rows"])
            if selected_count >= max_chunks:
                break

    if max_chunks - selected_count >= 2:
        selected_set = {id(window) for window in selected}
        pairs = []
        for window in all_windows:
            if id(window) in selected_set or len(window["rows"]) < 3:
                continue
            for pair_rows in (window["rows"][:2], window["rows"][1:3]):
                pair_text = "\n".join(_text(row) for row in pair_rows)
                pairs.append({
                    **window,
                    "rows": pair_rows,
                    "vector": _mean_vector(pair_rows),
                    "quality": _quality(pair_text),
                    "start_index": _number(pair_rows[0].get("chunk_index")),
                    "end_index": _number(pair_rows[-1].get("chunk_index")),
                })
        if pairs:
            selected.append(sorted(pairs, key=lambda window: (-window["quality"], window["group_key"], window["start_index"]))[0])
            selected_count += 2

    selected.sort(key=lambda window: (window["group_key"], window["start_index"]))
    chunks = [row for window in selected for row in window["rows"]]
    context_parts: list[dict[str, Any]] = []
    part_windows: list[dict[str, Any]] = []
    part_text = ""
    part_ids: list[str] = []

    def flush() -> None:
        nonlocal part_windows, part_text, part_ids
        if not part_windows:
            return
        labels = list(dict.fromkeys(window["group_label"] for window in part_windows))
        context_parts.append({
            "id": f"quiz-context-part-{len(context_parts) + 1}",
            "label": "; ".join(labels),
            "context_text": part_text,
            "chunk_ids": list(dict.fromkeys(part_ids)),
            "char_count": len(part_text),
        })
        part_windows, part_text, part_ids = [], "", []

    for window in selected:
        rendered = _render_window(window, len(part_windows))
        addition = f"\n\n{rendered}" if part_text else rendered
        if part_text and len(part_text) + len(addition) > part_max_chars:
            flush()
            rendered = _render_window(window, 0)
            addition = rendered
        part_text += addition
        part_windows.append(window)
        part_ids.extend(str(row.get("id") or f"{row.get('document_id') or 'doc'}:{row.get('chunk_index', 'x')}") for row in window["rows"])
    flush()
    return {"chunks": chunks, "context_parts": context_parts, "window_count": len(selected)}


def deduplicate_quiz_questions(questions: list[dict[str, Any]], count: int) -> list[dict[str, Any]]:
    selected: list[dict[str, Any]] = []
    token_sets: list[set[str]] = []
    for question in questions:
        text = re.sub(r"[^a-z0-9]+", " ", str(question.get("question") or "").lower()).strip()
        tokens = {token for token in text.split() if len(token) > 2}
        if not tokens:
            continue
        duplicate = False
        for existing in token_sets:
            similarity = len(tokens & existing) / max(1, len(tokens | existing))
            if similarity >= 0.78:
                duplicate = True
                break
        if not duplicate:
            selected.append(question)
            token_sets.append(tokens)
        if len(selected) >= count:
            break
    return selected
