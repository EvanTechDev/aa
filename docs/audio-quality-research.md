# 广播播放器音质处理调研：先一致、干净、可控，再谈“增强”

- 项目：`radio-player`（Bun + React + Web Audio + Tauri）
- 调研与链接访问日期：**2026-12-26**
- 范围：MP3、AAC、MP4 音频轨等本地文件的曲库广播播放链；聚焦可测量、可盲听验证的响度、峰值、动态和立体声兼容性。
- 不在范围内：把普通有损立体声变成真正的 Dolby / Dolby Atmos、承诺“最大/最好音质”、实现代码或修改现有功能。
- **不可改变的边界：系统直接打开文件的临时播放器继续使用原生 `HTMLAudioElement` 直通，不加入本文任何响度、动态、空间或结尾处理。本文建议只针对曲库广播播放链。**

## 一、结论先行

1. **最值得优先做的不是新增“音效”，而是把现有整曲响度归一化、真峰值测量和最终输出保护做成可对照标准验证的闭环。**当前 adaptive-v5 的“整曲增益、最多提升 4 dB、峰值余量优先、保留歌曲内部动态”方向是对的，应保留。EBU 明确反对把节目内响度变得始终一致；严重压缩和限幅会得到更缺乏动态、更“挤”的声音。[^ebu3343][^ebur128s3]
2. **当前 `-16 LUFS` 可保留为本项目面向有限播放余量/较噪环境的一个分发预设，但不能称为普遍广播标准或最佳目标。**EBU R 128 的制作/交换目标是 `-23 LUFS`；广播和流媒体在特定分发条件下可采用 `-20～-16 LUFS`。目标应随分发路径、听众、内容和播放环境变化，并允许专辑或刻意轻响内容保留相对电平关系。[^ebur128][^ebur128s2][^ebur128s3][^ebu3343]
3. **不要把 `DynamicsCompressorNode.threshold = -1` 当成“已保证 -1 dBTP”。**W3C 节点有固定前瞻，但使用样本包络、有限压缩比和固定 makeup gain，没有过采样真峰值检测，也没有严格的真峰值 ceiling 承诺。严格保护需要真峰值检测、立体声联动增益、前瞻和末端复测。[^w3c]
4. **短期/瞬时响度首先是测量和诊断工具，不是要求每个窗口都压到目标值。**若现有曲库确有“同一首歌不同段落落差造成收听困难”，下一项可试验“离线计算的慢速、限幅、可旁通的短期响度增益包络”，默认关闭；不建议直接上常驻多段压缩。[^ebu3341][^ebu3343][^ebu3401]
5. de-esser、轻总线压缩、多频段动态、M/S 宽度、次声高通都只能是**内容相关、默认关闭、可单独旁通**的选项。全局 exciter、饱和、混响、夸张加宽和“MP3 细节恢复”不应作为保真增强。有损编码舍弃的信息不能靠提高码率、EQ 或激励器可靠恢复；两声道素材也不能凭效果器变成作者制作的真正 Dolby Atmos 母版。[^mdncodec][^ffmpegfilters][^dolbyrenderer]

> **给主代理的简短结论：若只允许先做一项，先校准并验收“现有整曲响度归一化 + 标准化真峰值测量/末端保护”。在本项目现有基础上，本报告判断它比新增音效更有可能稳定减少曲间跳响、爆音和不必要压缩。下一项是默认关闭的、离线短期响度慢速微调试验；先测再动，不要先做多频段或“空间增强”。**

---

## 二、项目现状与需要先澄清的技术差距

### 2.1 已符合正确方向的现有设计

根据 README 与当前源码，曲库广播链已有：

- K 加权、400 ms 块、75% 重叠和两级门控的整曲响度分析框架；
- 约 `-16 LUFS` 的参考目标、最多 `+4 dB` 提升、响歌削减以及 `-1 dBTP` 离线峰值余量约束；
- 3 秒窗口的 LRA 估计、自适应淡入淡出、结尾轻回声；
- `MediaElementAudioSourceNode → 20 kHz lowpass → GainNode → DynamicsCompressorNode → destination`，回声支路也回到末端压缩器之前；
- 临时直接打开文件走另一条原生直通路径。

这些设计避免了“每首歌都重压”的常见误区。**【工程建议】保留整曲静态增益、正增益上限、峰值优先和原文件不改写，不必推倒重做。**

### 2.2 不能混淆为“已符合标准”的地方

| 项目现状（源码观察） | 标准事实 / 风险 | 建议性质 |
|---|---|---|
| `src/lib/loudness.ts` 用四点三次插值查看 0.25、0.5、0.75 相位，字段名为 `truePeakDbtp` | BS.1770 的真峰值指南是插值过采样后低通滤波再取峰；48 kHz 示例为 4× 至 192 kHz。普通三次插值不等价于该测量链，可能过估或低估，未通过测试前不应宣称符合 BS.1770 / EBU Mode。[^itu1770][^ebu3341] | **A：优先校准** |
| LRA 使用 3 秒窗口，但步长为 1 秒（1 Hz） | Tech 3342 要求短期响度采样至少 10 Hz，即 3 秒窗口至少重叠 2.9 秒；文件测量还规定尾部处理。当前数值只能称“LRA 估计”，不能未经测试称为标准 LRA。[^ebu3342] | **A：优先校准** |
| 输出用 `DynamicsCompressorNode`，`threshold=-1`、`ratio=20` | 节点有固定 6 ms 内部预延迟/前瞻、最大 ratio 20、固定 makeup gain；规范未提供真峰值检测或严格 ceiling 保证。因此“压缩器阈值”不是“最终真峰值”。[^w3c] | **A：先实测，再决定是否替换** |
| 非结尾时也串联 20 kHz lowpass | 滤波器不是天然“无损透明”；44.1 kHz 内容的 20 kHz 已接近 Nyquist。是否可闻应由同响度 A/B 决定，不能把常驻低通当作音质增强。[^w3c] | **A：建立透明基线并 A/B** |

