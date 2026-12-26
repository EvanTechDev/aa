# 播放器

一个面向校园/社区广播站的本地音乐自动播放器。使用 **Bun + React + Vite + shadcn/ui**，目标播放设备为 Windows 10/11。

## 已实现

- 顺序、列表循环、随机播放与自动下一首。
- 自动分析开头静音、前奏和首个明显重拍：跳过无意义空白，直接进鼓或人声时短淡入，缓慢前奏使用较长平滑淡入；仍可设置单曲淡入覆盖。
- 自动测量综合响度、响度范围和 4 倍采样峰值，默认参考 -16 LUFS。安静歌曲最多提升 4 dB，响歌最多削减 18 dB，并受 -1 dBTP 峰值余量约束；使用整曲增益保留动态，不做常驻重压缩。整曲综合响度一致不代表每个短时段同样响，歌曲原有的强弱变化会保留；峰值特别高的文件会优先满足峰值上限，因此综合响度可能低于 -16 LUFS。
- 输出端使用接近 -1 dB 的限幅保护，平时不影响音乐，只在峰值接近上限时介入。
- 分析歌曲最后 30 秒及全曲参考能量，结合结尾 RMS、能量趋势和尾部静音定位有效结束点，动态决定淡出类型与长度。
- 曲线在分贝域使用单调三次插值，控制点两侧斜率连续、不过冲、不反弹；同类歌曲还会根据结尾能量趋势调整衰减压力。
- 有力结尾使用较长淡出并轻微收束高频；平稳结尾平滑过渡；自然渐弱尊重原曲趋势；尾部静音采用提前短淡出。
- 70～170 BPM 节拍与相位分析会在低能量窗口附近选择拍点或四拍边界，置信度不足时不强行对齐。短歌曲自动压缩包络，旧版分析会自动升级为 `adaptive-v5`。
- 对文件尾部“静音间隔＋短独立单声道音效”的平台水印结构做保守检测；命中后在水印前结束，并重新计算有效结尾、淡出和响度，水印不参与播放或响度测量。连续音乐、宽立体声尾音和较长结尾音符不会因该规则被裁剪。
- 根据前后歌曲的开头、结尾和 BPM 接近程度，把默认约 3 秒的间隔在 2～4 秒内小幅调整。
- 使用 Web Audio 提前排程音量曲线与滤波器；暂停、恢复、拖动进度或修改音量会重新计算。结尾淡出阶段增加很轻的回声（260ms、16% 湿声、18% 反馈），主轨结束后保留约 1.1 秒余韵；不包含随机噪声或卷积混响。
- 暂停/恢复按钮统一使用0.35秒控制过渡，快速连续点击会取消旧过渡。
- 本地文件夹递归扫描、网页批量导入、Windows 桌面原生文件拖放；全部歌曲可拖拽或使用上下按钮排序，并自动估算含间隔与结尾余韵的整轮播放时长和预计完成时刻。
- 浏览器开发版在本机保存播放列表与设置；桌面版仅保留设置，歌曲只存在于本次运行。
- 可安装开源 KGM 解码组件，导入时生成标准音频并保留原文件。
- Windows 安装包可关联 MP3、WAV、OGG、FLAC、M4A、AAC、OPUS、MP4；从系统直接打开的文件只进入临时播放器，不加入播放列表。临时播放使用原生 HTMLAudio 直通，默认播放一遍，可切换单曲循环，不做响度、水印、自动结尾、回声或开头跳过处理；仅暂停/恢复控制带 0.35 秒原生音量过渡。
- 重复检测仅比较文件名与内容哈希，白名单路径跳过提醒；日志保存成功不弹提示，保存失败才显示错误。
- “日志”页在网页和桌面版均可使用，按周一开始的周、日期和时间轴倒序展示，最新记录在顶部。服务端自动为本周相似文件快照 `duplicateOf`；导入整批文件或临时打开前也会预检真实候选文件名，命中后必须确认，取消则不导入、不播放，导入确认后也不会自动播放。

## Windows 快速开始

