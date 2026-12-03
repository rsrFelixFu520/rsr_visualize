# RSR Visualize

RSR Visualize 是具身仿真采集数据的本地浏览器。当前可读取 `rsr_piperx` 导出的 `custom01`，将多相机回放和逐关节轨迹放在同一页面。勾选多个 episode 后，每个关节的图上都会叠加对应曲线。

## 安装发布版

Linux x86_64 便携包内置 Python 运行时和网页资源。目标机器需要含 `libx264` 的 FFmpeg，以及支持 H.264 的浏览器。Ubuntu 可通过 `sudo apt install ffmpeg` 安装 FFmpeg。采集数据作为独立目录提供。

解压后从完整目录启动。

```bash
tar -xzf rsr-visualize-0.2.1-linux-x86_64.tar.gz
cd rsr-visualize-0.2.1-linux-x86_64
./rsr-visualize
```

打开 [http://127.0.0.1:8765/](http://127.0.0.1:8765/)，点左侧「切换目录」打开采集数据。也可用 `./rsr-visualize --source /path/to/dataset` 指定启动目录。归档内的 `_internal/` 随可执行文件一起使用。

已有 Python 3.10 或更新版本的用户也可以在虚拟环境安装 wheel。该方式同样需要系统的 FFmpeg 和浏览器。Ubuntu 可安装 `python3-venv` 以创建虚拟环境。

```bash
python3 -m venv .venv
.venv/bin/pip install --no-index ./rsr_visualize-0.2.1-py3-none-any.whl
.venv/bin/rsr-visualize
```

## 从源码运行

在项目根目录用 Python 3.10 或更新版本启动，并准备与发布版相同的 FFmpeg 和浏览器环境。

```bash
ffmpeg -hide_banner -encoders | grep libx264
python3 -m rsr_visualize
```

源码工作树旁若有 `rsr_piperx/outputs/batch_grasp_bottle_product_v004/alsp_num200`，启动时会自动加载该批次；该目录缺失时使用旧批次 `rsr_piperx/outputs/batch_grasp_bottle_product/alsp_num10`。也可以从界面选择其他目录。

程序只监听回环地址。远程开发时可以通过 SSH 转发本地端口。端口冲突可用 `--port 8766`，结束终端中的服务可按 `Ctrl+C`。

## 构建发布包

使用启用了 BuildKit 的 Docker，在项目根目录运行。

```bash
docker build --platform linux/amd64 -f scripts/release.Dockerfile \
  --output type=local,dest=dist .
cd dist
sha256sum -c SHA256SUMS
```

`dist/` 会生成 Linux x86_64 便携包、通用 Python wheel 和校验文件。便携包在 Debian 11 构建，面向使用 glibc 的 Linux x86_64 环境，可执行文件与网页资源打包在同一归档。软件版本由 `rsr_visualize/__init__.py` 维护，可用 `rsr-visualize --version` 查询。便携包附有随包运行库的许可证文件。

## 使用

点左侧「切换目录」可浏览运行服务的机器上的文件夹，也可以粘贴目录路径。选好后点「打开目录」，页面会载入新目录的 Episode。再次打开页面时会记住上次成功打开的目录，也可以从「最近打开」选择，或通过「恢复启动目录」返回服务启动时配置的数据源。

1. 打开目录后默认显示第一条可用 Episode。用左侧复选框可叠加任意数量的可用 Episode，曲线以颜色区分。点击图例上的 × 可移除对应曲线。
2. 在「相机回放」右侧的下拉框里切换已勾选的 Episode。点击左侧未勾选的 Episode 名称会替换当前回放的那条，其他已勾选的 Episode 继续参与对比。切换时沿用相同的相对时间，较短的 Episode 显示最后一帧。取消勾选当前回放的 Episode 后，会切到仍勾选的第一条。
3. 首次打开页面默认显示状态位置，以实线绘制。可用「关节轨迹」右侧的复选框显示状态速度（虚线）和指令位置（点线），浏览器会记住选择。位置和速度同时显示时，左轴为位置，右轴为速度。横轴以每条 Episode 的首帧为 0 秒。拖动图中游标可暂停并将相机画面定位到最近的采样时间。暂停时也可以直接移动光标定位。
4. 点击播放，或使用进度条和上一帧、下一帧按钮。页面焦点在控件外时，可以用空格播放或暂停，用左右方向键逐帧。暂停和拖动时显示原始 JPEG。播放使用自动生成的 MP4，如果某路视频无法启动，仍会随回放更新该相机的 JPEG。变速对所有相机同时生效。
5. 批次采集中可以点击「刷新数据」重新扫描。没有发布 `data.json` 的候选样本显示「待发布」，无效清单显示「读取失败」，鼠标悬停可查看原因。

## 加入新的对比数据

同一批次中新发布的 episode 会在「刷新数据」后出现。要比较另一批次或单条数据，启动时为每个目录或文件传入一个 `--source`。显式配置后，来源列表以命令中给出的路径为准；需要同时比较原批次时，也传入原批次路径。

```bash
python3 -m rsr_visualize \
  --source "原批次=../rsr_piperx/outputs/batch_grasp_bottle_product/alsp_num10" \
  --source "新批次=/path/to/new_batch" \
  --source "单条对照=/path/to/episode/data/data.json"
```

左栏按数据源分组。勾选不同组的 episode，即可叠加。系统按臂组、关节名和位置单位匹配曲线，对应的速度单位使用单独的纵轴。位置单位不同的通道分图展示。

数据源可以是包含 episode 子目录的批次根目录、单条 episode 目录、内部的 `data/` 目录，或单个 `data.json`。当前批次采用以下布局。

```text
batch/
└── alsp0003_…/
    └── data/
        ├── data.json
        └── colors/
            ├── head_camera/000000.jpg
            └── left_wrist_camera/000000.jpg
```

目录扫描识别根目录或其直接子目录中的 `data.json` 和 `data/data.json`。相机图片按 JSON 中的相对路径读取，应位于数据清单目录内。应用只读取采集目录。视频代理默认写入 `~/.cache/rsr_visualize/video/`，也可通过 `--cache-dir` 指定。已生成的代理可重用，缓存可以在服务停止后清理。

## custom01 的时间与信号

- `info.fps` 声明采集帧率，`data[].idx` 是严格递增的非负整数。`info.states` 和 `info.actions` 中的关节 `keys` 决定各向量分量的名字。
- 每个 episode 优先用机械臂状态的时间戳建立相对时间轴，状态时间戳不可用时以 `idx / info.fps` 从首行对齐。相机时间戳使用同一原点，未提供时沿用该行时间。MP4 按标称帧率生成，缺帧时沿用上一张可用图像，片头缺帧时使用首张可用图像。
- 状态位置和速度分别读取 `states.<arm>.qpos` 和 `qvel`。指令位置读取 `actions.<arm>.qpos`，按采集帧展示当时保留的目标值，用阶梯线连接。重复的控制指令时间戳允许出现在多个采集帧上。
- 当前 PiPER X 样本的六轴位置使用 rad，速度使用 rad/s，夹爪位置使用归一化开度。该生产端的夹爪速度为零占位。其他数据按 `units`（与 `keys` 同序的列表或按关节名索引的字典）显示声明的单位。信号缺失显示为断点。
- 叠加以 episode 起点对齐。不同长度的曲线按自己的最后采样时刻结束。

## 扩展格式

`rsr_visualize/datasets.py` 内的 `ADAPTERS` 注册格式。接入新格式时实现数据源发现与 episode 读取，输出统一的时间轴、关节信号、相机和任务信息。当前命令行可通过 `--format custom01` 显式选择适配器，唯一内置格式为 `custom01`。相机适配目前使用 JPEG 帧，后续支持原生视频文件时可扩展播放路由。

交互参考 LeRobot Dataset Visualizer 的 episode 列表、多相机回放与状态轨迹并排浏览。[LeRobot 数据工具文档](https://huggingface.co/docs/lerobot/en/using_dataset_tools)