EBU 同时提醒：通过最低要求测试并不证明实现对所有信号都足够准确，但未通过则存在明显不合规风险。因此本项目既要用官方测试信号，也要用真实曲库交叉验证。[^ebu3341][^ebu3342]

---

## 三、必须区分的标准概念

### 3.1 整曲、短期、瞬时响度与 LRA

**【标准事实】**

- **Integrated / Programme Loudness（I）**：整个节目或区段的门控综合响度。BS.1770 使用 K 加权、通道求和、400 ms 块 75% 重叠、`-70 LKFS` 绝对门和相对门；EBU 使用 LUFS，ITU 文中使用等价的 LKFS。[^itu1770][^ebur128]
- **Momentary（M）**：400 ms 滑动矩形窗，不做门控，用于观察很快的变化。[^ebu3341]
- **Short-term（S）**：3 秒滑动矩形窗，不做门控；EBU Mode 实时表更新至少 10 Hz。它比 M 稳定，适合观察段落和辅助人工调平。[^ebu3341][^ebu3401]
- **LRA**：基于 3 秒短期响度分布，经 `-70 LUFS` 绝对门和相对 `-20 LU` 门控后，取第 95 与第 10 百分位之差，单位 LU。它描述宏观响度变化，**不是峰值动态范围、crest factor，也不是“音质分数”**。[^ebu3342]

**【工程结论】**I 适合曲间静态归一化；M/S 适合发现曲内异常、显示和谨慎控制；LRA 适合决定是否可能需要动态适配。不能把 M 或 S 的每个读数都拉到 `-16 LUFS`，那会消除音乐原有的强弱和呼吸。EBU 明确指出响度归一化不是让节目内任何时刻都等响。[^ebu3343]

### 3.2 响度目标不是一刀切

**【标准事实】**

- EBU R 128：制作/交换通常归一到 `-23.0 LUFS`，线性音频制作阶段最大真峰值不超过 `-1 dBTP`；分发系统可要求更低峰值。[^ebur128]
- EBU R 128 s2：流媒体默认可保持 `-23 LUFS`；在播放增益/余量有限或背景噪声较高、且没有完整元数据控制时，分发响度可在 `-20～-16 LUFS`，必要时进行高质量动态适配和真峰值限制。[^ebur128s2]
- EBU R 128 s3：广播制作仍以 `-23 LUFS / -1 dBTP` 为基准；分发默认 `-23 LUFS`，偏离时一般在 `-20～-16 LUFS`，并区分 FM、DAB、流媒体等路径。[^ebur128s3]
- LRA 没有适用于所有电台和节目的统一上限。类型、目标听众、分发平台和收听环境都会影响可接受范围。[^ebu3343]
- 专辑中的安静曲目、古典乐章等有时需要保留刻意设计的相对响度，而不是每轨强行同响。[^ebu3343]

**【工程建议】**本项目可设“安静/制作 `-23`”“通用 `-20`”“噪声环境 `-16`”预设，当前 `-16` 作为分发预设保留但不宣称最佳。提供单曲 offset；未来若支持专辑/完整演出，增加 album/sequence 模式。实际接 FM 发射、硬件调音台或再编码流媒体时，按该链路规范另设输出，不把应用内 `-16/-1` 当作全链路合规证明。

### 3.3 Sample peak 与 true peak

**【标准事实】**sample peak 只看离散样本；true peak 估计样本重建为连续波形后的最大值，峰值可能出现在样本之间。滤波、采样率转换和降码率处理都可能让峰值升高。BS.1770 给出 4×过采样和低通插值指南，并允许相当或更优的方法。[^itu1770]

EBU Tech 3344 还指出编码/解码可能产生 overshoot；其典型编码前建议为 `-2 dBTP`，低码率可能还要更低，而不是所有链路固定 `-1 dBTP`。[^ebu3344]

**【工程结论】**

- 只播放 PCM 到本地声卡：以最终应用输出 `-1 dBTP` 为安全起点；
- 若之后增加 AAC/MP3 流媒体编码：从编码前 `-2 dBTP` 起步，并对“编码后再解码”的文件复测；
- 离线预增益约束不能替代最终 limiter 后的真峰值复测；Windows 系统混音、重采样和声卡链还应在目标机器上做回环验证。

### 3.4 前瞻 limiter 是什么、又不是什么

