# humblox 调研报告

> 调研日期：2026-12-01
>
> 数据来源：Star 数、许可证（SPDX 标识）、最近推送时间读自 GitHub API；npm 包的版本、许可证、发布时间读自 npm registry；产品信息取自官方页面与第三方评测。Star 数与价格会随时间变化。

## 1. 结论

1. **需求成立，已有产品验证。** 「哼唱转乐器、再叠加编曲」这条路线至少有 Nada、Dhwanika Studio、Veena、Melodyshaper 等产品在做。Google Play 上一款同类应用有上万安装量，评分却只有 3.0，说明需求真实，现有产品的体验却不尽如人意。
2. **市场分成四类，中间有空白。** 四类是 AI 一键成曲、实时人声转 MIDI 工具、哼唱编曲应用、零乐理弹唱应用。同时做到**零乐理、拼接自由度高、本地运行且开源免费**的产品还没有。
3. **技术上全部可以在浏览器里完成。** Spotify 开源的 Basic Pitch 能把哼唱转成音符，已有两个第三方项目证明它可以在浏览器里运行；播放、乐理计算、采样音色所需的库都是宽松许可证。
4. **最大的未知数是转谱准确率。** 浏览器里能用的模型比桌面端弱，所以第一个里程碑必须先做技术验证。
5. **许可证上有三处要注意。** AGPL 与 GPL 的项目只能参考、不能复制代码；音色包的授权各不相同，要逐个核对并署名；一个常用的 MP3 编码库是 LGPL，首版不引入。

## 2. 市场格局

### 2.1 哼唱转乐器再编曲（最接近）

| 产品 | 平台 | 做什么 | 价格 | 与 humblox 的差距 |
| :--- | :--- | :--- | :--- | :--- |
| Nada（TuneLab） | iOS、macOS 测试版、Android | 实时把哼唱和吹口哨转成音符并触发乐器；锁定调性与音阶；点按卡片加鼓组；多轨叠加；导出 MIDI 与音频 | 免费（4 轨、20 个工程）；Pro 每月 9.99 美元或 99.99 美元买断 | 要先选好调性和音阶，带 MIDI 编辑器，仍是简化版音乐工作站的思路 |
| Dhwanika Studio | 浏览器 | 免费的音乐工作站。Hum to AI 把录音转成钢琴卷帘里的音符，可清理、贴调、量化；128 种通用乐器；混音；导出 MIDI 与 WAV | 免费 | 轨道、钢琴卷帘、混音台一应俱全，仍需要使用者自己做制作决策 |
| Veena | 浏览器 | AI 音乐工作站，AI 制作人生成可编辑的轨道；支持人声转 MIDI；可加载 VST3 与 AU 插件 | 免费版可用；Pro 每月 20 美元 | 偏专业用户，AI 参与度高 |
| Melodyshaper | macOS、Windows | 哼唱转乐器，用传统音高检测；给出 3 个和弦进行供试听；音符自动贴调、对拍；43 种录音乐器 | 免费且开源（MIT） | 最接近的参照，零乐理的交互做得好；但只有桌面版，没有积木式的片段拼接 |
| HUM Studio | 浏览器 | 把哼唱整理成结构化的音乐素材 | 免费 | 公开资料较少 |
| Hum to MIDI | 浏览器 | 抓取单旋律并导出 MIDI，不做编曲 | 免费 | 只解决「转」，不解决「拼」 |
| HumTrack | iOS、Android | 哼唱转 MIDI 的草稿本，带鼓组和编排 | 7 天免费试用，之后每月 3.49 美元起 | 同样需要自己编辑音符 |
| Humming to Music Maker（EveryBit） | Android | 哼唱转乐器并生成伴奏 | 免费，含广告 | 评分 3.0（70 条评价）；用户反馈广告过多、有崩溃、「更像游戏不像工具」 |

### 2.2 AI 一键成曲

| 产品 | 平台 | 做什么 | 价格 |
| :--- | :--- | :--- | :--- |
| Suno | 网页、iOS、Android | 文字或歌词生成整曲 | 免费；8 美元每月起 |
| MELO（北京灵犀深智） | iOS、Android、小程序、网页 | 文字、歌词、哼唱、图片、视频生成整曲；可导出 MIDI 与 12 轨分轨 | 每日免费积分；会员 |
| 音疯（昆仑万维） | 网页 | 歌词或参考音乐生成整曲；可把用户给的旋律片段扩展成完整旋律 | 每日免费 6 首（第三方页面数据）；会员 |
| Musicful、Beatron、Larka AI、SongUp AI 等 | 网页、手机 | 文字或哼唱生成整曲 | 多为免费试用加订阅 |

