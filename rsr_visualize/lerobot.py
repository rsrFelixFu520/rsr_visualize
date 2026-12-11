"""Read local LeRobot v3 episode indexes, Parquet signals, and MP4 segments."""

from functools import partial
import json
from pathlib import Path

from .datasets import (
    Camera, Episode, EpisodeLocation, VideoSegment, frame_indices, frame_rate, number,
    object_or_empty, unit_for,
)


EPISODE_COLUMNS = (
    "episode_index", "length", "tasks", "data/chunk_index", "data/file_index",
    "dataset_from_index", "dataset_to_index",
)
VIDEO_FIELDS = ("chunk_index", "file_index", "from_timestamp", "to_timestamp")
FRAME_COLUMNS = ("index", "episode_index", "frame_index", "timestamp")


def open_parquet(path):
    try:
        from pyarrow.parquet import ParquetFile
    except ImportError as error:
        raise RuntimeError("读取 LeRobot 需要 PyArrow，请在当前 Python 环境安装本项目") from error
    return ParquetFile(path)


def dataset_path(root, value, suffix):
    path = (root / value).resolve()
    if Path(value).is_absolute() or not path.is_relative_to(root) or path.suffix != suffix:
        raise ValueError(f"LeRobot 文件路径无效：{value}")
    return path


def shard_path(root, pattern, row, prefix, suffix, **fields):
    chunk = row.get(f"{prefix}/chunk_index")
    file = row.get(f"{prefix}/file_index")
    if any(type(index) is not int or index < 0 for index in (chunk, file)):
        raise ValueError(f"LeRobot 分片索引无效：{prefix}")
    if not isinstance(pattern, str) or not pattern:
        raise ValueError(f"LeRobot 缺少文件路径模板：{prefix}")
    try:
        value = pattern.format(chunk_index=chunk, file_index=file, **fields)
    except (AttributeError, IndexError, KeyError, ValueError) as error:
        raise ValueError(f"LeRobot 文件路径模板无效：{pattern}") from error
    return dataset_path(root, value, suffix)


def episode_groups(parquet, episode_index):
    column = next((i for i in range(len(parquet.schema))
                   if parquet.schema.column(i).path == "episode_index"), None)
    for i in range(parquet.num_row_groups):
        stats = parquet.metadata.row_group(i).column(column).statistics if column is not None else None
        if stats is None or not stats.has_min_max or stats.min <= episode_index <= stats.max:
            yield i


def read_frames(path, episode_index, signals):
    with open_parquet(path) as parquet:
        names = parquet.schema_arrow.names
        if any(key not in names for key in FRAME_COLUMNS):
            raise ValueError("LeRobot 帧表缺少 index、episode_index、frame_index 或 timestamp")
        groups = list(episode_groups(parquet, episode_index))
        columns = [*FRAME_COLUMNS, *(key for key in signals if key in names)]
        table = parquet.read_row_groups(groups, columns=columns)
    rows = [i for i, value in enumerate(table["episode_index"].to_pylist()) if value == episode_index]
    return table.take(rows).to_pylist() if rows else []


def read_series(features, signals, frames, piper_x):
    for key, signal in signals.items():
        schema = object_or_empty(features[key])
        shape = schema.get("shape")
        if (not isinstance(shape, list) or len(shape) != 1
                or type(shape[0]) is not int or shape[0] <= 0):
            continue
        width = shape[0]
        names = schema.get("names")
        if not isinstance(names, list) or len(names) != width:
            names = [None] * width
        vectors = [row.get(key) for row in frames]
        for index, name in enumerate(names):
            name = name if isinstance(name, str) and name else f"分量 {index + 1}"
            group, _, joint = name.rpartition(".")
            group = group or ("left_arm" if piper_x else "arm")
            values = [
                number(vector[index]) if isinstance(vector, list) and len(vector) == width else None
                for vector in vectors
            ]
            if any(value is not None for value in values):
                unit = unit_for({}, schema, group, name, index, "position")
                if not unit and piper_x:
                    unit = unit_for({"author": "rsr_piperx"}, {}, group, joint, index, signal)
                yield {"signal": signal, "group": group, "joint": joint, "unit": unit, "values": values}