**【官方事实】**前瞻 limiter 先观察短暂未来信号，用延迟音频换取提前降低增益的机会，减少硬削波。FFmpeg `alimiter` 文档明确说明 lookahead 会引入与 attack 相关的延迟，并提供延迟补偿/EOF flush 选项；它还提醒按设置进行过采样。[^ffmpegfilters]

**【工程建议】**前瞻不是越大越好，limiter 也不是响度越大越好。它只应捕捉少量异常峰，不能长期承担把每首歌“顶住”的任务。需要记录增益衰减、处理起止、切歌/seek 时清空或正确延续延迟缓冲，并处理结尾尾部样本。

---

## 四、各类“音质增强”是否值得

### 4.1 轻度动态与多频段处理

**可能收益（工程判断）**：在噪声较大的校园/社区广播环境中，适度缩小极端段落落差可提高可听性；多频段可只控制问题频段，避免整个音乐因一个频段触发而一起衰减。

**代价（工程判断）**：常驻压缩会减少宏微观动态，产生 pumping、呼吸声、瞬态变钝；多频段还增加分频相位/幅频重构、带间互相调制、立体声像漂移和调试成本。EBU 的广播案例表明，先做好制作端响度一致可以减少分发端激进处理，rbb 甚至移除了无法识别艺术意图的自动 levelling。[^ebur128s3][^ebu3401]

FFmpeg `mcompand` 使用四阶 Linkwitz–Riley 分频，目标是在无动态动作时保持平坦响应；这说明“分频后随便拼接”并不是可无假设忽略的步骤。[^ffmpegfilters]

**结论**：轻度总线压缩或多频段放 **B，可选且默认关闭**。简单原型可用 Biquad + 多个 DynamicsCompressor，但严肃版本应使用正确分频、联动增益和每频段 GR 计量，优先 AudioWorklet/成熟 DSP；不能用单个 DynamicsCompressor 冒充多频段处理。

### 4.2 立体声宽度与低频单声道兼容

W3C 的立体声到单声道下混公式为 `0.5 × (L + R)`，反相或强延迟加宽可能让重要内容在单声道下抵消。[^w3c]

对理想 M/S 处理，若 `M=(L+R)/2`、`S=(L-R)/2`，仅给 S 乘固定系数后再重建 L/R，理想单声道下混仍是 M；但延迟、移相、独立声道压缩和某些“伪立体声”算法不具备这个保证。低频单声道化是常见工程兼容手段，**没有适用于所有素材和播放系统的标准分频点**。

**结论**：M/S 固定增益可用 ChannelSplitter/ChannelMerger/Gain 实现，放 **B 且默认关闭**；低频单声道化要用能平坦重构的分频，不能随意低通一路再与干声相加。避免基于长延迟/反相的全局加宽。每次启用都要做真实 mono fold-down 试听与测量。

### 4.3 次声、DC 与超高频

**【工程建议】**

- 若分析发现 DC、唱机隆隆声或异常次声触发 limiter，可启用高通，减少无效余量占用；默认不应假设所有音乐都需要。
- 安全起点可试 `20 Hz、12 dB/oct、Q≈0.707`，按内容向下/向上微调并检查低频相位和听感；不要固定切掉 40/60 Hz 以下的音乐内容。
- 不为“更清晰”盲目提升 10–20 kHz，也不把 16/18/20 kHz 砖墙低通当常规增强。已有损文件的高频带宽可能早已被编码器限制，提升只会同时放大噪声和编码伪影。
- 只有在下游非线性处理可能把超声折叠为可闻混叠、或硬件明确要求时，才有理由做针对性超高频处理，并配合过采样与测量。Web Audio 的 WaveShaper 2×/4× 选项只能帮助减少部分混叠，不能恢复编码细节。[^w3c][^mdncodec]

BiquadFilterNode 足以实现普通高/低通，放 **B（条件触发、默认关闭）**。当前常驻 20 kHz lowpass 应先与透明基线做同响度 A/B，结尾收束滤波则作为独立转场设计评价。

### 4.4 de-esser、exciter、饱和与混响

| 处理 | 官方资料能确认的原理 | 对本项目的价值判断 |
|---|---|---|
| de-esser | FFmpeg 提供触发强度、齿音高频衰减和保留原频谱等参数，本质是检测并降低齿音区域。[^ffmpegfilters] | **B，默认关闭、按单曲/问题启用。**全曲音乐自动检测可能把镲片、弦乐或编码伪影误当齿音。不能用普通全频压缩冒充。 |
| exciter | FFmpeg `aexciter` 通过受限频带的谐波失真生成原信号中不存在的新高频并混合回去。[^ffmpegfilters] | **C：不作为全局保真增强。**可制造明亮感，但不是恢复原录音细节，且可能增加毛刺、混叠和峰值。 |
| 饱和/软削波 | WaveShaper 是非线性失真；2×/4× 过采样可减少部分混叠。[^w3c] | **C：不作为广播默认。**创意效果与“保真”应分开命名和验收。 |
| 混响/回声 | ConvolverNode、DelayNode 可实现混响/回声。[^w3c] | **C：不做常驻全局混响。**会改变原始制作空间、降低清晰度并增加峰值。现有轻结尾 echo 属于转场风格，不属于音质修复，应单独旁通做 A/B，且湿声必须进入最终峰值保护。 |