安装 [Bun](https://bun.sh/) 后，在项目目录打开终端：

```bash
bun install
bun run dev
```

打开 **http://127.0.0.1:5173**，进入“播放列表”导入音乐，再回到“直播台”点击一次“启用自动播放”。之后自动切歌和自适应淡入淡出无需再次点击。

### 正式运行

```bash
bun run build
bun start
```

打开 **http://127.0.0.1:3000**。生产模式由 Bun 同时提供控制台、API 和音频文件。

> 浏览器必须保持打开才能出声。建议使用 Chrome 或 Edge，将 Windows 声音输出设为广播设备，并关闭电脑自动休眠。不要把播放控制窗口最小化到完全关闭。

## 运行日志与音频诊断

`bun start` 默认使用 `info` 级别，每条日志为一行：`[ISO时间][级别][事件] 字段=值`。文件名默认只显示 basename，启动配置中的 `dataDir` 例外；不会打印请求头、token、请求 body、PCM 或长增益数组。

```text
[2026-12-26T04:00:00.000Z][WARN][decoder.status] available=false platform="win32" reason="not found; run 'bun run setup:kgm' or set KGM_DECODER_PATH"
[2026-12-26T04:00:00.010Z][INFO][history.loaded] entries=12 whitelistFolders=1
[2026-12-26T04:00:00.020Z][INFO][server.started] url="http://127.0.0.1:3000/" dataDir="D:\\Radio\\data" sessionLibrary=false directFileAccess=false
```

默认可看到以下真实事件：

- `import.started/finished` 与 `kgm.decodeStarted/decodeFinished/decodeFailed`：上传、路径导入、目录扫描及 KGM 解码的结果数量或失败原因。
- `analysis.saved`：分析通过实际曲目 PATCH 成功持久化后出现，含算法、有效结束点、响度/增益/真峰值、短期增益点数，以及存在时的水印和高通建议；不是逐帧分析日志。
- `history.duplicate`、`history.playStarted`：分别对应重复预检命中和 `POST /api/history` 成功写入。后者只表示浏览器报告“播放已开始”，不表示播放完成。
- `temporary.open`：临时媒体注册成功，不代表已经播放；`settings.updated`、`track.reordered`、`track.deleted` 表示对应服务端修改已成功。
- `audio.graph`、`audio.worklet`、`audio.fallback`：浏览器 AudioContext 已建立、Worklet 已加载并连接，或回退到原生 compressor 及原因。Bun 不直接访问 Web Audio，这些事件来自浏览器的受限诊断上报。
- `audio.config`：Worklet 确认实际应用后的配置（重复配置会去重），含启用项、`truePeakCeilingDbtp`、`highPassHz`、`widthGainDb`、采样率及 limiter 延迟。`audio.shortTermGain` 在非中性排程时显示实际点数、dB 范围和曲目时间范围。
- `dsp.metrics`：Worklet 每约 3 秒生成小摘要，主线程对周期摘要至少间隔 2.5 秒上报。current 衰减大于 0.01dB 的 interval 以 `info` 显示，静止 interval 属于 `debug`；切歌/seek 等 reset 前摘要始终以 `info` 显示。`audio.seek`、白名单跳过及成功的 `http.request` 也属于 `debug`。默认不打印媒体 Range、状态轮询等成功请求；4xx/5xx 仍以 `warn`/`error` 显示。

DSP 摘要字段均不改变处理算法：`frames` 是 reset 以来 Worklet 处理的帧数（包含静音和 lookahead，不代表已听完一首）。`limiter/bus/multiband/deEsserGainReductionDb` 是当前衰减；各模块另有 `maxGainReductionDb` 和 `activeFrames`，分别记录 reset 以来最大衰减及衰减大于 0.01dB 的帧数，多频段按每帧最强频段统计，不累加三个频段。日志用 `actions="bus max 1.2dB/2.3s"` 显示曾发生的处理，用 `idle="bus 未达到阈值"` 显示未触发；current 已为 0 不会清除 max/active。`outputPeakDbfs` 是处理后样本峰值（静音记为 -120，不是另一次独立 4x 真峰值测量），`outputOverFullScaleFrames` 是样本绝对值大于 1 的帧数。

需要查看请求耗时、周期 DSP 指标和 seek 等细节时：

```bash
RADIO_LOG_LEVEL=debug bun start
# 完全关闭日志
RADIO_LOG_LEVEL=silent bun start
```

Windows PowerShell 可先执行 `$env:RADIO_LOG_LEVEL="debug"`，再执行 `bun start`。可选级别为 `debug/info/warn/error/silent`，非法值安全回退到 `info`。

浏览器只向 `POST /api/diagnostics` 发送白名单事件；接口限制 4 KiB、严格检查字段/枚举/有限数值和短字符串，不保存诊断 payload。上报失败会被浏览器吞掉，不影响播放。临时直通播放器不接增强，也不发送这些音频诊断。真实 Chrome/Edge 的 AudioWorklet 调度、原生回退和声卡输出仍需在广播电脑上验收，单元测试不代表已经实际听音或测量声卡输出。

## Windows 桌面版（Tauri 2）

桌面版使用 **Tauri 原生窗口＋内置 Bun Sidecar**，保留自动播放、自动过渡和 KGM 功能。安装后不需要另装 Bun，也不需要打开浏览器；关闭主窗口会一并结束本地服务。通过系统文件选择器添加文件或文件夹，普通音频直接从原路径读取，不复制到应用目录。原生选择器权限仅授予本机回环地址页面，不新增任意文件系统读写权限。

安装后可从 Windows“打开方式”选择本应用播放关联的音频或 MP4。冷启动通过 `take_pending_files` 取出文件，已运行实例通过 `open-files` 接收再次打开的文件。直接打开与“导入音乐”是两条独立路径：前者只临时播放且永不写入曲库，后者只加入播放列表且不会自动播放。

### 用 GitHub Actions 构建 `.exe`

1. 把整个项目推送到 GitHub。
2. 打开仓库的 **Actions → Windows desktop → Run workflow**。
3. 等待构建完成，下载 `player-windows-x64` 构建产物。
4. 解压后运行其中的 NSIS `.exe` 安装包。安装使用当前用户模式，不要求管理员权限。

工作流使用 `windows-latest`、Bun 1.4.5 和稳定版 Rust，先运行测试与类型检查，再下载并校验 KGM 解码器、交叉编译 Sidecar、构建前端和 Tauri 安装包。推送 `v*` 标签也会触发同一工作流。构建产物保留 14 天。

也可以在 Windows 本机安装 Bun 和 Rust 后运行：

```bash
bun install
bun run desktop:build
```

安装包位于 `src-tauri/target/release/bundle/nsis/`。`bun run desktop:build` 会自动构建前端、安装经过 SHA-256 校验的 KGM 解码器，并生成 Windows x64 Sidecar。

### 桌面数据与运行要求

- 播放列表仅本次运行有效，退出后不会恢复；音量等设置和永久播放日志继续保存。
- 普通音频直接引用所选源路径，移除歌曲不会删除源文件。KGM 只生成本次会话的解码缓存，原始 KGM 不修改。
- 设置、会话缓存与 `history.json` 播放日志位于 `%LOCALAPPDATA%\com.shenglang.radio\library`，与浏览器开发版的 `data` 目录相互独立；会话缓存会在下次启动时清理，播放日志不会随会话清理。
- 每次启动使用随机本地端口，不会占用浏览器版的 3000 端口。
- Windows 10/11 需要 WebView2。安装包内嵌微软 WebView2 离线安装器，目标电脑缺少运行库时无需联网即可安装；因此安装包体积约增加 127 MB。也可以从 [微软 WebView2 官方页面](https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/) 单独下载“常青独立安装程序”的 x64 版本。
- 应用内首次启用声音仍需点击一次，这是 WebView 的自动播放限制。
- 当前 Android 环境已验证 Windows Sidecar 可交叉编译，但最终 Tauri/Rust/NSIS 构建与安装必须在 GitHub Actions 或 Windows 上验收。真实 Windows GUI 的文件关联、单实例二次打开、系统拖放和实际声卡播放无法在本机验证。

## KGM 支持

KGM 是加密封装，不由浏览器直接播放。本项目通过 [`ghtz08/kugou-kgm-decoder`](https://github.com/ghtz08/kugou-kgm-decoder) 的本地命令行程序，在导入时转换成标准音频。

Windows x64 安装：

```bash
bun run setup:kgm
bun run dev
```

安装脚本固定使用 `v0.1.2`，验证发布文件的 SHA-256，并将程序放在项目的 `tools` 目录。也可以通过 `KGM_DECODER_PATH` 环境变量指定已有解码器。第三方许可证位于 `third_party`。

只导入你有权使用、转换和广播的文件。开源解码器不保证兼容未来所有 KGM 变体；导入失败会明确报错而不会伪造成功。`samples/test-sample.kgm` 已收录上游官方微型测试样本，适合验证解码链路，但仍需在 Windows 上运行解码器做最终验收；完整歌曲请使用你获授权的 KGM 文件。

## 常用操作

- **播放列表 → 导入音乐**：桌面版用系统选择器直接读取文件或文件夹，也可直接拖入文件；浏览器版上传文件，或扫描例如 `D:\广播站\音乐` 的本地目录。均不修改源文件。
- **播放列表排序**：拖拽手柄或使用上下按钮调整歌曲顺序；预计行会显示整轮总时长和完成时刻。
- **歌曲设置**：需要时覆盖单曲音量和淡入；留空淡入会自动匹配歌曲开头。
- **1 秒淡出停止**：紧急停止且不会自动播放下一首。
- **临时播放**：通过系统直接打开文件，确认本周重复提示后播放；可暂停、停止、拖动进度或开启单曲循环。停止不会删除已产生的日志。
- **日志**：在“播放列表”右侧进入，可刷新并查看永久日志、来源、播放时路径及本周重复关系。

支持导入 MP3、WAV、OGG、FLAC、M4A、AAC、OPUS、KGM、MP4。MP4 只播放音频轨，不显示视频；标准格式的实际播放和解码能力取决于所用浏览器，推荐 Chrome/Edge。

## 数据与目录

```text
server/             Bun API、持久化、音频服务、KGM 接入
src/
  components/       直播台、播放列表、日志、重复确认和 shadcn/ui 组件
  hooks/            广播播放器、原生临时播放器、智能分析、本地状态
  lib/              响度、开头与节拍、音量曲线、播放日志及测试
shared/             前后端共享 TypeScript 类型
scripts/            KGM 安装、桌面 Sidecar 与图标生成脚本
src-tauri/          Tauri 2 原生窗口、Sidecar 生命周期和安装包配置
.github/workflows/  Windows x64 自动构建与产物上传
samples/            上游 KGM 微型测试样本与来源说明
third_party/        第三方来源与许可证
data/               运行后生成：音频、原始 KGM、state.json、history.json
dist/               前端生产构建
```

浏览器开发版的 `data/state.json` 保存播放列表元数据和设置，删除歌曲会删除项目内对应音频。桌面版只在设置文件中持久化设置，不恢复上次播放列表；直接引用的本地歌曲在移除时不会删除源文件。两种模式的 `history.json` 都永久保存播放日志，删除歌曲、停止播放或重启会话均不会清空它。

重复预检使用 `POST /api/import/preview`（单路径 `{ path, directory? }`，原生批量也兼容 `{ paths }`）只读获取真实候选文件名，不导入、不复制、不修改源文件；随后用 `POST /api/history/check` 检查本周记录。预览与临时打开均不支持 KGM，KGM 仍只能通过曲库导入流程解码。临时媒体通过 `POST /api/temporary/open` 注册随机内存 ID，再由 `/api/temporary-media/:id` 提供 Range 读取，服务端不开放任意路径 GET。

## 验证

```bash
bun test
bun run typecheck
bun run build
```

测试覆盖响度与峰值、开头与节拍、智能结尾与水印、音量曲线、自动间隔、播放列表排序与时长、永久日志及周时间轴、批量候选文件名预检、临时媒体 Range API 和桌面配置。真实 Windows GUI、声卡输出、浏览器自动播放策略、MP4 音频兼容性和 KGM 样本仍应在实际广播电脑上验收。

### 白名单文件夹

`history.json` 顶层包含默认空数组 `whitelist`。可把它设置为绝对文件夹路径数组，例如 `C:\Music\Approved`、`D:/Broadcast/Public`、`\\server\share\Music` 或 `\\?\C:\LongPath\Music`。支持盘符、混合斜杠、UNC、扩展路径及 POSIX 路径，并按路径边界匹配，避免把相似前缀的文件夹误纳入。

白名单内的文件在直接打开和加入播放列表时都跳过文件名及哈希重复提醒；实际播放仍会写入日志，且 `duplicateOf` 为 `null`。手动修改 JSON 后需要重启播放器或服务。
