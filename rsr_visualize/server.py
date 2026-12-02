"""Serve the local dataset browser, directory picker, and episode API."""

import argparse
from bisect import bisect_right
from collections import OrderedDict
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import sys
from threading import Lock
from urllib.parse import parse_qs, urlsplit

from . import __version__
from .datasets import ADAPTERS, Source, read_catalog
from .video import VideoCache


STATIC = Path(__file__).with_name("static")
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/charts.js": ("charts.js", "text/javascript; charset=utf-8"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
}


class Library:
    def __init__(self, sources, cache, format_name="custom01"):
        self.sources = sources
        self.format = format_name
        self.videos = VideoCache(cache)
        self.lock = Lock()
        self.configured = {source: read_catalog([source]) for source in sources}
        self.opened = OrderedDict()

    @staticmethod
    def summarize(snapshots):
        return {
            "sources": [source for sources, _ in snapshots for source in sources],
            "episodes": [episode.summary for _, episodes in snapshots for episode in episodes.values()],
        }

    def catalog(self, refresh):
        with self.lock:
            if refresh:
                self.configured = {source: read_catalog([source]) for source in self.sources}
            return self.summarize(self.configured.values())

    def open_directory(self, path):
        source = next((source for source in self.sources if source.path == path), None)
        source = source or Source(path.name or str(path), path, self.format)
        snapshot = read_catalog([source])
        if not snapshot[1]:
            raise ValueError(snapshot[0][0].get("error", "目录没有可识别的 episode"))
        with self.lock:
            if source in self.configured:
                self.configured[source] = snapshot
            else:
                self.opened[source] = snapshot
                self.opened.move_to_end(source)
                if len(self.opened) > 12:
                    self.opened.popitem(last=False)
        return {**self.summarize([snapshot]), "directory": str(path)}

    def episode(self, episode_id):
        with self.lock:
            for _, episodes in self.configured.values():
                if episode_id in episodes:
                    return episodes[episode_id]
            for source in reversed(self.opened):
                episodes = self.opened[source][1]
                if episode_id in episodes:
                    self.opened.move_to_end(source)
                    return episodes[episode_id]
        return None


def resolve_directory(value, browse=False):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("请输入目录路径")
    path = Path(value.strip()).expanduser().resolve(strict=True)
    if browse and path.is_file():
        path = path.parent
    if not path.is_dir():
        raise ValueError("指定路径不是目录")
    return path


def list_directories(path):
    return {
        "path": str(path),
        "parent": str(path.parent) if path.parent != path else None,
        "directories": [
            {"name": entry.name, "path": str(entry)}
            for entry in sorted(path.iterdir(), key=lambda entry: entry.name.casefold())
            if not entry.name.startswith(".") and entry.is_dir()
        ],
    }