### 4.5 已有损编码与“杜比/Atmos”边界

MDN 的编码指南明确区分 lossless 与 lossy：有损编码会丢失音频内容、精度或细节以换取更小体积，重复有损压缩还会累积伪影。[^mdncodec] **【工程结论】**把低码率 MP3/AAC 转成 WAV、FLAC、更高码率，或加 exciter/EQ，都不会可靠找回已舍弃的原始信息。最有效的“音质功能”之一是优先获取可信的无损/高码率来源、避免不必要的二次有损转码，并保留原文件。

Dolby 官方说明，Dolby Atmos Renderer 根据在 DAW 中创作的音频与**位置元数据**渲染 beds/objects，并创建 Atmos 母版。[^dolbyrenderer] 本项目所处理的普通两声道 MP3/AAC 文件不包含这些原创对象与位置元数据。可以对立体声做空间化效果，但不能据此声称恢复了原始三维混音或生成了真正作者版 Dolby Atmos。产品文案应使用“立体声响度与峰值优化”“可选立体声宽度”等可验证表述。

---

## 五、面向本项目的 A / B / C 分层

### A. 最推荐直接做（按顺序）

| 优先级 | 工作项 | 推荐实现路线 | 默认行为 |
|---|---|---|---|
| A1 | **建立透明基线、总旁通和参考测量**：记录源 I/M/S/LRA/sample peak/TP、最终输出 I/TP、limiter GR；评估常驻 20 kHz lowpass | 整曲离线分析沿用解码后的 AudioBuffer；以 AudioBufferSource 在 OfflineAudioContext 中重建最终图做渲染验证；FFmpeg `ebur128=peak=true` 做独立参照。无需为静态分析强行引入 AudioWorklet。[^w3c][^ffmpegfilters] | 所有“增强”可一键旁通；临时直通完全不动 |
| A2 | **校准现有整曲归一化**：用官方测试信号验证 I；把 M=400 ms、S=3 s、LRA 的 S 采样率≥10 Hz 补齐；保留整曲静态增益和 +4 dB 上限 | 离线/Worker 计算，播放时只用 GainNode 应用增益；目标做分发预设与单曲 offset，不强求每轨在峰值受限时仍达到目标 | 保留当前目标/上限作为初始工程预设；高动态/专辑内容不自动强拉 |
| A3 | **把峰值约束升级为可验证的真峰值保护**：标准过采样插值、末端 TP 测量；实测当前 compressor 后决定是否替换 | 严格方案用 AudioWorklet 中成熟 DSP/可信 WASM 或其他真实音频线程；立体声共享增益、4×插值检测起步、前瞻、无自动 makeup、末端复测。DynamicsCompressor 只能作为临时额外防线，不能冒充 TP limiter | 本地 PCM `-1 dBTP` 起步；常态少动作，异常时宁可降低预增益 |
| A4 | **来源质量优先**：推荐无损/高码率来源，避免二次有损转码；原文件不改写 | 曲库管理/导入提示即可，不需要 DSP | 不把容器转换或升码率描述为“修复” |

> A1–A3 是一个闭环：只把分析算法改得更复杂、但不测最终输出，不算完成。

### B. 可选且默认关闭（一次只引入一项）

| 选项 | 何时值得试 | 实现路线与关键保护 |
|---|---|---|
| **离线短期响度慢速微调** | 同曲不同段落确实让目标环境听不清，且人工判断不是艺术意图 | 用整曲 3 秒 S 序列离线设计平滑增益，再由 GainNode 排程；不必实时追逐仪表。近静音、淡入淡出、刻意弱奏冻结；高动态/专辑默认不用。在线实时版才更需要 AudioWorklet |
| **轻总线压缩** | 对特定播放环境确有动态适配需求 | 可用 DynamicsCompressor 做原型，但要补偿/测量 makeup gain，立体声联动，记录 GR；不能同时把它称作 TP limiter |
| **多频段动态** | 已定位到持续、频段特异的动态问题 | AudioWorklet/成熟 DSP 优先；正确分频、无动作时平坦重构、共享 L/R 增益、每段 GR 计量；原生节点仅适合验证概念 |
| **de-esser** | 特定人声录音确有可闻齿音 | 分频检测 + 只对问题频段动态衰减；AudioWorklet/离线优先，按单曲启用，检查镲片误触发 |
| **次声/DC 高通** | 测量到 DC 或无音乐价值的次声引发余量问题 | BiquadFilterNode；滤波后重新测 I/TP，监听低频是否变薄 |
| **轻微 M/S 宽度 / 低频单声道** | 明确需要改变立体声呈现且 mono 兼容通过 | 固定 M/S 增益可用原生声道节点；分频低频单声道建议 AudioWorklet/成熟分频；禁止默认开启延迟/反相加宽 |

### C. 不建议做

- 把每个 M/S 窗口都归一到同一 LUFS，或常驻 AGC 追逐每个段落；
- 用重压缩、硬限幅、maximizer 追求“最响”，让 limiter 长期深度工作；
- 全局自动 exciter、饱和、笑脸 EQ、重混响、夸张加宽或“虚拟杜比”；
- 用 `DynamicsCompressorNode` 简单冒充真峰值 limiter、de-esser、多频段压缩或短期响度归一化；
- 无条件切除超低频或高频频谱，或对所有素材使用同一组“修复”参数；
- 宣称 MP3/AAC 可以恢复丢失细节、升码率可以提升原始质量、立体声可变真正 Atmos；
- 把 LRA、峰值相关度或某个频谱曲线当成单独的“音质分数”。

