# 响度与真峰值测量校准

日期：2026-12-26。范围仅包括离线测量，不包含播放器、限幅器或最终输出链路改造。

## 实现与兼容性

- `measureLoudness(channels, sampleRate)` 的返回字段和 `calculateLoudnessGain(...)` 的签名保持不变；整曲目标仍为 `-16 LUFS`，最大提升仍为 `+4 dB`，并继续用 `-1 dBTP` 峰值余量优先限制增益。已有 `MAX_LOUDNESS_BOOST_GAIN` 导出也保留。
- 新增 `measureTruePeak(channels)`：用 4x 零插值后低通的等价多相计算测量样本间峰。每个输出相位有 32 个输入采样率 FIR taps，即 4x 采样率下共 128 taps；窗函数为 Kaiser（β=8.6）。在 48 kHz 输入时，对应概念上的 192 kHz 采样网格，不是原 Catmull-Rom 的改名。
- 返回 `samplePeak`、`truePeak`（均为线性绝对峰值）以及 `samplePeakDbfs`、`truePeakDbtp`。静音的线性峰值为有限的 `0`，dB 字段为 `null`；非静音 dB 值为有限数。各声道独立取最大，不做立体声下混。
- LRA 仍使用 3 秒短期窗、`-70 LUFS` 绝对门、相对 `-20 LU` 门和第 10/95 百分位差；采样步长由 1 秒改为 **100 ms**。Integrated 的 400 ms/100 ms 块与原有门控未改。
- 另导出纯函数 `measureMomentaryLoudness`（400 ms 窗）和 `measureShortTermLoudness`（3 秒窗），两者均以 100 ms 步进返回未门控的 `{ startSeconds, endSeconds, loudnessLufs }` 序列，数字静音的 `loudnessLufs` 为 `null`。调用方无需因此立即修改。

## 回归测试与旧实现缺陷

先在旧实现上加入相位正弦回归测试，再替换算法。测试信号为 `fs/4` 正弦（44.1 kHz 时 11.025 kHz，48 kHz 时 12 kHz）、相位 `π/4`、稳态振幅 `1.01`，两端淡变以避免把有限序列边界振铃混入稳态精度断言：

- 样本峰约为 `-2.93 dBFS`，小于 0 dB；理想连续波形峰为 `+0.086 dBTP`，大于 0 dB。
- 旧 Catmull-Rom 在 44.1/48 kHz 两项测试中均只报 **-0.9857 dBTP**，两项测试均失败。
- 新 4x FIR 实现报告约 **+0.0881 dBTP**；单元测试对稳态理论值使用 **±0.05 dB** 的工程断言。这个范围只适用于该项目合成测试，不是 EBU 官方容差或全频段精度承诺。
- LRA 测试固定 6 秒输入有 31 个完整 3 秒窗，起点为 0、0.1、…、3.0 秒，逐对断言间隔不超过 100 ms；旧 LRA 的 1 秒步长只有 4 个窗口。
- 还覆盖静音、空输入、单声道、单样本、3 样本短输入、44.1/48 kHz、接近 Nyquist 的交替样本及双声道反相不抵消。

## FFmpeg 独立对照（已实际执行）

验证脚本：`.media-analysis/compare-ffmpeg.mjs`。使用隔离安装的 `@ffmpeg/ffmpeg 0.12.15`、`@ffmpeg/core 0.12.10` 和 `ebur128=peak=true`，没有修改项目依赖清单。

三个真实 MP4 均取 **30 秒开始后的 20 秒**，由同一 FFmpeg WASM 解码并统一为 48 kHz、双声道、f32le PCM；随后把**同一份 PCM**分别交给本项目实现和 FFmpeg `ebur128`。另测量 6 秒、48 kHz、振幅 1.01 的 12 kHz 相位正弦（双声道反相）。下表差值均为“本项目 − FFmpeg”，FFmpeg 摘要本身只显示到 0.1，因此差值含参考显示舍入，不能当作严格误差上界。

| 输入 | 本项目 I (LUFS) | FFmpeg I | ΔI (LU) | 本项目 LRA (LU) | FFmpeg LRA | ΔLRA (LU) | 本项目 TP (dBTP) | FFmpeg TP | ΔTP (dB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 相位正弦，6 秒 | 3.394 | 3.4 | -0.006 | 0.000 | 0.0 | +0.000 | +0.088 | +0.1 | -0.012 |
| `5th  今天是太阳雨主题曲.mp4`，20 秒片段 | -11.395 | -11.4 | +0.005 | 4.686 | 4.9 | -0.214 | -0.515 | -0.5 | -0.015 |
| `99.MP4`，20 秒片段 | -19.028 | -19.0 | -0.028 | 3.147 | 3.1 | +0.047 | -6.043 | -6.0 | -0.043 |
| `去北极忘记你.mp4`，20 秒片段 | -10.252 | -10.2 | -0.052 | 1.918 | 2.0 | -0.082 | -1.178 | -1.2 | +0.022 |

本次四个样本中观察到的最大绝对差为：I **0.052 LU**、TP **0.043 dB**、LRA **0.214 LU**。第一项真实片段的 LRA 差值相对较大，后续若要把 LRA 用于自动控制，应继续用 Tech 3342 信号核查百分位和文件首尾窗口语义；目前不据此宣称所有素材均有相同偏差。

复现方式（依赖应放在隔离目录，不写入项目 `package.json`）：

```sh
npm install --prefix /path/to/isolated-ffmpeg \
  @ffmpeg/ffmpeg@0.12.15 @ffmpeg/core@0.12.10 @ffmpeg/util@0.12.2
FFMPEG_NODE_MODULES=/path/to/isolated-ffmpeg/node_modules \
  bun .media-analysis/compare-ffmpeg.mjs
# 只跑合成相位信号：末尾加 --synthetic-only
```

脚本仅在内存中修补 Emscripten 对 Bun Worker 缺少 `self.location` 的环境访问；没有改动测量命令或滤波器。原始 JSON 输出未作为项目生成物保留。

## 已运行检查

```text
bun test src/lib/loudness.test.ts src/lib/true-peak.test.ts src/lib/audio-analysis.test.ts
25 pass, 0 fail

bun run typecheck
通过
```

## 限制与未验证项

- **未运行 EBU Tech 3341/3342 官方测试信号全集，不能宣称通过 EBU Mode、BS.1770 或官方全部一致性测试。**上述数值只是单元测试和四个 PCM 样本的实测对照。
- 4x FIR 仍在有限采样网格上取峰；不同 FIR、重采样器、文件边界处理可能产生小差异，近 Nyquist 信号和极短/边界瞬态尤其需要专门测试。它是测量改进，不是 true-peak limiter，也不证明最终播放器输出不会超过 ceiling。
- 真实 MP4 只验证了各 20 秒片段，未扫描三首完整节目；未验证最终渲染、编码后再解码、声卡回环或 Windows/WebView2 输出。
- 100 ms LRA 采样比原实现多约 10 倍短期窗，32-tap/相位真峰值计算也比四点三次插值更重；当前保留在离线分析路径，长曲库耗时和内存仍应单独做性能验收。
