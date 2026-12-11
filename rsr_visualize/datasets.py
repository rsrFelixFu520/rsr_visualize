"""Normalize captured datasets into the viewer's episode model."""

from collections import Counter
from codecs import utf_8_decode
from dataclasses import dataclass
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
from stat import S_ISDIR, S_ISLNK, S_ISREG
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


@dataclass(frozen=True, slots=True)
class EpisodeEntry:
    summary: dict
    manifest: str
    format: str


MANIFEST_ERRORS = (OSError, ValueError, RuntimeError, OverflowError)
MANIFEST_PREFIX_SIZE = 16 * 1024
JSON_DECODER = json.JSONDecoder()
JSON_WHITESPACE = re.compile(r"[ \t\n\r]*")
JSON_FIELD_SEPARATOR = re.compile(r"[ \t\n\r]*:[ \t\n\r]*")
JSON_NEXT_FIELD = re.compile(r"[ \t\n\r]*,[ \t\n\r]*")
LABEL_SUFFIX = re.compile(r"_(?=[-+]?\d)")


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


def finite_metadata_number(value):
    try:
        return number(value)
    except OverflowError:
        return None


def read_episode_variables(info):
    """Expose published sampling labels without making them required for replay."""
    parameters = object_or_empty(info.get("episode_parameters"))
    configured = object_or_empty(parameters.get("configured"))
    variables = {
        "angle_deg": configured.get("edge_angle_deg"),
        "lighting_scale": configured.get("ceiling_fixture_scale"),
        "speed_m_s": configured.get("speed_m_s"),
        "position_m": configured.get("lateral_offset_m"),
        "edge_clearance_m": configured.get("inset_m"),
        "cap_direction": configured.get("cap_direction"),
        "pusher_outfit": object_or_empty(parameters.get("bottle_pusher")).get("outfit"),
        **object_or_empty(parameters.get("variables")),
    }
    scalars = (
        "angle_deg", "lighting_scale", "speed_m_s", "position_m", "edge_clearance_m",
        "track_start_x_m", "track_full_x_m", "descent_start_x_m", "close_x_m", "launch_s",
    )
    categories = (
        "cap_direction", "pusher_outfit", "table_material", "bottle_material",
        "robot_material", "wrist_material", "wall_material", "light_tint",
    )

    result = {key: value for key in scalars if (value := finite_metadata_number(variables.get(key))) is not None}
    for key in categories:
        value = variables.get(key)
        if isinstance(value, str) and value.strip():
            result[key] = value
    for key, length in (("initial_joint_offsets_deg", 6), ("fill_color_rgb", 3)):
        value = variables.get(key)
        if isinstance(value, list) and len(value) == length:
            components = [finite_metadata_number(item) for item in value]
            if any(item is not None for item in components):
                result[key] = components
    return result


def read_table_readbacks(table_frame):
    """Keep measured bottle positions and tracking errors separate from sampled gate values."""
    readbacks = {}
    for event in ("track_start", "track_full", "descent_gate", "close_start", "first_bilateral_contact"):
        position = table_frame.get(f"bottle_center_at_{event}_xy_m")
        if isinstance(position, list) and len(position) == 2:
            if (x := finite_metadata_number(position[0])) is not None:
                readbacks[f"{event}_x_m"] = x

    preparation = object_or_empty(table_frame.get("track_preparation"))
    for stage in ("start", "full_tracking"):
        entry = object_or_empty(preparation.get(stage))
        for field in ("time_s", "horizontal_error_m", "vertical_error_m"):
            if (value := finite_metadata_number(entry.get(field))) is not None:
                readbacks[f"track_preparation.{stage}.{field}"] = value
    return readbacks


def frame_rate(info):
    fps = number(info.get("fps"))
    if fps is None or fps <= 0:
        raise ValueError("info.fps 缺失或无效")
    return fps