---

## 六、建议信号链与默认参数安全起点

### 6.1 信号链顺序（工程建议）

```text
曲库媒体解码
  │
  ├─ 离线分析：I / M / S / LRA / sample peak / true peak
  │            （分析支路，不是实时音频串联）
  │
  ├─ [可选 B] DC/次声高通
  ├─ [可选 B] 问题型 EQ / de-esser / 轻动态或多频段
  ├─ [可选 B] M/S 宽度与低频单声道兼容
  ├─ 整曲静态响度增益 + [可选 B] 离线慢速 S 增益包络
  ├─ 用户音量、自适应淡入淡出、结尾滤波
  ├─ 结尾 echo send/return（湿声也进入末端保护）
  ├─ 过采样真峰值前瞻 limiter（立体声联动、无自动 makeup）
  ├─ 最终 sample-peak / true-peak / GR 计量
  └─ AudioDestinationNode
```

理由：先处理会误导动态检测的 DC/次声，再做问题型动态；静态响度增益放在问题型动态之后，可避免目标电平改变压缩器工作点；所有湿声、淡变和增益最终都经过峰值保护。任何一级旁通后都应重新测最终 I/TP。若启用非线性饱和，应放在最终 limiter 前并处理混叠，但本项目默认不放。

### 6.2 参数表

以下除明确标为“标准”的项目外，**全部是工程起点，不是 ITU/EBU/Dolby 规定，也不保证适合每首歌**。

| 项目 | 安全起点 | 性质与备注 |
|---|---|---|
| I / M / S | I 按 BS.1770 门控；M=400 ms；S=3 s；S/LRA 采样至少 10 Hz | **标准参数**。[^itu1770][^ebu3341][^ebu3342] |
| 目标响度 | 保留当前 `-16 LUFS` 为“噪声环境/分发”预设；另评估 `-20/-23`；支持单曲 offset | 工程预设；`-20～-16` 有 EBU 特定分发场景依据，`-23` 是制作/交换基准，不是排名。[^ebur128][^ebur128s2][^ebur128s3] |
| 提升/削减 | 保留最多 `+4 dB`；峰值余量不足时允许低于目标，不追平 | 工程保守策略；不是标准要求 |
| LRA | 不设全库统一目标，不默认压缩到 7 LU | EBU 明确无普遍上限；FFmpeg loudnorm 默认值不是本项目必须采用的目标。[^ebu3343][^ffmpegfilters] |
| 本地 PCM TP ceiling | `-1 dBTP` | 与 EBU 线性制作上限一致的安全起点；仍需最终实测。[^ebur128] |
| 若新增有损编码输出 | 编码前 `-2 dBTP` 起步，编码后解码复测 | 有 Tech 3344 依据；低码率可能需更低。[^ebu3344] |
| TP 检测 | 4×插值过采样起步，48 kHz 对应 192 kHz；使用合格低通滤波器 | BS.1770 指南；不是三次插值换名。[^itu1770] |
| limiter lookahead / release | `5 ms / 100 ms`；立体声共享增益；无自动 makeup | **工程建议**；5 ms 与 FFmpeg 默认 attack 同量级，但不表示参数等同或普遍最佳。[^ffmpegfilters] |
| limiter 工作量 | 常态约 `0–1 dB` GR，偶发峰尽量不超过 `3 dB`；经常更深则降低前级增益/重审目标 | **工程验收起点，不是标准**；重点是无 pumping、瞬态不钝 |
| 慢速 S 微调（B） | 默认关；总修正先限 `±1.5 dB`，变化率约 `0.25 dB/s`，额外平滑 `5–10 s`；近静音/淡变冻结 | **工程试验值，不是标准**；从保守值开始，绝不逐 3 秒窗口打满目标 |
| 轻总线压缩（B） | ratio `1.2:1～1.5:1`，attack `20–30 ms`，release `150–250 ms`，常态 GR≤`1 dB` | **工程试验值**；按内容调整并计入 makeup/TP |
| de-esser（B） | 默认关；先观察 `5–10 kHz` 候选区，最大衰减约 `2 dB`，按人声调整 | **工程试验值**；频率不是统一标准，必须检查误触发 |
| 次声高通（B） | 默认关；问题素材试 `20 Hz / 12 dB·oct⁻¹ / Q≈0.707` | **工程试验值**；不是“越低越干净” |
| M/S 宽度（B） | 默认关；Side 最多先增加 `1 dB`，不引入延迟/反相效果 | **工程试验值**；通过 mono fold-down 后再谈增加 |
| 低频单声道（B） | 默认关；确有需要时从 `100–120 Hz` 附近试验，使用平坦重构分频 | **工程试验值，非标准分频点** |
| 结尾 echo | 不增加湿声来“提升音质”；现有量单独做等响 A/B，最终进入 TP limiter | 工程建议；转场审美与保真分开评价 |

