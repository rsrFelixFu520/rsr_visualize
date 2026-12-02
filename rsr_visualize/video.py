"""Build browser-playable proxies from the original camera frames."""

from bisect import bisect_right
from hashlib import sha256
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile
from threading import Lock


def ffmpeg_environment():
    if not sys.platform.startswith("linux") or not getattr(sys, "frozen", False):
        return None
    environment = os.environ.copy()
    original_library_path = environment.pop("LD_LIBRARY_PATH_ORIG", None)
    if original_library_path is None:
        environment.pop("LD_LIBRARY_PATH", None)
    else:
        environment["LD_LIBRARY_PATH"] = original_library_path
    return environment


class VideoCache:
    def __init__(self, directory):
        self.directory = directory
        self.locks = [Lock() for _ in range(16)]

    def get(self, camera, fps, end_time):
        signature = sha256(f"h264-v1:{fps}:{end_time}".encode())
        for time, image in zip(camera.times, camera.images):
            stat = image.stat()
            signature.update(f"\0{time}:{image}\0{stat.st_mtime_ns}:{stat.st_size}".encode())
        key = signature.hexdigest()
        output = self.directory / f"{key}.mp4"
        with self.locks[int(key[0], 16)]:
            if not output.is_file():
                self.encode(camera, fps, end_time, output)
        return output

    def encode(self, camera, fps, end_time, output):
        self.directory.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=self.directory, suffix=".mp4", delete=False) as temp:
            temporary = Path(temp.name)
        command = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
            "-threads", "1", "-f", "image2pipe", "-framerate", str(fps), "-c:v", "mjpeg", "-i", "pipe:0",
            "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264",
            "-threads", "2", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", str(temporary),
        ]
        try:
            with NamedTemporaryFile() as log:
                with subprocess.Popen(command, stdin=subprocess.PIPE, stderr=log,
                                      env=ffmpeg_environment()) as encoder:
                    try:
                        last = math.ceil(end_time * fps - 1e-4)
                        for tick in range(last + 1):
                            position = bisect_right(camera.times, tick / fps + 1e-5) - 1
                            with camera.images[max(0, position)].open("rb") as image:
                                shutil.copyfileobj(image, encoder.stdin)
                        encoder.stdin.close()
                    except BrokenPipeError:
                        pass
                    except Exception:
                        encoder.kill()
                        raise
                    result = encoder.wait()
                    if result or not temporary.stat().st_size:
                        log.seek(0)
                        raise RuntimeError(log.read().decode(errors="replace").strip() or "FFmpeg 编码失败")
            os.replace(temporary, output)
        finally:
            temporary.unlink(missing_ok=True)