def frame_indices(frames):
    if not isinstance(frames, list) or not frames or any(not isinstance(row, dict) for row in frames):
        raise ValueError("data 需要包含至少一条有效的帧记录")
    indices = tuple(frame.get("idx") for frame in frames)
    if any(type(index) is not int or index < 0 for index in indices) or any(
        previous >= current for previous, current in zip(indices, indices[1:])
    ):
        raise ValueError("帧 idx 必须为严格递增的非负整数")
    return indices


def custom01_metadata(info, fps):
    parameters = object_or_empty(info.get("episode_parameters"))
    coordinate_frame = parameters.get("coordinate_frame", "world")
    if coordinate_frame == "usd_world":
        coordinate_frame = "world"
    metadata = {
        "status": "ready",
        "fps": fps,
        "formatVersion": info.get("version") if isinstance(info.get("version"), str) else "",
        "episodeVariables": read_episode_variables(info),
        "episodeCoordinateFrame": coordinate_frame if coordinate_frame in ("table", "world") else None,
    }
    if coordinate_frame == "table":
        readbacks = read_table_readbacks(object_or_empty(parameters.get("table_frame")))
        if readbacks:
            metadata["episodeReadbacks"] = readbacks
    return metadata


def custom01_prefix(text):
    """Read the producer's top-level metadata and first frame from a bounded prefix."""
    start = JSON_WHITESPACE.match(text).end()
    if text[start:start + 1] != "{":
        return None
    cursor = JSON_WHITESPACE.match(text, start + 1).end()
    info = None
    try:
        while True:
            key, cursor = JSON_DECODER.raw_decode(text, cursor)
            separator = JSON_FIELD_SEPARATOR.match(text, cursor)
            if not isinstance(key, str) or not separator:
                return None
            cursor = separator.end()
            if key == "data":
                if not isinstance(info, dict) or text[cursor:cursor + 1] != "[":
                    return None
                cursor = JSON_WHITESPACE.match(text, cursor + 1).end()
                frame, _ = JSON_DECODER.raw_decode(text, cursor)
                return info, [frame]
            value, cursor = JSON_DECODER.raw_decode(text, cursor)
            if key == "info":
                info = value
            separator = JSON_NEXT_FIELD.match(text, cursor)
            if not separator:
                return None
            cursor = separator.end()
    except json.JSONDecodeError:
        return None


def check_position(info, frames, groups):
    first_line = next(read_series(info, frames, groups), None)
    if first_line is None or first_line["signal"] != "position":
        raise ValueError("未找到已声明的机械臂状态位置")


def summarize_custom01(manifest):
    with open(manifest, "rb") as stream:
        prefix = stream.read(MANIFEST_PREFIX_SIZE)
        for limit in (MANIFEST_PREFIX_SIZE, 4 * MANIFEST_PREFIX_SIZE):
            if len(prefix) != limit:
                break
            header = custom01_prefix(utf_8_decode(prefix, "strict", False)[0])
            if header is not None:
                info, frames = header
                try:
                    fps = frame_rate(info)
                    frame_indices(frames)
                    check_position(info, frames, arm_groups(info))
                except ValueError:
                    break  # Older captures may only have joint positions in later frames.
                else:
                    return custom01_metadata(info, fps)
            if limit == MANIFEST_PREFIX_SIZE:
                prefix += stream.read(3 * MANIFEST_PREFIX_SIZE)
        prefix += stream.read()
    payload = object_or_empty(json.loads(prefix.decode("utf-8")))
    info = object_or_empty(payload.get("info"))
    fps = frame_rate(info)
    frames = payload.get("data")
    indices = frame_indices(frames)
    groups = arm_groups(info)
    check_position(info, frames, groups)
    times, _, _ = read_clock(frames, indices, groups, fps)
    return {**custom01_metadata(info, fps), "duration": times[-1]}