---

## 七、客观与主观验收

### 7.1 测试材料

**【工程建议】建立固定版本的小测试集，不用一两首流行歌决定全局算法：**

1. EBU Tech 3341 的 M/S/I、TP 测试信号和 Tech 3342 的 LRA 测试信号；官方文档明确给出期望读数和容差。[^ebu3341][^ebu3342]
2. 20–30 个有代表性的真实片段：44.1/48 kHz、单声道/立体声、MP3/AAC/MP4 音频、较高/较低码率、高真峰值、宽动态古典、重压缩流行、安静民谣、强齿音、强低频、宽立体声/反相、广播人声和 jingle。
3. 人工边界信号：样本峰不高但样本间峰高、近静音底噪、突发鼓点、结尾 echo 叠加、连续切歌与 seek。
4. 在目标 Windows + WebView2 + 实际声卡/广播设备上做最终回环录音；Android 上的算法结果不能代替该验收。

### 7.2 客观指标与通过线

以下数值除官方测试信号自身容差外，均为**项目工程验收起点**：

| 指标 | 建议通过线 / 观察方法 |
|---|---|
| I/M/S/LRA 测量 | 先逐条满足 EBU 官方测试信号规定容差；真实文件再与独立参考工具对照，记录偏差而不是只看一个平均值 |
| TP 测量 | 通过 Tech 3341 的真峰值测试 15–23；与独立过采样参考表对照。未通过前字段/界面不要宣称“标准 dBTP” |
| 归一化结果 | 在相同有效节目区间、无 TP 限制时，输出 I 相对所选目标建议控制在 `±0.2 LU`；受 +4 dB 或 TP 限制时明确显示“未达到目标是保护结果” |
| 最终输出 | 渲染最终广播图（含 echo/淡变/limiter）后 `Max TP ≤ 所选 ceiling`；同时记录 sample peak，不能只查样本峰 |
| 动态保留 | 纯静态增益且 limiter 未动作、无淡变时，LRA 与波形应只差固定增益；若 LRA 缩小，必须有明确动态处理开关和可解释 GR |
| limiter 行为 | 常态 GR 约 0–1 dB；无持续深 GR、无二次过冲、无 seek/切歌爆音；输出超限时即使“响度达标”也判失败 |
| 单声道兼容 | 做 `0.5(L+R)` fold-down，检查人声、贝斯、鼓和主要旋律无异常消失/电平漂移；相关度仅作诊断，不设全曲目一刀切阈值 |
| 频谱与混叠 | 非线性处理前后检查新增谐波、混叠和 TP；不能因“更亮”就判为更保真 |
| 长播稳定性 | 目标机连续播放至少 2 小时，覆盖切歌、暂停、seek、设置切换；无断音、爆音、明显 underrun，AudioWorklet 回调不做阻塞操作 |

FFmpeg 官方 `ebur128` 可输出 I/M/S/LRA，并在 `peak=true` 时测量过采样 true peak；适合作为独立交叉检查，而不是用同一个实现验证自己。[^ffmpegfilters]

```sh
# 未来验收命令示例，本次调研未在项目音频上执行：
ffmpeg -nostats -i final-render.wav -filter_complex ebur128=peak=true -f null -
```

FFmpeg `loudnorm` 也可作为参考实现：文件可使用双遍模式；线性模式要求已有 I/LRA/TP/threshold 测量，若目标 LRA 需要压缩源动态或增益会导致 TP 超限，会退回动态模式。因此不能把它的一次输出简单当作“静态归一化永远合适”的证明。[^ffmpegfilters]

### 7.3 A/B 与盲听方案

**【工程建议】至少做两种比较，避免“更响所以更好”的假阳性：**

1. **保真比较（等响度）**：同一源文件、同一输出设备与音量，A=透明广播基线，B=新处理；将两者 I 匹配到约 `0.1 LU` 内，随机隐藏 A/B 身份。分别测试 15–30 秒代表片段与完整歌曲。先问是否可分辨，再问偏好及具体原因（瞬态、齿音、浑浊、pumping、空间、单声道）。
2. **广播实用性比较（真实目标）**：A=当前 adaptive-v5，B=新归一化/峰值方案，C=B+唯一一个可选项。比较完整“前曲结尾→间隔→后曲开头”以及弱奏/高潮，允许各版本按实际目标工作，记录曲间是否需要手动调音量。
3. **一次只改一项**：不要同时改目标、limiter、宽度和 echo，否则无法归因。保留参数、源文件哈希、输出 I/TP/LRA/GR 和听评记录。
4. **听众与结论边界**：先让广播站工作人员及目标听众做形成性盲听；小样本只能说明本曲库/设备上的偏好，不能外推为“所有人最佳”。正式的小损伤/多方案主观评价可参考 ITU-R BS.1116 与 BS.1534 的方法学，但本文简化 A/B 不宣称完全等同其正式流程。[^itu1116][^itu1534]
5. **采用规则**：客观安全指标先通过；主观上若只是“更响”、或偏好不一致且出现 pumping/单声道问题，就不默认开启。没有稳定收益的可选项宁可不做。

---

## 八、Web Audio 节点选择：哪些够、哪些不该硬凑