class LeRobotDataset:
    def __init__(self, root):
        self.root = root
        info_path = dataset_path(root, "meta/info.json", ".json")
        self.info = object_or_empty(json.loads(info_path.read_text(encoding="utf-8")))
        self.version = self.info.get("codebase_version")
        if self.version != "v3.0":
            raise ValueError(f"需要 LeRobot v3.0，当前版本为 {self.version or '未知'}")
        self.fps = frame_rate(self.info)
        self.features = object_or_empty(self.info.get("features"))
        self.videos = {
            key: object_or_empty(feature.get("info"))
            for key, feature in sorted(self.features.items())
            if object_or_empty(feature).get("dtype") == "video"
        }
        self.signals = {}
        for signal, keys in (
            ("position", ("observation.state",)),
            ("velocity", ("observation.velocity", "observation.joint_velocity")),
            ("command", ("action",)),
        ):
            key = next((key for key in keys if key in self.features), None)
            if key is not None:
                self.signals[key] = signal

    def scan(self):
        columns = [*EPISODE_COLUMNS, *(f"videos/{key}/{field}" for key in self.videos for field in VIDEO_FIELDS)]
        episodes = {}
        for path in sorted(self.root.glob("meta/episodes/chunk-*/file-*.parquet")):
            with open_parquet(dataset_path(self.root, path.relative_to(self.root), ".parquet")) as parquet:
                for row in parquet.read(columns=columns).to_pylist():
                    index = row.get("episode_index")
                    if type(index) is not int or index < 0 or index in episodes:
                        raise ValueError("LeRobot Episode 索引缺失、无效或重复")
                    episodes[index] = row
        for index, row in sorted(episodes.items()):
            length = row.get("length")
            if type(length) is int and length > 0:
                summary = {
                    "status": "ready", "formatVersion": self.version, "fps": self.fps,
                    "frameCount": length, "duration": (length - 1) / self.fps, "episodeVariables": {},
                }
            else:
                summary = {"status": "invalid", "reason": "LeRobot Episode 的帧数缺失或无效"}
            yield EpisodeLocation(f"episode_{index:06d}", f"{self.root}\0{index}", summary,
                                  partial(self.read, row))

    def read_cameras(self, row, frame_count):
        for key, info in self.videos.items():
            prefix = f"videos/{key}"
            start = number(row.get(f"{prefix}/from_timestamp"))
            end = number(row.get(f"{prefix}/to_timestamp"))
            if start is None or end is None or not 0 <= start < end:
                continue
            path = shard_path(self.root, self.info.get("video_path"), row, prefix, ".mp4", video_key=key)
            if path.is_file():
                fps = number(info.get("video.fps"))
                segment = VideoSegment(path, start, end, fps if fps is not None and fps > 0 else self.fps)
                missing = max(0, frame_count - round((end - start) * self.fps))
                yield Camera(key.removeprefix("observation.images."), (), (), missing, segment)

    def read(self, row, summary):
        path = shard_path(self.root, self.info.get("data_path"), row, "data", ".parquet")
        frames = read_frames(path, row["episode_index"], self.signals)
        start, end = row.get("dataset_from_index"), row.get("dataset_to_index")
        if (type(start) is not int or type(end) is not int or start < 0
                or end - start != row["length"] or len(frames) != row["length"]
                or any(frame["index"] != index for index, frame in enumerate(frames, start))):
            raise ValueError("LeRobot 帧记录与 Episode 索引的范围不一致")
        indices = frame_indices([{"idx": frame["frame_index"]} for frame in frames])
        stamps = [number(frame["timestamp"]) for frame in frames]
        if all(stamp is not None for stamp in stamps) and all(a < b for a, b in zip(stamps, stamps[1:])):
            times = tuple(stamp - stamps[0] for stamp in stamps)
            clock = "timestamp"
        else:
            times = tuple((index - indices[0]) / self.fps for index in indices)
            clock = "frame_index / fps"
        series = tuple(read_series(self.features, self.signals, frames, self.info.get("robot_type") == "piper_x"))
        cameras = tuple(self.read_cameras(row, len(frames)))
        tasks = row.get("tasks")
        goal = "\n".join(task for task in tasks if isinstance(task, str) and task) if isinstance(tasks, list) else ""
        return Episode(
            {**summary, "duration": times[-1], "cameraCount": len(cameras)},
            times, indices, series, cameras, {"goal": goal} if goal else {}, clock,
        )


def scan_lerobot(root):
    yield from LeRobotDataset(root).scan()
