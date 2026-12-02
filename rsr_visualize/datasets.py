"""Normalize captured datasets into the viewer's episode model."""

from collections import Counter
from dataclasses import dataclass
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from typing import Callable


@dataclass(frozen=True)
class Source:
    name: str
    path: Path
    format: str = "custom01"


@dataclass(frozen=True)
class Camera:
    name: str
    times: tuple[float, ...]
    images: tuple[Path, ...]
    missing: int


@dataclass(frozen=True)
class Episode:
    summary: dict
    times: tuple[float, ...] = ()
    indices: tuple[int, ...] = ()
    series: tuple[dict, ...] = ()
    cameras: tuple[Camera, ...] = ()
    task: dict | None = None
    clock: str = ""


def object_or_empty(value):
    return value if isinstance(value, dict) else {}


def number(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
        return value
    return None


def channel(frame, section, group):
    return object_or_empty(object_or_empty(frame.get(section)).get(group))


def arm_groups(info):
    robot = object_or_empty(info.get("robot"))
    mapped = {
        f"{name}_arm" for name, model in robot.items() if object_or_empty(model).get("joint_map")
    }
    groups = set()
    for section in ("states", "actions"):
        for name, item in object_or_empty(info.get(section)).items():
            if name in mapped or name == "arm" or name.endswith("_arm") or name.startswith("arm_"):
                keys = object_or_empty(item).get("keys")
                if (isinstance(keys, list) and keys and all(isinstance(k, str) and k for k in keys)
                        and len(set(keys)) == len(keys)):
                    groups.add(name)
    return sorted(groups)


def unit_for(info, schema, group, joint, position, signal):
    units = schema.get("units")
    unit = units.get(joint) if isinstance(units, dict) else (
        units[position] if isinstance(units, list) and position < len(units) else None
    )
    if isinstance(unit, str) and unit:
        return unit if signal != "velocity" else f"{unit}/s"
    if info.get("author") == "rsr_piperx" and group == "left_arm":
        if joint == "gripper":
            return "归一化/s" if signal == "velocity" else "归一化"
        if re.fullmatch(r"joint[1-6]", joint):
            return "rad/s" if signal == "velocity" else "rad"
    return ""


def read_series(info, frames, groups):
    for signal, section, field in (
        ("position", "states", "qpos"),
        ("velocity", "states", "qvel"),
        ("command", "actions", "qpos"),
    ):
        for group in groups:
            schema = object_or_empty(object_or_empty(info.get(section)).get(group))
            keys = schema.get("keys")
            if (not isinstance(keys, list) or not keys
                    or any(not isinstance(key, str) or not key for key in keys)
                    or len(set(keys)) != len(keys)):
                continue
            vectors = [channel(frame, section, group).get(field) for frame in frames]
            for position, joint in enumerate(keys):
                values = [
                    number(vector[position]) if isinstance(vector, list) and len(vector) == len(keys)
                    else None
                    for vector in vectors
                ]
                if any(value is not None for value in values):
                    yield {
                        "signal": signal,
                        "group": group,
                        "joint": joint,
                        "unit": unit_for(info, schema, group, joint, position, signal),
                        "values": values,
                    }


def read_clock(frames, indices, groups, fps):
    for group in groups:
        stamps = [number(channel(frame, "states", group).get("timestamp")) for frame in frames]
        if all(stamp is not None for stamp in stamps) and all(
            previous < current for previous, current in zip(stamps, stamps[1:])
        ):
            origin = stamps[0]
            return tuple(stamp - origin for stamp in stamps), origin, f"states.{group}.timestamp"
    return tuple((index - indices[0]) / fps for index in indices), None, "idx / info.fps"


def read_cameras(directory, frames, times, origin):
    records = {}
    for frame, time in zip(frames, times):
        for name, entry in object_or_empty(frame.get("colors")).items():
            entry = object_or_empty(entry)
            stamp = number(entry.get("timestamp"))
            camera_time = stamp - origin if origin is not None and stamp is not None else time
            records.setdefault(name, []).append((camera_time, entry.get("path")))

    for name, entries in sorted(records.items()):
        images = {}
        missing = len(frames) - len(entries)
        for time, value in entries:
            if not isinstance(value, str) or not value or Path(value).is_absolute():
                missing += 1
                continue
            path = (directory / value).resolve()
            if (not path.is_relative_to(directory)
                    or path.suffix.lower() not in {".jpg", ".jpeg"} or not path.is_file()):
                missing += 1
                continue
            images[time] = path
        if images:
            stamps = tuple(sorted(images))
            yield Camera(name, stamps, tuple(images[time] for time in stamps), missing)


def read_custom01(manifest, summary):
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    info = object_or_empty(object_or_empty(payload).get("info"))
    fps = number(info.get("fps"))
    frames = object_or_empty(payload).get("data")
    if fps is None or fps <= 0:
        raise ValueError("info.fps 缺失或无效")
    if not isinstance(frames, list) or not frames or any(not isinstance(row, dict) for row in frames):
        raise ValueError("data 需要包含至少一条有效的帧记录")
    indices = tuple(frame.get("idx") for frame in frames)
    if any(type(index) is not int or index < 0 for index in indices) or any(
        previous >= current for previous, current in zip(indices, indices[1:])
    ):
        raise ValueError("帧 idx 必须为严格递增的非负整数")
    groups = arm_groups(info)
    series = tuple(read_series(info, frames, groups))
    if not any(line["signal"] == "position" for line in series):
        raise ValueError("未找到已声明的机械臂状态位置")
    times, origin, clock = read_clock(frames, indices, groups, fps)
    cameras = tuple(read_cameras(manifest.parent, frames, times, origin))
    task = {
        key: value for key, value in object_or_empty(payload.get("text")).items()
        if key in {"goal", "desc", "steps"} and isinstance(value, str)
    }
    return Episode(
        {
            **summary,
            "status": "ready",
            "fps": fps,
            "frameCount": len(frames),
            "duration": times[-1],
            "cameraCount": len(cameras),
            "formatVersion": info.get("version") if isinstance(info.get("version"), str) else "",
        },
        times, indices, series, cameras, task, clock,
    )


def custom01_locations(root):
    if root.is_file():
        if root.name == "data.json":
            parent = root.parent
            yield parent.parent if parent.name == "data" else parent, root
        return
    for manifest in (root / "data.json", root / "data" / "data.json"):
        if manifest.is_file():
            name_path = root.parent if root.name == "data" else root
            yield name_path, manifest
            return
    if (root / "colors").is_dir() or (root / "cache" / "request.json").is_file():
        yield root.parent if root.name == "data" else root, root / "data.json"
        return
    for child in sorted(root.iterdir()):
        if not child.is_dir() or child.name.startswith("."):
            continue
        direct = child / "data.json"
        nested = child / "data" / "data.json"
        if direct.is_file() or (child / "colors").is_dir():
            yield child, direct
        elif nested.is_file() or (child / "data").is_dir():
            yield child, nested


@dataclass(frozen=True)
class Adapter:
    locations: Callable
    read: Callable


ADAPTERS = {"custom01": Adapter(custom01_locations, read_custom01)}


def read_catalog(sources):
    source_rows = []
    episodes = {}
    for source in sources:
        source_id = sha256(f"{source.format}\0{source.name}\0{source.path}".encode()).hexdigest()[:16]
        source_row = {
            "id": source_id, "name": source.name, "path": str(source.path), "format": source.format,
            "count": 0, "ready": 0,
        }
        source_rows.append(source_row)
        adapter = ADAPTERS[source.format]
        try:
            locations = list(adapter.locations(source.path))
        except OSError as error:
            source_row["error"] = f"无法读取数据目录（{error.strerror}）"
            continue
        if not locations:
            source_row["error"] = "找不到 custom01 episode"
            continue
        names = [re.split(r"_(?=[-+]?\d)", path.name, maxsplit=1)[0] for path, _ in locations]
        counts = Counter(names)
        for (path, manifest), label in zip(locations, names):
            manifest = manifest.resolve()
            scope = source.path if source.path.is_dir() else source.path.parent
            if not manifest.is_relative_to(scope):
                continue
            episode_id = sha256(f"{source_id}\0{manifest}".encode()).hexdigest()[:20]
            summary = {
                "id": episode_id,
                "name": path.name,
                "label": label if counts[label] == 1 else path.name,
                "source": source_id,
            }
            if manifest.is_file():
                try:
                    episode = adapter.read(manifest, summary)
                except (OSError, ValueError, RuntimeError, OverflowError) as error:
                    episode = Episode({**summary, "status": "invalid", "reason": str(error)})
            else:
                episode = Episode({
                    **summary, "status": "pending", "reason": "尚未发布 data.json",
                })
            episodes[episode_id] = episode
            source_row["count"] += 1
            source_row["ready"] += episode.summary["status"] == "ready"
    return source_rows, episodes