class Handler(BaseHTTPRequestHandler):
    def __init__(self, *args, library, **kwargs):
        self.library = library
        super().__init__(*args, **kwargs)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.route()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        try:
            self.directory_request()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def directory_request(self):
        route = urlsplit(self.path).path
        if route not in {"/api/directories/list", "/api/directories/open"}:
            self.json_response({"error": "页面不存在"}, HTTPStatus.NOT_FOUND)
            return
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if (not re.fullmatch(r"(?:127\.0\.0\.1|localhost)(?::\d+)?", host, re.IGNORECASE)
                or (origin and origin != f"http://{host}")):
            self.json_response({"error": "目录选择仅可从本机页面使用"}, HTTPStatus.FORBIDDEN)
            return
        if self.headers.get_content_type() != "application/json":
            self.json_response({"error": "需要 JSON 请求"}, HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 65536:
                raise ValueError("目录请求大小无效")
            payload = json.loads(self.rfile.read(size))
            value = payload.get("path") if isinstance(payload, dict) else None
            browse = route.endswith("/list")
            path = resolve_directory(value, browse)
            result = list_directories(path) if browse else self.library.open_directory(path)
        except FileNotFoundError:
            self.json_response({"error": "目录不存在，请检查路径"}, HTTPStatus.NOT_FOUND)
        except PermissionError:
            self.json_response({"error": "当前账户无法读取该目录"}, HTTPStatus.FORBIDDEN)
        except (OSError, RuntimeError, ValueError) as error:
            self.json_response({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        else:
            self.json_response(result)

    def route(self):
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        if url.path in ASSETS:
            name, mime = ASSETS[url.path]
            self.file_response(STATIC / name, mime)
            return
        if url.path == "/api/catalog":
            self.json_response(self.library.catalog(query.get("refresh") == ["1"]))
            return
        match = re.fullmatch(r"/api/episodes/([a-f0-9]{20})(?:/cameras/(\d+)/(frame|video))?", url.path)
        if not match:
            self.json_response({"error": "页面不存在"}, HTTPStatus.NOT_FOUND)
            return
        episode_id, camera_id, operation = match.groups()
        episode = self.library.episode(episode_id)
        if episode is None or episode.summary["status"] != "ready":
            self.json_response({"error": "Episode 当前不可用，请刷新数据目录"}, HTTPStatus.NOT_FOUND)
            return
        if operation is None:
            cameras = []
            for index, camera in enumerate(episode.cameras):
                base = f"/api/episodes/{episode_id}/cameras/{index}"
                cameras.append({
                    "name": camera.name, "frames": len(camera.images), "missing": camera.missing,
                    "frameUrl": f"{base}/frame", "videoUrl": f"{base}/video",
                })
            self.json_response({
                **episode.summary, "times": episode.times, "indices": episode.indices,
                "series": episode.series, "cameras": cameras, "task": episode.task, "clock": episode.clock,
            })
            return
        index = int(camera_id)
        if index >= len(episode.cameras):
            self.json_response({"error": "相机不存在"}, HTTPStatus.NOT_FOUND)
            return
        camera = episode.cameras[index]
        if operation == "frame":
            try:
                tick = int(query.get("index", ["0"])[0])
                if not 0 <= tick < len(episode.times):
                    raise ValueError()
            except ValueError:
                self.json_response({"error": "无效帧索引"}, HTTPStatus.BAD_REQUEST)
                return
            image = bisect_right(camera.times, episode.times[tick] + 1e-5) - 1
            self.file_response(camera.images[max(0, image)], "image/jpeg")
        else:
            try:
                video = self.library.videos.get(camera, episode.summary["fps"], episode.summary["duration"])
            except (OSError, RuntimeError) as error:
                self.log_error("Video generation failed for %s: %s", camera.name, error)
                self.json_response({"error": "视频生成失败，请检查 FFmpeg 和 JPEG 文件"},
                                   HTTPStatus.SERVICE_UNAVAILABLE)
                return
            self.file_response(video, "video/mp4", allow_range=True)

    def json_response(self, payload, status=HTTPStatus.OK):
        result = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(result)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(result)

    def file_response(self, path, mime, allow_range=False):
        try:
            stream = path.open("rb")
        except OSError:
            self.json_response({"error": "文件不存在"}, HTTPStatus.NOT_FOUND)
            return
        with stream:
            size = os.fstat(stream.fileno()).st_size
            start, end = 0, size - 1
            status = HTTPStatus.OK
            byte_range = self.headers.get("Range") if allow_range else None
            if byte_range:
                match = re.fullmatch(r"bytes=(\d{0,20})-(\d{0,20})", byte_range)
                if match and any(match.groups()):
                    lower, upper = match.groups()
                    if lower:
                        start = int(lower)
                        end = min(end, int(upper)) if upper else end
                    else:
                        start = max(0, size - int(upper))
                if not match or not any(match.groups()) or not 0 <= start <= end:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = HTTPStatus.PARTIAL_CONTENT
            length = end - start + 1
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-cache")
            if allow_range:
                self.send_header("Accept-Ranges", "bytes")
            if status == HTTPStatus.PARTIAL_CONTENT:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            if self.command == "HEAD":
                return
            stream.seek(start)
            remaining = length
            while remaining:
                chunk = stream.read(min(remaining, 128 * 1024))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def log_request(self, code="-", size="-"):
        if isinstance(code, int) and code >= 400:
            super().log_request(code, size)


def parse_source(value, format_name):
    name, separator, raw_path = value.partition("=")
    if not separator or Path(value).expanduser().exists():
        name, raw_path = "", value
    path = Path(raw_path).expanduser().resolve()
    return Source(name.strip() or path.name or str(path), path, format_name)


def checkout_source():
    project = Path(__file__).resolve().parents[1]
    if getattr(sys, "frozen", False) or not (project / "pyproject.toml").is_file():
        return []
    outputs = project.parent / "rsr_piperx/outputs"
    for relative in ("batch_grasp_bottle_product_v004/alsp_num200", "batch_grasp_bottle_product/alsp_num10"):
        path = outputs / relative
        if path.is_dir():
            return [str(path)]
    return []


def main():
    parser = argparse.ArgumentParser(prog="rsr-visualize", description="RSR 本地具身数据可视化")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    parser.add_argument("--source", action="append", metavar="[NAME=]PATH",
                        help="数据文件或目录，可重复指定。也可启动后在页面中打开目录")
    parser.add_argument("--format", choices=ADAPTERS, default="custom01", help="源数据格式")
    parser.add_argument("--port", type=int, default=8765, help="HTTP 端口，默认 8765")
    cache_root = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    parser.add_argument("--cache-dir", type=Path, default=cache_root / "rsr_visualize/video",
                        help="浏览器播放代理缓存目录")
    options = parser.parse_args()
    if not shutil.which("ffmpeg"):
        parser.exit(2, "缺少 FFmpeg，请按 README 安装包含 libx264 的 FFmpeg。\n")
    sources = list(dict.fromkeys(
        parse_source(value, options.format) for value in options.source or checkout_source()
    ))
    library = Library(sources, options.cache_dir.expanduser().resolve(), options.format)
    handler = partial(Handler, library=library)
    try:
        server = ThreadingHTTPServer(("127.0.0.1", options.port), handler)
    except (OSError, OverflowError) as error:
        parser.exit(2, f"无法监听端口 {options.port}：{error}\n")
    with server:
        print(f"RSR Visualize  http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
