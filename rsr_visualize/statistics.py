"""Aggregate published capture metadata for the statistics view."""

from bisect import bisect_right
from collections import Counter, defaultdict
from heapq import nsmallest
from math import ceil, isfinite, log2


CATEGORY_LIMIT = 12
PLANNER_X_FIELDS = {"track_start_x_m", "track_full_x_m", "descent_start_x_m", "close_x_m"}


def histogram(values):
    low, high = min(values), max(values)
    if low == high:
        return {"edges": [low, high], "counts": [len(values)]}
    size = min(12, ceil(log2(len(values)) + 1))
    fractions = (index / size for index in range(size + 1))
    edges = [low * (1 - fraction) + high * fraction for fraction in fractions]
    counts = [0] * size
    for value in values:
        counts[min(size - 1, bisect_right(edges, value) - 1)] += 1
    return {"edges": edges, "counts": counts}


def summarize_statistics(episodes):
    numeric = defaultdict(list)
    categories = defaultdict(Counter)
    total = labeled = measured = 0
    for episode in episodes:
        total += 1
        variables = episode["episodeVariables"]
        labeled += bool(variables)
        frame = episode.get("episodeCoordinateFrame", "world")
        if frame == "table" and "descent_start_x_m" in variables and "close_x_m" in variables:
            gap = float(variables["close_x_m"]) - float(variables["descent_start_x_m"])
            if isfinite(gap):
                numeric["descent_to_close_gap_m.table", None].append(gap)
        for field, value in variables.items():
            if field in PLANNER_X_FIELDS:
                if frame not in ("table", "world"):
                    continue
                field = f"{field}.{frame}"
            if isinstance(value, str):
                categories[field][value] += 1
            elif isinstance(value, list):
                for index, component in enumerate(value):
                    if component is not None:
                        numeric[field, index].append(component)
            else:
                numeric[field, None].append(value)

        readbacks = episode.get("episodeReadbacks", {})
        measured += bool(readbacks)
        for field, value in readbacks.items():
            numeric[f"readback.{field}", None].append(value)

    distributions = {}
    for (field, index), values in numeric.items():
        key = field if index is None else f"{field}.{index}"
        distributions[key] = {"count": len(values), **histogram(values)}
    for field, counts in categories.items():
        rows = nsmallest(CATEGORY_LIMIT, counts.items(), key=lambda row: (-row[1], row[0]))
        count = sum(counts.values())
        distributions[field] = {
            "count": count,
            "rows": rows,
            "other": count - sum(value for _, value in rows),
            "otherCategories": len(counts) - len(rows),
        }
    return {"total": total, "labeled": labeled, "measured": measured, "distributions": distributions}
