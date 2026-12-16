# 局部重绘（Inpaint / Infill）核对

日期：2026-12-16

## 1. 官方文档

- [Inpaint](https://docs.novelai.net/en/image/inpaint/)
- [Image2Image](https://docs.novelai.net/en/image/controltools/)
- [Strength & Noise](https://docs.novelai.net/en/image/strengthnoise/)
- [Effort](https://docs.novelai.net/en/image/effort/)

官方文档确认：Inpaint 用遮罩决定要重绘的区域，未被遮罩的部分保留；Inpainting Strength 只在 V4 及以上模型可用；Focused Inpainting 是另一种需要选区放大约一百万像素的模式，本阶段不接入。

费用方面，公开文档没有给出普通 Inpaint 的固定金额或倍率。本项目只显示“可能消耗 Anlas”，不估算金额；官方只明确写到 Opus 用户的 Focused Inpainting 在大图区域可为零 Image Anlas，这不等同于普通 Inpaint 的免费承诺。

## 2. 官方 bundle 证据

取证来源：`_research/chunks/2b1m1w-t-c6uo.js`、`0bd-9gxz_7p0p.js`、`1ijy4lfs3m211.js`。

| 结论 | 证据 |
|---|---|
| 请求动作 | Inpaint 调用生成链路时传 `{ action: "infill" }` |
| 图片字段 | `parameters.image` 作为独立 multipart `image` 分片 |
| 遮罩字段 | `parameters.mask` 作为独立 multipart `mask` 分片 |
| 遮罩强度 | 官方默认 `inpaintImg2ImgStrength: 1`；非 1 时生成 `img2img: { strength, color_correct: true }` |
| Strength 范围 | 官方控件 `min: .01, max: 1, step: .01` |
| 模型 | 普通模型切换到对应 Inpainting 模型；V5 Curated 的官方映射当前为 `nai-diffusion-4-5-curated-inpainting`，V5 Full / Medium 使用各自的 V5 Inpainting ID |
| 返回 | 沿用 `/ai/generate-image-stream` 的 msgpack 流和现有结果落库链路 |

项目现有 multipart 组装会把 Blob 写入独立字段，并在 JSON 中保留字段名引用；本轮扩展为同时支持 `image` 与 `mask`。

## 3. 第一阶段范围

### 做

- 从已有历史结果打开“局部重绘”；
- 浏览器内 canvas 画笔遮罩，支持画笔大小、清空、反选；
- 显示底图与蓝色遮罩预览；
- 调整 Inpainting Strength，生成一个新的局部重绘批次；
- 原图、原批次、原结果不覆盖，新结果保留 `sourceResultId`、mask Strength 与 `action: "infill"`。

### 暂不做

- 任意本地图片上传；
- Focused Inpainting、选区上下文、自动放大约一百万像素；
- Reference / Vibe / Precise Reference；
- V3 / Furry V3 的 ZIP 生成链路；
- 真实 Key 的实际扣费验证。

## 4. 验收口径

- 请求 JSON 的 `action` 是 `infill`；
- multipart 同时包含 `image` 与 `mask`，两者都不是 JSON 内联二进制；
- Strength 默认 1，改为 0.55 时 JSON 带 `inpaintImg2ImgStrength: 0.55` 与 `img2img.strength: 0.55`；
- mock 拒绝缺 image 或 mask 的 infill 请求；
- 浏览器从已有结果画遮罩、创建批次、生成新结果全链路通过，页面无 JS 报错。
