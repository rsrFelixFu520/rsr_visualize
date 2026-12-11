"""Index episodes across all configured dataset sources."""

from collections import Counter
from dataclasses import dataclass
from hashlib import sha256
import re
from typing import Callable

from .datasets import Episode, MANIFEST_ERRORS, scan_custom01
from .lerobot import scan_lerobot


@dataclass(frozen=True, slots=True)
class EpisodeEntry:
    summary: dict
    read: Callable[[dict], Episode]


ADAPTERS = {"custom01": scan_custom01, "lerobot": scan_lerobot}
LABEL_SUFFIX = re.compile(r"_(?=[-+]?\d)")


def read_catalog(sources):
    source_rows = []
    episodes = {}
    for source in sources:
        format_name = source.format
        if format_name == "auto":
            format_name = "lerobot" if (source.path / "meta/info.json").is_file() else "custom01"
        source_id = sha256(f"{format_name}\0{source.name}\0{source.path}".encode()).hexdigest()[:16]
        source_row = {
            "id": source_id, "name": source.name, "path": str(source.path), "format": format_name,
            "count": 0, "ready": 0,
        }
        source_rows.append(source_row)
        try:
            locations = list(ADAPTERS[format_name](source.path))
        except MANIFEST_ERRORS as error:
            source_row["error"] = f"无法读取 {format_name} 数据源：{error}"
            continue
        if not locations:
            source_row["error"] = f"找不到 {format_name} Episode"
            continue
        labels = [LABEL_SUFFIX.split(item.name, maxsplit=1)[0] if format_name == "custom01"
                  else item.name for item in locations]
        counts = Counter(labels)
        for item, label in zip(locations, labels):
            episode_id = sha256(f"{source_id}\0{item.identifier}".encode()).hexdigest()[:20]
            summary = {
                "id": episode_id,
                "name": item.name,
                "label": label if counts[label] == 1 else item.name,
                "source": source_id,
                "order": len(episodes),
                **item.summary,
            }
            if episode_id in episodes:
                summary["order"] = episodes[episode_id].summary["order"]
                source_row["ready"] -= episodes[episode_id].summary["status"] == "ready"
            else:
                source_row["count"] += 1
            episodes[episode_id] = EpisodeEntry(summary, item.read)
            source_row["ready"] += summary["status"] == "ready"
    return source_rows, episodes