def read_custom01(manifest, summary):
    manifest = Path(manifest)
    payload = object_or_empty(json.loads(manifest.read_text(encoding="utf-8")))
    info = object_or_empty(payload.get("info"))
    fps = frame_rate(info)
    frames = payload.get("data")
    indices = frame_indices(frames)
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
            **custom01_metadata(info, fps),
            "frameCount": len(frames),
            "duration": times[-1],
            "cameraCount": len(cameras),
        },
        times, indices, series, cameras, task, clock,
    )


def data_manifest(directory):
    path = os.path.join(directory, "data.json")
    try:
        mode = os.lstat(path).st_mode
    except (FileNotFoundError, NotADirectoryError):
        return path, False
    if S_ISLNK(mode):
        path = os.path.realpath(path)
        return path, os.path.isfile(path)
    return path, S_ISREG(mode)


def custom01_locations(root):
    if root.is_file():
        if root.name == "data.json":
            parent = root.parent
            yield (parent.parent if parent.name == "data" else parent).name, str(root), True
        return
    name = (root.parent if root.name == "data" else root).name
    direct, published = data_manifest(root)
    if published:
        yield name, direct, True
        return
    nested, published = data_manifest(os.path.realpath(root / "data"))
    if published:
        yield name, nested, True
        return
    if (root / "colors").is_dir() or (root / "cache" / "request.json").is_file():
        yield name, direct, False
        return
    with os.scandir(root) as entries:
        children = sorted((child for child in entries if not child.name.startswith(".") and child.is_dir()),
                          key=lambda child: child.name)
    for child in children:
        directory = os.path.realpath(child.path) if child.is_symlink() else child.path
        direct, published = data_manifest(directory)
        if published or os.path.isdir(os.path.join(directory, "colors")):
            yield child.name, direct, published
            continue
        nested = os.path.join(directory, "data")
        try:
            mode = os.lstat(nested).st_mode
        except (FileNotFoundError, NotADirectoryError):
            continue
        if S_ISLNK(mode):
            nested = os.path.realpath(nested)
            if not os.path.isdir(nested):
                continue
        elif not S_ISDIR(mode):
            continue
        manifest, published = data_manifest(nested)
        yield child.name, manifest, published


@dataclass(frozen=True)
class Adapter:
    locations: Callable
    summarize: Callable
    read: Callable


ADAPTERS = {"custom01": Adapter(custom01_locations, summarize_custom01, read_custom01)}


def manifest_summary(adapter, manifest, published):
    if published:
        try:
            return adapter.summarize(manifest)
        except FileNotFoundError:
            pass
        except MANIFEST_ERRORS as error:
            return {"status": "invalid", "reason": str(error)}
    return {"status": "pending", "reason": "尚未发布 data.json"}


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
        labels = [LABEL_SUFFIX.split(name, maxsplit=1)[0] for name, _, _ in locations]
        counts = Counter(labels)
        scope = source.path if source.path.is_dir() else source.path.parent
        prefix = os.path.normcase(str(scope)).rstrip(os.sep) + os.sep
        for (name, manifest, published), label in zip(locations, labels):
            if not os.path.normcase(manifest).startswith(prefix):
                continue
            episode_id = sha256(f"{source_id}\0{manifest}".encode()).hexdigest()[:20]
            summary = {
                "id": episode_id,
                "name": name,
                "label": label if counts[label] == 1 else name,
                "source": source_id,
                "order": len(episodes),
                **manifest_summary(adapter, manifest, published),
            }
            if episode_id in episodes:
                summary["order"] = episodes[episode_id].summary["order"]
                source_row["ready"] -= episodes[episode_id].summary["status"] == "ready"
            else:
                source_row["count"] += 1
            episodes[episode_id] = EpisodeEntry(summary, manifest, source.format)
            source_row["ready"] += summary["status"] == "ready"
        if not source_row["count"]:
            source_row["error"] = "找不到数据源范围内的 custom01 episode"
    return source_rows, episodes
