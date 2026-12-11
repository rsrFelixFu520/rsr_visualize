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
from uuid import uuid4

from . import __version__
from .catalog import ADAPTERS, read_catalog
from .datasets import MANIFEST_ERRORS, Source
from .statistics import summarize_statistics
from .video import VideoCache, extract_frame


STATIC = Path(__file__).with_name("static")
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/charts.js": ("charts.js", "text/javascript; charset=utf-8"),
    "/statistics.js": ("statistics.js", "text/javascript; charset=utf-8"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
}


PAGE_SIZE = 100
MAX_PAGE_SIZE = 500
CATALOG_CACHE_SIZE = 12
CATALOG_CACHE_ROWS = 250_000
EPISODE_CACHE_SIZE = 16


def paginate(items, page, page_size=PAGE_SIZE):
    total = len(items)
    page = min(max(0, page), max(0, total - 1) // page_size)
    start = page * page_size
    return items[start:start + page_size], {"page": page, "pageSize": page_size, "total": total}


class Catalog:
    def __init__(self, sources, directory=None):
        self.id = uuid4().hex
        self.directory = directory
        self.sources, self.entries = read_catalog(sources)
        self.rows = list(self.entries.values())
        self.source_names = {source["id"]: source["name"] for source in self.sources}
        self.invalid = {}
        self.lock = Lock()

    def summary(self, entry):
        summary = entry.summary
        reason = self.invalid.get(summary["id"])
        return summary if reason is None else {**summary, "status": "invalid", "reason": reason}

    def describe(self):
        with self.lock:
            sources = [{**source} for source in self.sources]
            sources_by_id = {source["id"]: source for source in sources}
            for episode_id in self.invalid:
                sources_by_id[self.entries[episode_id].summary["source"]]["ready"] -= 1
            first = next((entry.summary for entry in self.rows
                          if entry.summary["status"] == "ready" and entry.summary["id"] not in self.invalid),
                         None)
        return {
            "catalog": self.id, "directory": self.directory,
            "sources": sources, "firstReady": first, **self.page(0),
        }

    def page_rows(self, page, page_size, search):
        rows = self.rows
        term = search.strip().casefold()
        if term:
            rows = [entry for entry in rows if term in
                    f"{self.source_names[entry.summary['source']]} {entry.summary['name']}".casefold()]
        return paginate(rows, page, page_size)

    def page(self, page, search="", page_size=PAGE_SIZE):
        rows, bounds = self.page_rows(page, page_size, search)
        return {**bounds, "episodes": [self.summary(entry) for entry in rows]}

    def statistics(self, source, page=None, page_size=PAGE_SIZE, search=""):
        rows = self.rows if page is None else self.page_rows(page, page_size, search)[0]
        with self.lock:
            invalid = self.invalid.copy()
        return summarize_statistics(
            entry.summary for entry in rows if entry.summary["status"] == "ready"
            and (not source or entry.summary["source"] == source) and entry.summary["id"] not in invalid
        )


class Library:
    def __init__(self, sources, cache, format_name="auto"):
        self.sources = sources
        self.format = format_name
        self.videos = VideoCache(cache)
        self.lock = Lock()
        self.scan_lock = Lock()
        self.episode_locks = [Lock() for _ in range(16)]
        self.catalogs = OrderedDict()
        self.cached_rows = 0
        self.details = OrderedDict()
        self.configured_id = None

    def store_catalog(self, catalog):
        with self.lock:
            self.catalogs[catalog.id] = catalog
            self.cached_rows += len(catalog.rows)
            while len(self.catalogs) > CATALOG_CACHE_SIZE or (
                len(self.catalogs) > 1 and self.cached_rows > CATALOG_CACHE_ROWS
            ):
                _, expired = self.catalogs.popitem(last=False)
                self.cached_rows -= len(expired.rows)

    def get_catalog(self, catalog_id):
        with self.lock:
            catalog = self.catalogs.get(catalog_id)
            if catalog is not None:
                self.catalogs.move_to_end(catalog_id)
            return catalog

    def catalog(self, refresh):
        with self.scan_lock:
            catalog = None if refresh else self.get_catalog(self.configured_id)
            if catalog is None:
                catalog = Catalog(self.sources)
                self.store_catalog(catalog)
                self.configured_id = catalog.id
        return catalog.describe()

    def open_directory(self, path):
        source = next((source for source in self.sources if source.path == path), None)
        source = source or Source(path.name or str(path), path, self.format)
        with self.scan_lock:
            catalog = Catalog([source], str(path))
            if not catalog.entries:
                raise ValueError(catalog.sources[0].get("error", "目录没有可识别的 episode"))
            self.store_catalog(catalog)
        return catalog.describe()

    def episode(self, episode_id, catalog_id):
        if catalog_id:
            catalog = self.get_catalog(catalog_id)
        else:
            with self.lock:
                catalog = next((item for item in reversed(self.catalogs.values())
                                if episode_id in item.entries), None)
        entry = catalog.entries.get(episode_id) if catalog is not None else None
        if entry is None:
            return None, None, None
        key = catalog.id, episode_id
        with self.episode_locks[int(episode_id[0], 16)]:
            summary = catalog.summary(entry)
            if summary["status"] != "ready":
                return catalog.id, None, summary
            with self.lock:
                detail = self.details.get(key)
                if detail is not None:
                    self.details.move_to_end(key)
                    return catalog.id, detail, detail.summary
            try:
                detail = entry.read(summary)
            except MANIFEST_ERRORS as error:
                with catalog.lock:
                    catalog.invalid[episode_id] = str(error)
                return catalog.id, None, catalog.summary(entry)
            with self.lock:
                self.details[key] = detail
                if len(self.details) > EPISODE_CACHE_SIZE:
                    self.details.popitem(last=False)
            return catalog.id, detail, detail.summary


def resolve_directory(value, browse=False):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("请输入目录路径")
    path = Path(value.strip()).expanduser().resolve(strict=True)
    if browse and path.is_file():
        path = path.parent
    if not path.is_dir():
        raise ValueError("指定路径不是目录")
    return path


def list_directories(path, page=0, search=""):
    term = search.strip().casefold()
    with os.scandir(path) as entries:
        names = sorted((entry.name for entry in entries if not entry.name.startswith(".")
                        and (not term or term in entry.name.casefold()) and entry.is_dir()), key=str.casefold)
    names, bounds = paginate(names, page)
    return {
        **bounds,
        "path": str(path),
        "parent": str(path.parent) if path.parent != path else None,
        "directories": [{"name": name, "path": str(path / name)} for name in names],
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
            if browse:
                search = payload.get("search", "")
                if not isinstance(search, str):
                    raise ValueError("子目录搜索条件无效")
                result = list_directories(path, int(payload.get("page", 0)), search)
            else:
                result = self.library.open_directory(path)
        except FileNotFoundError:
            self.json_response({"error": "目录不存在，请检查路径"}, HTTPStatus.NOT_FOUND)
        except PermissionError:
            self.json_response({"error": "当前账户无法读取该目录"}, HTTPStatus.FORBIDDEN)
        except (OSError, RuntimeError, TypeError, ValueError, OverflowError) as error:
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
        catalog_route = re.fullmatch(r"/api/catalog/([a-f0-9]{32})/(episodes|statistics)", url.path)
        if catalog_route:
            catalog_id, resource = catalog_route.groups()
            catalog = self.library.get_catalog(catalog_id)
            if catalog is None:
                self.json_response({"error": "目录索引已过期，请刷新数据"}, HTTPStatus.NOT_FOUND)
            elif resource == "episodes" and "ids" in query:
                ids = query["ids"][0].split(",", PAGE_SIZE)
                if len(ids) > PAGE_SIZE:
                    self.json_response({"error": "查询的 Episode 数量过多"}, HTTPStatus.BAD_REQUEST)
                else:
                    self.json_response({"episodes": [catalog.summary(catalog.entries[episode_id])
                                                     for episode_id in ids if episode_id in catalog.entries]})
            else:
                try:
                    page = int(query.get("page", ["0"])[0])
                    page_size = int(query.get("pageSize", [str(PAGE_SIZE)])[0])
                    if not 1 <= page_size <= MAX_PAGE_SIZE:
                        raise ValueError()
                except ValueError:
                    self.json_response({"error": f"页码无效或每页条数不在 1–{MAX_PAGE_SIZE} 范围内"},
                                       HTTPStatus.BAD_REQUEST)
                else:
                    search = query.get("search", [""])[0]
                    if resource == "statistics":
                        source = query.get("source", [""])[0]
                        self.json_response(catalog.statistics(source, page if "page" in query else None,
                                                              page_size, search))
                    else:
                        self.json_response(catalog.page(page, search, page_size))
            return
        match = re.fullmatch(r"/api/episodes/([a-f0-9]{20})(?:/cameras/(\d+)/(frame|video))?", url.path)
        if not match:
            self.json_response({"error": "页面不存在"}, HTTPStatus.NOT_FOUND)
            return
        episode_id, camera_id, operation = match.groups()
        catalog_id, episode, summary = self.library.episode(episode_id, query.get("catalog", [None])[0])
        if episode is None:
            self.json_response({
                "error": summary["reason"] if summary else "Episode 当前不可用，请刷新数据目录",
                "episode": summary,
            }, HTTPStatus.NOT_FOUND)
            return
        if operation is None:
            cameras = []
            for index, camera in enumerate(episode.cameras):
                base = f"/api/episodes/{episode_id}/cameras/{index}"
                cameras.append({
                    "name": camera.name, "frames": camera.frame_count, "missing": camera.missing,
                    "frameUrl": f"{base}/frame?catalog={catalog_id}",
                    "videoUrl": f"{base}/video?catalog={catalog_id}",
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
            if camera.video:
                try:
                    image = extract_frame(camera.video, episode.times[tick])
                except (OSError, RuntimeError) as error:
                    self.log_error("Frame extraction failed for %s: %s", camera.name, error)
                    self.json_response({"error": "视频帧读取失败，请检查 FFmpeg 和相机视频"},
                                       HTTPStatus.SERVICE_UNAVAILABLE)
                    return
                self.bytes_response(image, "image/jpeg", HTTPStatus.OK)
            else:
                image = bisect_right(camera.times, episode.times[tick] + 1e-5) - 1
                self.file_response(camera.images[max(0, image)], "image/jpeg")
        else:
            try:
                video = self.library.videos.get(camera, episode.summary["fps"], episode.summary["duration"])
            except (OSError, RuntimeError) as error:
                self.log_error("Video generation failed for %s: %s", camera.name, error)
                self.json_response({"error": "视频生成失败，请检查 FFmpeg 和相机文件"},
                                   HTTPStatus.SERVICE_UNAVAILABLE)
                return
            self.file_response(video, "video/mp4", allow_range=True)

    def json_response(self, payload, status=HTTPStatus.OK):
        result = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        self.bytes_response(result, "application/json; charset=utf-8", status)

    def bytes_response(self, result, mime, status):
        self.send_response(status)
        self.send_header("Content-Type", mime)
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
    parser.add_argument("--format", choices=("auto", *ADAPTERS), default="auto", help="源数据格式，默认自动识别")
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
