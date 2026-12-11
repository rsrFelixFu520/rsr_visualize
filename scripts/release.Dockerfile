FROM python:3.11-slim-bullseye@sha256:9e25f400253a5fa3191813d6a67eb801ca1e6f012b3bd2588fa6920b59e3eba6 AS build

RUN apt-get update \
    && apt-get install -y --no-install-recommends binutils \
    && rm -rf /var/lib/apt/lists/*

RUN python -m pip install --no-cache-dir \
    build==1.3.0 setuptools==80.9.0 wheel==0.45.1 pyinstaller==6.16.0 pyarrow==26.0.1

WORKDIR /build
COPY pyproject.toml README.md ./
COPY rsr_visualize/ rsr_visualize/
COPY scripts/release_entry.py ./

RUN test "$(uname -m)" = x86_64 \
    && python -m build --wheel --no-isolation --outdir /artifacts \
    && python -m PyInstaller --noconfirm --onedir --name rsr-visualize \
        --add-data 'rsr_visualize/static:rsr_visualize/static' \
        --distpath /bundle release_entry.py

RUN set -eu; \
    version=$(python -c 'from rsr_visualize import __version__; print(__version__)'); \
    release="rsr-visualize-$version-linux-x86_64"; \
    mv /bundle/rsr-visualize "/bundle/$release"; \
    notices="/bundle/$release/third-party-licenses"; \
    mkdir "$notices"; \
    cp README.md "/bundle/$release/"; \
    cp /usr/local/lib/python3.11/LICENSE.txt "$notices/CPython.txt"; \
    pyinstaller_license=$(find /usr/local/lib -ipath '*/pyinstaller-*.dist-info/licenses/copying.txt' -print -quit); \
    cp "$pyinstaller_license" "$notices/PyInstaller.txt"; \
    cp /usr/local/lib/python3.11/site-packages/pyarrow-*.dist-info/licenses/LICENSE.txt "$notices/PyArrow.txt"; \
    cp /usr/local/lib/python3.11/site-packages/pyarrow-*.dist-info/licenses/NOTICE.txt "$notices/PyArrow-NOTICE.txt"; \
    for library in /bundle/"$release"/_internal/lib*.so*; do \
        owners=$(dpkg-query -S "*/$(basename "$library")" 2>/dev/null || true); \
        for package in $(printf '%s\n' "$owners" | cut -d: -f1 | sort -u); do \
            copyright="/usr/share/doc/$package/copyright"; \
            if [ -f "$copyright" ]; then cp "$copyright" "$notices/$package.txt"; fi; \
        done; \
    done; \
    tar -C /bundle -czf "/artifacts/$release.tar.gz" "$release"; \
    cd /artifacts; \
    sha256sum ./*.tar.gz ./*.whl > SHA256SUMS

FROM scratch AS release
COPY --from=build /artifacts/ /