共同点：门槛最低，但旋律与编曲由 AI 决定，用户能调整的空间小，而且基本是云端付费服务。

### 2.3 实时人声转 MIDI（面向音乐软件用户）

| 产品 | 平台 | 做什么 | 价格 |
| :--- | :--- | :--- | :--- |
| imitone | macOS、Windows | 实时人声转 MIDI，带表情控制 | 29 美元起 |
| Dubler 2（Vochlea） | macOS、Windows | 实时哼唱、口技转 MIDI，用来控制音乐软件 | 99 美元起 |
| MIDI Morph 2 | macOS、Windows | MIDI 编辑与转换工具 | 79 美元起 |
| Sing2Notes（Klangio） | iOS、Android | 人声转乐谱、MIDI、MusicXML | 每月 14.99 美元 |
| ScoreCloud | 网页、Windows、macOS、iOS | 音频转乐谱 | 免费；每月 5.99 美元起 |

共同点：面向已经在用音乐软件的人，需要乐理和软件知识。

### 2.4 零乐理弹唱与作曲

| 产品 | 平台 | 做什么 | 价格 |
| :--- | :--- | :--- | :--- |
| GarageBand | iOS、macOS | 智能乐器；实时循环乐段，像音游一样组装循环 | 免费 |
| 唱鸭 | iOS、Android | 彩色和弦按键弹唱，AI 作曲，可叠加鼓点与和声 | 未核实 |
| Chordwalk | iPad | 宣称无需乐理：选调性后自动生成和弦进行、琶音、节奏型，连接音乐软件演奏 | 未核实 |

### 2.5 空白地带

把四类产品放到三个维度上看：

| 维度 | AI 一键成曲 | 实时人声转 MIDI | 哼唱编曲应用 | 零乐理弹唱 | humblox |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 旋律由用户决定 | 否 | 是 | 是 | 部分 | 是 |
| 零乐理可用 | 是 | 否 | 半 | 是 | 是 |
| 拼接自由度高 | 否 | 是 | 中 | 中 | 是 |
| 本地运行、开源、免费 | 否 | 否 | 个别开源 | 否 | 是 |

## 3. 开源项目

### 3.1 可以直接使用的库

| 用途 | 项目 | Star | 许可证 | 最近更新 | 备注 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 哼唱转音符（核心） | spotify/basic-pitch | 6.1k | Apache-2.0 | 2025-11-13 | Python 版；模型轻量、不限定乐器、能识别弯音；论文发表于 ICASSP 2022 |
| 同上，TypeScript 版 | spotify/basic-pitch-ts，npm 包名 @spotify/basic-pitch | 366 | Apache-2.0 | 仓库 2023-05-23；npm 最后发版 2022-08-05 | 依赖旧版 TensorFlow.js；已被第三方项目证明可在浏览器运行，能否配合现代打包工具要在 M0 验证 |
| 轻量音高检测 | pitchy，npm 4.1.0 | 未查 | MIT | 2024-01-04（npm） | YIN 等算法，零依赖；适合做复核和实时音高线 |
| 乐理计算 | tonaljs/tonal | 4.3k | MIT | 2026-11-29 | 音阶、和弦、移调 |
| 音频框架 | Tonejs/Tone.js | 15.0k | MIT | 2026-11-20 | Web Audio 的调度与合成 |
| 通用乐器音色 | gleitz/midi-js-soundfonts | 796 | MIT（仓库）；音色另有授权，见第 5 节 | 2022-03-09 | FluidR3_GM 等预渲染音色，可按乐器单独加载 |
| 采样乐器播放器 | danigb/smplr，npm 1.3.0 | 333 | MIT（npm 标注） | 2026-11-30 | 在浏览器里加载和播放采样乐器 |
| MIDI 文件读写 | @tonejs/midi，npm 2.0.28 | 未查 | MIT | 2022-02-04（npm） | 导出 MIDI |
| 硬件 MIDI | webmidi，npm 3.3.1 | 未查 | Apache-2.0 | 2026-09-15（npm） | 以后接 MIDI 键盘用 |
| 波形显示 | katspaugh/wavesurfer.js | 10.5k | BSD-3-Clause | 2026-11-24 | 录音波形，可叠加音符 |
| 变速不变调 | signalsmith-stretch，npm 1.3.2 | 605 | MIT | 2025-06-27（npm） | 以后处理原始人声片段时用 |
| 乐谱渲染 | opensheetmusicdisplay | 2.0k | BSD-3-Clause | 2026-11-26 | 以后导出乐谱时用 |
| 推理运行时 | onnxruntime-web，npm 1.31.1 | 未查 | MIT | 2026-10-26（npm） | Basic Pitch 的备选运行方式 |

