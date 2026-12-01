# humblox · 哼拼

> 哼一段旋律，它变成乐器；像拼积木一样，把几段旋律拼成一首歌。
> 不需要懂乐理。

**English:** hum a melody and hear it on an instrument, then stitch clips together like building blocks to make a song. No music theory required.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Status: planning](https://img.shields.io/badge/status-planning-orange.svg)](docs/PLAN.md)

## 这是什么

humblox 是给「脑子里有旋律、但没学过乐理也不会乐器」的人做的音乐创作工具。它只做三件事：

1. **哼**：对着麦克风哼一段旋律。
2. **听**：几秒后，它变成钢琴、吉他或弦乐的声音。
3. **拼**：把几段片段拖到拼歌板上，叠上鼓点和伴奏，拼成一首完整的歌。

旋律永远是使用者自己的。调性、节拍、和弦、和声由程序在后台处理，使用者只需要用耳朵判断「好不好听」。

## 为什么做

类似的产品已经有不少：Nada、Dhwanika Studio、Melodyshaper，以及各种「一键 AI 成曲」。但它们要么要求先选「调性和音阶」，要么要对着钢琴卷帘操作，对零乐理的人仍然是门槛；AI 成曲则把旋律的决定权交给了机器。

humblox 的目标只有一句话：**默认界面上不出现任何乐理概念，并且随便拼都不会难听。**

同类产品与可用开源项目的对比见[调研报告](docs/RESEARCH.md)。

## 计划路线

| 里程碑 | 目标 | 状态 |
| :--- | :--- | :--- |
| M0 | 技术验证：浏览器里哼唱转音符的准确率与速度 | 未开始 |
| M1 | 魔法瞬间：哼一段，听到钢琴版 | 未开始 |
| M2 | 积木拼接：乐器、片段、拼歌板、导出 | 未开始 |
| M3 | 乐理隐身：自动找调、对拍、跨片段贴合 | 未开始 |
| M4 | 一键伴奏：和弦、低音、鼓点、风格 | 未开始 |
| M5 | 创造力：变奏、保留原声、离线、双语 | 未开始 |
| M6 | 发布与社区 | 未开始 |

每个里程碑的交付物与验收标准见[开发计划](docs/PLAN.md)。

## 当前状态

立项阶段。仓库目前只有调研报告和开发计划，代码尚未开始。

## 文档

- [调研报告](docs/RESEARCH.md)：同类产品、可用的开源项目、技术路线与许可证要点
- [开发计划](docs/PLAN.md)：产品定位、设计原则、技术方案、里程碑与验收标准

## 许可证

[MIT](LICENSE)
