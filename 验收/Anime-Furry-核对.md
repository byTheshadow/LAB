# Anime / Furry 模式核对记录（§3.4 第 3 项）

> 核对对象：官方 `modelMode`（Anime / Furry）。问题：**它到底改了请求里的什么**，
> 标签原文与拼接位置在哪，对标签建议影响多大，值不值得进 v1。
> 来源：`_research/chunks/` 生产 bundle。时间：2026-12-10。

---

## 1. 结论

| 问题 | 结论 | 证据 |
|---|---|---|
| 请求字段 | **没有 `mode` 字段**。模式只改正向文本 | 全 chunk 无 `mode:` 进 payload；payload 组装里也没有 mode 相关键 |
| 标签原文 | `fur dataset` | `2b1m1w-t-c6uo.js` @1859：`"fur dataset, "+e` |
| 拼接位置 | **整条正向的最前面**（画师串 / 正文 / 质量词之前） | 同上；官方示例 PNG 的 Comment：`"prompt": "fur dataset, duo, very aesthetic, location, masterpiece, no text, -0.8::feet::, rating:general, very aesthetic, masterpiece, no text"`（`1ijy4lfs3m211.js` @2249635） |
| Anime 模式 | **不加任何标签** | 搜 `anime dataset` 命中 0 |
| 去重 | 已经以 `fur dataset` 或 `background dataset` 开头时**不再加** | @1859 的 `e.startsWith("fur dataset")\|\|e.startsWith("background dataset")` |
| 哪些模型有 | V5 Full / V5 Curated / V5 Full Medium / V4.5 Full / V4.5 Curated / V4 Full / V4 Curated 有（`hasFurryMode:!0`）；V3 / Furry V3 **没有** | 能力表 @438996、@439760、@440654、@441541 等；V3 是独立模型 |
| 对标签建议 | 官方说「changes the tag suggestions and adds a dataset tag to the prompt」 | i18n `modelModeTooltip`（`2jsebfb8x0c0y.js` @201148） |
| 对负向 / 质量词 / 其他参数 | **完全不影响** | @1859 的函数只碰正向字符串；负向与参数表无 mode 分支 |

官方原文（`2b1m1w-t-c6uo.js` @1859，逐字）：

```js
"N",0,function(e,t,r){
  return !(0,n.H)(t).hasFurryMode || r!==n.p.furry || e.startsWith("fur dataset") || e.startsWith("background dataset")
    ? e
    : "fur dataset, "+e
}
```

i18n（`2jsebfb8x0c0y.js` @201148）：

```text
modelModeTooltip:"You are currently using [0] mode.\nThe mode changes the tag suggestions and adds a dataset tag to the prompt. You can click the icon to switch.",
modelModes:{anime:"Anime",furry:"Furry"},
modelModeSwitched:"Model mode switched to [0]."
```

## 2. 进不进 v1

**进**，但只做「真实有行为」的那一半：

- Furry：有真实效果（加 `fur dataset, `），可回查、可复跑，进 v1。
- Anime：没有文本效果，只影响官方的标签建议——我们**没有标签建议**，所以 Anime 在界面上就是「不加标签」。仍然保留这个选项，因为：
  1. 官方界面上两者并列，用户会找；
  2. 提示里写清楚「Anime 不加数据集标签；官方那里还会影响标签建议，我们暂无」——这是如实说明，不是假开关。
- 没有 `hasFurryMode` 的模型（V3 / Furry V3）**不显示**这个控件。

## 3. 落地

| 位置 | 改动 |
|---|---|
| `js/config/models.js` | 7 个模型加 `hasFurryMode`；`MODEL_MODES` / `MODEL_MODE_LABELS` / `FURRY_DATASET_TAG`；`defaultSharedFor().modelMode = 'anime'` |
| `js/api/payload.js` | `applyModelModeTag()`：Furry 且模型有能力、且未以两个 dataset 前缀开头时，前置 `fur dataset, `；在画师串与正文合成之后、质量词之前加入 |
| `js/ui/params.js` | 共用参数「模式」分段（Anime / Furry），仅 `hasFurryMode` 模型显示；下面一行说明当前档实际加不加 |
| `js/main.js` | 换模型时保留模式（新模型不支持则收回 anime）；结果记录存 `modelMode` |
| `js/queue/clone.js` | 复跑从 `promptSubmitted` 是否以 `fur dataset, ` 开头反推模式 |
| `js/config/help.js` | `HELP.modelMode`（ⓘ 解释，含「官方还影响标签建议，我们暂无」） |
| `tests/model-mode.test.mjs` | 9 项：能力位、标签位置、去重、无能力模型、负向不受影响、复跑反推 |

## 4. 复核命令

```powershell
cd F:\github\生图实验室
node _research\probe-bundle.mjs 2b1m1w-t-c6uo.js 'fur dataset' 300 3
node _research\probe-bundle.mjs 2jsebfb8x0c0y.js 'modelModeTooltip' 200 2
node _research\probe-bundle.mjs all 'anime dataset' 100 3
node _research\probe-furry-mode.mjs
```