| 需求 | 现有节点/离线方案是否合适 | 边界 |
|---|---|---|
| 静态整曲增益、离线慢速包络、淡入淡出 | **GainNode + AudioParam 排程足够**；整曲分析离线完成 | 不必为可预先计算的包络引入 AudioWorklet |
| I/M/S/LRA/TP 分析 | **离线 AudioBuffer/Worker 或 OfflineAudioContext** | AudioWorklet 面向音频渲染线程，不是批量分析质量的同义词；算法与测试才决定准确度 |
| 普通高/低通、简单 EQ | **BiquadFilterNode 合适** | 分频重构、相位和近 Nyquist 响应需要测量，不等于无代价 |
| 简单 M/S 增益 | **ChannelSplitter/Merger + Gain 可做** | 不是 Atmos；延迟/移相/独立声道动态会改变 mono 兼容性 |
| 轻总线压缩原型 | **DynamicsCompressor 可用但默认关** | 有 makeup gain 和实现规定行为；不能同时承诺 TP ceiling |
| 严格真峰值前瞻 limiter | **优先 AudioWorklet + 成熟/可信 DSP，或原生音频引擎** | 需要过采样检测、前瞻、联动增益、延迟/尾部处理和最终复测；原生 compressor 不够 |
| 多频段、可靠 de-esser、分频低频单声道 | **AudioWorklet/成熟 DSP 优先**；原生节点仅适合原型 | 不是把多个 Biquad/Compressor 连起来就自动安全、透明 |
| exciter/饱和 | WaveShaper 有 2×/4×，技术上能做 | 仍属于失真设计，不能恢复有损细节，本项目默认不做 |
| 混响/回声 | Convolver/Delay 能做 | 属于创作/转场，不是保真增强；湿声进最终 limiter |

W3C 将 AudioWorklet 定义为在音频渲染环境执行自定义脚本的能力，OfflineAudioContext 则可快于实时渲染图；MDN 也说明 AudioWorklet 在独立 Web Audio 线程运行且要求安全上下文。**它们提供实现手段，不自动带来更高音质。**[^w3c][^mdnworklet]

---

## 九、建议落地顺序（只描述路线，不在本次实现）

1. **第一步：测量与末端保护闭环。**用 EBU 测试信号校准 I/TP/LRA；确认最终图 TP；量化当前 DynamicsCompressor 和常驻 20 kHz lowpass 的实际影响；加入透明旁通和 FFmpeg 独立验收。
2. **第二步：保留并完善整曲静态归一化。**目标预设、单曲 offset、峰值受限时明确显示原因，避免为追目标而重压。
3. **第三步：只试验离线慢速 S 微调。**默认关闭，先在问题曲目验证；若听感收益不稳定，就停留在 M/S 计量而不做自动控制。
4. **之后才考虑问题驱动的小选项。**de-esser、轻动态、多频段、M/S 或次声处理一次只上一个，并始终默认关闭。
5. **不进入营销词路线。**不增加“杜比”“AI 修复”“最大音质”等无法由当前输入与测量支持的承诺。

---

## 十、来源与核实说明

以下来源均为本次实际访问的一手或高可信资料；**所有 URL 的访问日期均为 2026-12-26**。EBU 的部分 publications 落地页在本环境返回 403，但下列 EBU 官方 PDF 直链均成功下载并用 `pdftotext` 核对正文，因此引用 PDF 直链，不根据记忆补写。W3C Web Audio 1.1 页面在访问日是 2026-09-22 Working Draft，本文将其视为规范草案而非已定型 Recommendation。未使用二手文章支撑核心结论。