### 3.2 可以借鉴思路的项目（MIT 或 Apache-2.0）

| 项目 | Star | 许可证 | 最近更新 | 可借鉴之处 |
| :--- | :--- | :--- | :--- | :--- |
| No-Macaroon1670/BackTrack | 0 | MIT | 2026-08-16 | 「哼一段，得到一支乐队」的纯浏览器实现：Basic Pitch 识别音符，YIN 逐个复核，再做调性识别、节拍跟踪、和弦适配，导出 WAV 与 MIDI。转谱流水线可以直接参考 |
| hollowbit-dev/melodyshaper | 8 | MIT | 2026-11-23 | 桌面应用：哼唱转乐器，给出 3 个和弦进行供试听，所有音符自动贴调对拍。零乐理交互的最佳参照 |
| Cohenjikan/MusicMaster（声谱坊） | 84 | Apache-2.0 | 2026-10-17 | 本地一体化工具：人声分离、记谱（CREPE 与 Basic Pitch）、简谱与五线谱互译、修音；会标出不可信的音符 |
| billyblu2000/AccoMontage2 | 170 | MIT | 2023-05-03 | 由旋律生成和弦进行与伴奏的 Python 包 |
| rakuri255/UltraSinger | 566 | MIT | 2026-11-30 | 人声转 MIDI 与歌词对齐 |
| eupston/Deepbeat-beatbox2midi | 29 | MIT | 2019-02-28 | 口技转鼓点，后期功能可参考 |

### 3.3 只能参考、不能复制代码的项目

| 项目 | Star | 许可证 | 最近更新 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| luolianst/tsov | 23 | AGPL-3.0 | 2026-11-30 | 概念上最接近：导入哼唱、转谱、由 AI 助手协助编曲与混音。Python 后端加浏览器界面，Windows 优先，引擎需另行下载（整合包 3.7 GB） |
| surikov/webaudiofont | 990 | GPL-3.0 | 2026-09-04 | 浏览器里的通用乐器音源 |
| gridsound/daw | 1.9k | AGPL-3.0 | 2026-10-31 | 浏览器音乐工作站，开发中 |
| 808StaN/OpenStudio | 76 | GPL-3.0 | 2026-09-08 | 浏览器与桌面音乐工作站 |
| tidalcycles/strudel | 3.0k | AGPL-3.0 | 2025-06-19 | 已归档，迁往 Codeberg |

### 3.4 研究级模型与工具

| 项目 | Star | 许可证 | 最近更新 | 用途 |
| :--- | :--- | :--- | :--- | :--- |
| marl/crepe | 1.4k | MIT | 2024-08-19 | 单音音高检测，精度高；桌面方案的参照 |
| maxrmorrison/torchcrepe | 526 | MIT | 2025-05-16 | CREPE 的 PyTorch 实现 |
| magenta/mt3 | 1.8k | Apache-2.0 | 2026-10-27 | 多任务多轨转谱 |
| mimbres/YourMT3 | 260 | GPL-3.0 | 2024-11-29 | 多轨转谱，注意许可证 |
| Music-and-Culture-Technology-Lab/omnizart | 2.0k | MIT | 2026-05-31 | 人声、鼓、和弦、节拍转谱 |
| librosa/librosa | 9.3k | ISC | 2026-12-01 | Python 音频分析 |
| tensorflow/tfjs | 19.2k | Apache-2.0 | 2026-06-23 | 浏览器端机器学习框架 |
| magenta/magenta | 19.8k | Apache-2.0 | 2026-01-06 | 已归档 |

