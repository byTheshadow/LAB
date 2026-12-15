# 图生图（img2img）接口核对

> 目标：先确认 NovelAI 当前官方前端如何发送 Image2Image，再决定本项目的第一步接入范围。
> 本轮先做「从已有结果发起图生图 / 增强」；任意本地图片上传、局部重绘与参考图另行核对。

## 1. 官方资料

- [官方 Image2Image 说明](https://docs.novelai.net/en/image/controltools/)：需要底图；Strength 控制原图构图被改变的程度，Noise 用于增加细节但过高可能产生伪影。
- [官方 Strength & Noise 说明](https://docs.novelai.net/en/image/strengthnoise/)：Strength / Noise 只有在使用图片生成时出现；两者降到最低可得到接近原图的结果。
- [官方图像生成总览](https://docs.novelai.net/en/image/)：Image2Image 与普通文字生图共用生成流程，但 Strength / Noise 只在有底图时生效。

## 2. Bundle 证据（工作区 `_research/chunks/`）

来源是项目已有的官方生产 bundle 取证材料；偏移用 `node _research/probe-bundle.mjs` 复核。

| 结论 | 证据 |
|---|---|
| 生成请求仍走 `/ai/generate-image-stream`，根字段有 `input / model / action / parameters` | `0bd-9gxz_7p0p.js` 的 `eV.requestStream()`，同一段还写入 `stream: "msgpack"` |
| 图生图动作是 `action: "img2img"` | `2b1m1w-t-c6uo.js`：增强与生成变体调用生成函数时传 `{ action: "img2img" }` |
| 底图被放进 multipart 字段 `image`，JSON 的 `parameters.image` 写成字段名引用 | `0bd-9gxz_7p0p.js` `eL()`：`parameters.image` 转为 FormData 的 `image`，请求 JSON 保留引用 |
| 图生图会发送 `strength` 与 `noise` | `0bd-9gxz_7p0p.js`：有 `r.image` 时不删除 `r.strength / r.noise`；无图时反而删除 |
| 官方控件范围 | `1ijy4lfs3m211.js`：strength `min:.01 max:.99 step:.01`；noise `min:0 max:.99 step:.01` |
| 官方默认值 | `2jsebfb8x0c0y.js` 的默认参数：`strength:.7, noise:0` |
| 一次增强默认只发一张 | `2b1m1w-t-c6uo.js`：增强请求设置 `n_samples=1` |

## 3. 费用与安全口径

- 官方资料没有给出本项目可以可靠展示的固定金额或倍率。
- bundle 的流进度估算会按 `img2img` 的 strength 调整步数估计，但这不是可展示的 Anlas 价格。
- UI 只提示「可能消耗 Anlas；是否免费以官方扣费为准」，不显示金额、不推算倍率。
- 图片只在当前请求的 multipart 中发送；本项目不增加服务器、不把图片上传到第三方中转。

## 4. 第一阶段落地范围

- 从结果回查进入「图生图 / 增强」；原结果不改，底图作为新批次的 Blob 保存到 IndexedDB。
- 新批次默认使用 `action: "img2img"`、`n_samples: 1`，用户可编辑 strength / noise 后再手动开始。
- 结果通过现有流式解析、队列互斥、回查、复制与下载链路保存。
- 暂不做：任意本地图片上传、mask / infill、Vibe Transfer、Precise Reference、V3 ZIP 链路。