[^itu1770]: ITU-R，**BS.1770-6 (12/2026), Algorithms to measure audio programme loudness and true-peak audio level**，[版本页](https://www.itu.int/rec/R-REC-BS.1770-6-202612-I/en)；[官方 PDF](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-6-202612-I!!PDF-E.pdf)。核对范围：Annex 1 的 K 加权/400 ms/75%/两级门控，Annex 2 的连续波形真峰值与 4×过采样低通指南。访问日期：2026-12-26。

[^ebur128]: EBU，**R 128-2023, Loudness normalisation and permitted maximum level of audio signals**，[官方 PDF](https://tech.ebu.ch/docs/r/r128.pdf)。核对范围：`-23 LUFS`、`-1 dBTP`、完整节目测量、M/S/LRA 的用途及不同分发系统峰值要求。访问日期：2026-12-26。

[^ebu3341]: EBU，**Tech 3341-2023, Loudness Metering: “EBU Mode”**，[官方 PDF](https://tech.ebu.ch/docs/tech/tech3341.pdf)。核对范围：M=400 ms、S=3 s、S 更新至少 10 Hz、I 门控、TP 与最低要求测试信号/容差。访问日期：2026-12-26。

[^ebu3342]: EBU，**Tech 3342-2023, Loudness Range**，[官方 PDF](https://tech.ebu.ch/docs/tech/tech3342.pdf)。核对范围：3 秒窗、至少 2.9 秒重叠（≥10 Hz）、`-70 LUFS`/`-20 LU` 门控、10/95 百分位与 LRA 测试。访问日期：2026-12-26。

[^ebu3343]: EBU，**Tech 3343-2023, Guidelines for Production of Programmes in accordance with EBU R 128**，[官方 PDF](https://tech.ebu.ch/docs/tech/tech3343.pdf)。核对范围：响度归一化不等于节目内恒定、静态增益、下游处理器旁通、LRA 无统一上限、专辑/刻意低响度关系。访问日期：2026-12-26。

[^ebu3344]: EBU，**Tech 3344-2016, Guidelines for Distribution and Reproduction in accordance with EBU R 128**，[官方 PDF](https://tech.ebu.ch/docs/tech/tech3344.pdf)。核对范围：编码/解码 overshoot、低码率峰值风险、典型编码前 `-2 dBTP` 建议。访问日期：2026-12-26。

[^ebur128s2]: EBU，**R 128 s2-2023, Loudness in Streaming**，[官方 PDF](https://tech.ebu.ch/docs/r/r128s2.pdf)。核对范围：`-23 LUFS` 流式分发、播放环境差异、特定条件下 `-20～-16 LUFS`、设备端动态和 TP 适配。访问日期：2026-12-26。

[^ebur128s3]: EBU，**R 128 s3-2023, Loudness in Radio**，[官方 PDF](https://tech.ebu.ch/docs/r/r128s3.pdf)。核对范围：制作与分发的区别、广播 `-23 LUFS` 基准、分发的 `-20～-16 LUFS` 范围、严重压缩与更开放动态的对比。访问日期：2026-12-26。

[^ebu3401]: EBU，**Tech 3401-2023, Guidelines for Radio production and distribution in accordance with EBU R 128**，[官方 PDF](https://tech.ebu.ch/docs/tech/tech3401.pdf)。核对范围：广播环境差异、M/S 表用途、制作端一致减少输出处理、rbb 自动 levelling 案例及不同平台处理。访问日期：2026-12-26。

[^w3c]: W3C，**Web Audio API 1.1, Working Draft, 22 September 2026**，[规范全文](https://www.w3.org/TR/webaudio-1.1/)，重点章节：[DynamicsCompressorNode](https://www.w3.org/TR/webaudio-1.1/#DynamicsCompressorNode)、[AudioWorklet](https://www.w3.org/TR/webaudio-1.1/#AudioWorklet)、[OfflineAudioContext](https://www.w3.org/TR/webaudio-1.1/#OfflineAudioContext)、[声道下混](https://www.w3.org/TR/webaudio-1.1/#down-mix)、[WaveShaperNode](https://www.w3.org/TR/webaudio-1.1/#WaveShaperNode)。核对范围：固定 6 ms 预延迟、ratio 上限、makeup gain、无外部 sidechain、单声道公式、2×/4× WaveShaper 和离线图渲染。访问日期：2026-12-26。

[^mdnworklet]: MDN Web Docs，**AudioWorklet**，[官方文档](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet)。核对范围：独立 Web Audio 线程、低延迟自定义处理、安全上下文。访问日期：2026-12-26。

[^mdncodec]: MDN Web Docs，**Web audio codec guide**，[官方文档](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/Audio_codecs)。核对范围：MP3/AAC 为有损编码、有损与无损的差别、带宽/精度/内容损失及重复压缩风险。访问日期：2026-12-26。

[^dolbyrenderer]: Dolby，**Dolby Atmos Renderer**，[官方产品说明](https://professional.dolby.com/product/dolby-atmos-content-creation/dolby-atmos-renderer/)。核对范围：DAW 中创作的音频与位置元数据、最多 128 个 beds/objects 输入、Atmos 母版生成。访问日期：2026-12-26。

[^ffmpegfilters]: FFmpeg，**FFmpeg Filters Documentation**，[官方文档](https://ffmpeg.org/ffmpeg-filters.html)，重点章节：[loudnorm](https://ffmpeg.org/ffmpeg-filters.html#loudnorm)、[ebur128](https://ffmpeg.org/ffmpeg-filters.html#ebur128)、[alimiter](https://ffmpeg.org/ffmpeg-filters.html#alimiter)、[mcompand](https://ffmpeg.org/ffmpeg-filters.html#mcompand)、[dynaudnorm](https://ffmpeg.org/ffmpeg-filters.html#dynaudnorm)、[deesser](https://ffmpeg.org/ffmpeg-filters.html#deesser)、[aexciter](https://ffmpeg.org/ffmpeg-filters.html#aexciter)。核对范围：单/双遍、线性/动态归一化及回退条件、TP 过采样、lookahead 延迟、Linkwitz–Riley 分频、de-esser 与激励器原理。在线滚动文档，访问日期：2026-12-26。

[^itu1116]: ITU-R，**BS.1116-3, Methods for the subjective assessment of small impairments in audio systems**，[官方版本索引](https://www.itu.int/rec/R-REC-BS.1116/en)。本文只将其作为正式主观评价方法学的进一步参考，不声称简化 A/B 已完全符合该建议。访问日期：2026-12-26。

[^itu1534]: ITU-R，**BS.1534-3, Method for the subjective assessment of intermediate quality level of audio systems**，[官方版本索引](https://www.itu.int/rec/R-REC-BS.1534/en)。本文只将其作为多方案主观评价方法学的进一步参考。访问日期：2026-12-26。