## 4. 转谱引擎的技术路线对比

| 方案 | 能在哪里运行 | 优势 | 劣势 | 在本项目中的角色 |
| :--- | :--- | :--- | :--- | :--- |
| Basic Pitch，TensorFlow.js 版 | 浏览器 | 模型小；同时给出音高和音符起点；不限定乐器 | 音高只精确到三分之一半音，需要再校正；JS 包久未更新 | 主引擎 |
| YIN，pitchy | 浏览器 | 零依赖、频率精确、可以实时 | 只适合单音；对噪声敏感；不判断音符起点 | 复核每个音符、实时音高线、离线兜底 |
| Basic Pitch，ONNX 模型加 onnxruntime-web | 浏览器 | 绕开旧版 TensorFlow.js 依赖；有 WebGPU 后端可以加速，官方标注为实验性，需要 Chromium 113 以上 | 前后处理要自己写 | M0 的备选方案 |
| Basic Pitch，Rust 移植 AThevon/basic-pitch-rs | 原生，可评估编译成 WASM | 不依赖 Python 与 TensorFlow | 社区项目，成熟度未知 | 备选方案 |
| CREPE，Python | 桌面端 | 单音音高精度高 | 依赖 Python 与 TensorFlow 或 PyTorch | 评测时的精度上限参照 |
| RMVPE，Python | 桌面端 | 人声抗噪能力强，tsov 用它处理哼唱 | 只在 PyTorch 下可用 | 浏览器方案不达标时，桌面方案用它 |

## 5. 许可证与合规要点

1. **依赖白名单：** MIT、Apache-2.0、BSD、ISC。引入任何新依赖之前先看许可证。
2. **AGPL 与 GPL 的项目只读思路，不复制代码。** 包括 tsov、gridsound/daw、strudel、webaudiofont、OpenStudio、YourMT3。
3. **音色包的授权各不相同，要逐个核对。** gleitz 仓库标注 FluidR3_GM 为 CC BY 3.0，可用，需要署名；MusyngKite 与 FatBoy 为 CC BY-SA 3.0，Share-Alike 与 MIT 项目混用有风险，不用。并入之前要核对原始发布条款，并在应用的致谢页列明。
4. **lamejs 是 LGPL-3.0。** 首版只导出 WAV，MP3 导出另行评估。
5. **用于评测的人声数据集只用于测试**，不随应用分发。

## 6. 参考链接

产品与评测：

- Nada 官网：https://tunelab.id/nada
- Nada 评测（2026-09-26 核实）：https://www.itechguides.com/products/nada/
- Nada 在 Google Play：https://www.appbrain.com/app/nada-compose-music-with-voice/com.tunelabs.nada
- Dhwanika Studio 官方介绍：https://dhwanika.com/blog/free-browser-daw-dhwanika-studio
- Dhwanika Hum to AI 说明：https://dhwanika.com/blog/hum-to-ai-melody-to-midi
- Dhwanika Studio 评测（2026-09-26 核实）：https://www.itechguides.com/products/dhwanika-studio/
- Veena（2026-11-16 核实）：https://toolradar.com/tools/veena
- Melodyshaper：https://github.com/hollowbit-dev/melodyshaper
- Humming to Music Maker：https://play.google.com/store/apps/details?id=com.hummingmusic.maker
- 哼唱成曲工具榜单（2026-10 核对）：https://macmyths.com/best/ai-hum-to-song-generators
- MELO 应用介绍：https://sj.qq.com/appdetail/com.lnsee.melo
- 音疯介绍：https://www.lingxizn.cn/products/354.html
- 唱鸭介绍：https://wap.pp.cn/news/1205235.html
- Chordwalk：https://www.chordwalk.com

开源项目：

- spotify/basic-pitch：https://github.com/spotify/basic-pitch
- spotify/basic-pitch-ts：https://github.com/spotify/basic-pitch-ts
- No-Macaroon1670/BackTrack：https://github.com/No-Macaroon1670/BackTrack
- luolianst/tsov：https://github.com/luolianst/tsov
- Cohenjikan/MusicMaster：https://github.com/Cohenjikan/MusicMaster
- Midilace 的基准评测仓库：https://github.com/wshuo19890510/midilace-benchmarks
- gleitz/midi-js-soundfonts：https://github.com/gleitz/midi-js-soundfonts
