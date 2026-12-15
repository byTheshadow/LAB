# 绘境实验室 · PRODUCT.md

> 版本：v0.2（需求收敛稿 + 视觉定名）
> 日期：2026-12-10
> 状态：地基 F0–F4 与第一版视觉已落地
> 产品名：绘境实验室（项目目录仍为 `生图实验室`）
> 一句话：把 NovelAI 的“逐张出图”变成“排好队、点一次、自动跑”，并且把画师串、角色、结果快照都留在本地工作台里。

---

## 1. 目标与非目标

### 目标

1. 一次编排多组 prompt，自动按顺序逐张生成，不再每张手动点击。
2. 画师串独立保存、复用、替换；支持手动输入、从库中选择，随机只是可选项。
3. 角色资料拆成“本体 / 衣柜 / 固定标签”，可组合、可复用，并与画风预设分开。
4. 每张成片都能回查完整提交内容、实际画师串、seed 与参数；可复制为新任务或按快照复跑。
5. 导出一份不含 NovelAI 元数据的清洁副本，不覆盖原图、不丢工作台记录。

### 非目标

- 不做云端账号体系、不做多人共享、不做服务端保存 Key。
- 不绕过 NovelAI 的登录、订阅或额度。
- 不在 v1 接入局部重绘 / 增强 / 放大；先核对接口与费用。
- 不把单张成片当成“画风定论”；分析页只呈现本次对比。

---

## 2. 核心流程

```text
建立批次
  → 添加 1–10 组 prompt
  → 每组设置次数、负向、画师串、角色
  → 整批共用模型 / 尺寸 / 步数 / scale / 采样器 / 质量 / UC
  → 预览：总张数、请求数、画师串分配、seed
  → 点击开始（首次需确认自动队列风险）
  → 自动逐张发送：1 个在途，完成后等待 1–3s（或 1–5s 随机）
  → 每张落库：图片 + 实际画师串 + 提交 prompt + seed + 参数
  → 暂停 / 停止 / 重试失败项
  → 回查、复跑、导出
```

---

## 3. 对象模型

```text
Batch
  id, name, createdAt, status
  shared: model, width, height, steps, scale, sampler,
          qualityPresetId, ucPresetId, seedMode, intervalMode,
          samplesPerRequest (1–4), modelMode (anime | furry)
  groups: Group[]  (<= 10)
  tasks: Task[]    (总结果图 <= 30 = Σ 组次数 × samplesPerRequest)

Group
  id, prompt, negative, count (1–10)
  artistMode: none | manual | library | random
  artistText?, artistIds[]
  characterSlots: CharacterSlot[] (v1 UI 最多 4 个)
  stylePresetId?

Task（一张图 = 一次请求）
  id, groupId, index
  status: queued | sending | waiting | done | failed | unknown | canceled
  seed, artistText, promptRaw, promptSubmitted, negative
  paramsSnapshot, correlationId?, resultId?, error?

Result
  id, blob, width, height, mime
  seed, model, artistText, artistSource
  promptRaw, promptSubmitted, negative
  params, quality/uc, createdAt, batchId, groupId
  cleanExport?: boolean

ArtistString
  id, name, text, notes?, tags?, createdAt, lastUsedAt, useCount

Character
  id, name, bodyTags[], defaultNegative?, notes?

Wardrobe
  id, name, tags[], notes?

TagFragment
  id, name, tags[], notes?

StylePreset
  id, name, artistIds[], quality/uc?, paramsOverrides?
```

### 存储

- `localStorage`：偏好、是否记住 Key、首次自动队列确认。
- `sessionStorage`：不记住 Key 时的临时 Key。
- IndexedDB：画师串库、角色库、批次、任务、结果图片。
- 历史按总大小 + 条数双上限淘汰；原图与清洁副本分开存。

---

## 4. 批量队列

### 4.1 容量

| 项 | 规则 |
|---|---|
| 组数 | 最多 10 组 |
| 每组次数 | 1–10（= 请求数） |
| 每次请求张数 | 1–4（官方 `n_samples`；默认 1） |
| 整批总张数 | **结果图**硬上限 30：`Σ 组次数 × 每次请求张数 ≤ 30` |
| 并发 | 始终 1 个生成请求在途 |
| 任务粒度 | 一个 Task = 一次请求 = 1–N 张结果图；每张图单独一条 Result（记 `sampIx`） |

启动前显示：`X 组 / Y 个请求 × N 张 = Z 张`。超过 30 张不允许启动。
「每次请求张数」越多越占生成额度；Opus 免费额度用完或非 Opus 时可能消耗 Anlas——
**只给资格提示，不显示金额、不做估算**（见 §9）。

### 4.2 自动推进

- 点击「开始」后进入自动状态；同一时间只发一张。
- 收到结果、写入 IndexedDB 后，等待间隔再发下一张。
- 间隔模式：
  - 固定：默认 2s，可选 1 / 2 / 3s。
  - 随机：1–5s 之间随机。
- 界面显示「AUTO · 3/12 · 下一张 2s」，可「立即发送」跳过等待。
- 暂停：当前这张完成后停，不再发下一张。
- 停止：中止当前请求 + 清空未发送；当前这张标记 `unknown`。
- 完成 / 停止后，右栏按钮变为「再跑一批」：把当前组与参数复制成新批次并开始，旧批次与旧结果保留。
- 批次可删除：只删批次与任务记录，已生成的结果图留在结果历史里。
- 普通回车保留换行；`Ctrl/Cmd + Enter` 开始或继续。

### 4.3 失败策略

| 情况 | 行为 |
|---|---|
| 401 / 402 / 403 | 立即停整批，提示换 Key / 订阅 / 额度 |
| 429 | 暂停，显示等待；不自动重试；用户点「继续」才恢复 |
| 400 | 当前项标记失败，停整批 |
| 500 / 网络中断 / 超时 / 主动停止 | 标记 `unknown`，停整批；不自动重发 |
| 已知失败项 | 可「只重试失败项」 |
| `unknown` | 不参与批量重试；单独重试需确认“可能重复扣费” |

### 4.4 刷新与恢复

- 队列持久化；刷新后恢复为 `paused`，**不自动续跑**。
- 原来 `sending` 的项标记 `unknown`，等待用户处理。
- 运行中修改批次设置不影响已生成的任务；要改就新建批次。

### 4.5 风险确认

官方图像 API 说明把 `scripts / loops / batch jobs / scheduled runs` 列为不允许，并要求 `every individual generation should be initiated by human action`。自动队列在字面上属于它想限制的模式；1–3s 间隔不改变这个性质。

产品处理：

- 首次启动自动队列时弹一次明确确认，勾选后记住。
- 自动状态全程可见，随时可暂停/停止。
- 保留「手动推进」模式：每张由用户点击/按键触发。
- 不把自动队列包装成“官方允许”；账号风险由使用者承担。

---

## 5. 画师串

### 5.1 画师串库

- 独立入口：`Library → 画师串`。
- 每条：名称、正文、备注/标签、使用次数、最近使用时间。
- 支持新增、编辑、复制、删除、搜索。
- 批次/组内可直接输入临时画师串，也可从库中选择一条或多条。
- v1.5 支持 JSON 导入/导出（2026-12-15 已完成：四类库通用，库页导出 / 导入，按 id 与内容去重，不覆盖已有条目）。

### 5.2 每组模式

| 模式 | 行为 |
|---|---|
| `none` | 不加画师串；默认模式。画师标签可以直接写进正向提示词 |
| `manual` | 用户直接输入一条独立画师串 |
| `library` | 从库中选一条或多条；多条默认轮换 |
| `random` | 可选；从勾选的库条目中抽；启动前预抽，可预览 |

- 画师串只作为前缀插入，不改正文、不改负向。
- 每张记录实际 `artistText` 与来源（manual / 第几条 / 随机）。
- 复跑默认使用当时快照，不重新抽签。
- 随机二级（从标签拼串）v1.5 再做。

### 5.3 画师串分析（v1 只读，v1.5 A/B）

- 解析：顶层逗号切分、`{}` / `[]` 的 1.05 倍率（`{}` 增大、`[]` 减小，方向以官方 bundle 的标签解析器为准）、`1.5::...::` 数值权重、负数权重。
- 展示：标签顺序、权重、重复项（归一化后比较）。
- A/B：同一正文 / 模型 / seed，两组画师串，各一次人工触发；并排展示，注明单张结果不能当风格定论。

---

## 6. 角色库

### 6.1 拆分

- `Character`：角色本体（发色、瞳色、体型、特征等）。
- `Wardrobe`：衣柜/服装。
- `TagFragment`：可插入的固定标签（表情、动作、构图、道具等）。
- `StylePreset`：画风预设（画师串、质量/UC、参数覆盖），与角色资料分开。

### 6.2 组合

- 每个角色槽位选择：`Character` + `Wardrobe` + `TagFragment[]`。
- 组合顺序：本体 → 衣柜 → 固定标签；发送前可预览。
- v1 数据模型支持多角色；UI 先开放最多 4 个槽位。
- V4/V4.5/V5 走 `characterPrompts`；V3 回退为 base prompt 拼接。

### 6.3 记录

- Result 保存组合后的最终 `promptSubmitted`，以及角色/衣柜/标签的快照 id 与文本。
- 角色库改动不回写历史结果。

---

## 7. 回查与复跑

- 点开任意成片，显示：
  - 正文（用户输入的 `promptRaw`）
  - 实际画师串（`artistText`）
  - 完整提交 prompt（`promptSubmitted`，含质量词/UC）
  - 负向、seed、模型、尺寸、步数、scale、采样器、质量/UC
  - 批次 / 组 / 任务 id、时间
- 操作：
  - 复制成新任务（不覆盖原图）
  - 按快照复跑（画师串、seed、参数默认锁定）
  - 下载原图 / 清洁副本
  - 删除（只删本地记录）

---

## 8. 图像操作与清洁导出

### 8.1 候选（v2，先核对再开）

| 功能 | 接口现状 | 备注 |
|---|---|---|
| 局部重绘 | `action: "infill"` + `*-inpainting` 模型 + `image`/`mask` + `inpaintImg2ImgStrength` | mask 语义、费用、画布交互需实测 |
| 增强 | `action: "img2img"` + `strength`/`noise`，可带放大 | 参数映射与费用需核对 |
| 放大 | `POST /ai/upscale`，V5 系 4×，`image`/`model`/`declared_blur_sigma` | 社区实测 V3/V4/V4.5 被拒；402 可能存在 |
| 图生图 | `action: "img2img"` + 图片输入 + `strength`/`noise` | 与增强共用大部分链路；需实测 |
| 参考图 | reference / director 字段、参考图张数与强度 | 字段名、张数限制与费用需实测 |
| 模型导入 / 从图片导入参数 | 解析 PNG 文本块里的 metadata JSON，恢复 model / prompt / 参数 | 与 PNG 查看器共用解析层；不覆盖当前批次 |

未实测前，入口显示“实验室/需实测”，不写成“已支持”。

### 8.2 清洁导出

- 目标：导出一份不含 NovelAI 元数据的副本，不覆盖原图、不删工作台记录。
- 元数据两层：
  1. PNG 文本块：`tEXt` / `zTXt` / `iTXt` / `eXIf`。
  2. alpha 通道 LSB 的 stealth 元数据（`stealth_pngcomp`）。
- v1：去 PNG 文本块，保留像素；默认开关关闭。
- v1.5：**alpha LSB 清理（已实现，2026-12-11）**：透明图不能直接拉满 alpha，需保留透明通道并接受 1/255 精度变化。
  实现上不清零、也不是整图重编码，而是**按「值想表达什么」归一化**——alpha ≥254 一律 255（保持不透明），
  其余清最低位；两种走向都让那 128 bit 变成全 0 或全 1，水印必然失效。做成与「清洁副本」分开的**「深度清洁」**
  按钮（有损，默认不做），文件名 `nai-<seed>_deepclean.png`。
- 导出文件名带 `_clean` 后缀，原图仍在。

### 8.3 PNG 信息查看、批量下载与参数提示

- **PNG 查看器**：工作台内可上传 / 拖拽 PNG，本地只读解析 `tEXt` / `zTXt` / `iTXt`（必要时 `eXIf`），展示 Comment JSON 里的 prompt、负向、model、seed、尺寸、steps、scale、sampler、quality、uc；**不上传服务器**。可与「从图片导入参数」联动。**状态：已实现（查看器）；「从图片导入参数」未做。**
- **批量下载**：结果历史支持一次下载多张；范围明确为「当前批次 / 全部历史」。
  - 两种形式：**ZIP 打包**（store-only，自算 CRC32、UTF-8 文件名；不引第三方依赖；100 张 / 250 MB 上限）或 **逐张下载**（每张单独存成图片，不打 ZIP）。
  - 可切换「原图 / 清洁副本」；单张命名沿用 `nai-<seed>.png` / `nai-<seed>_clean.png`；不覆盖原图。
  - **状态：两种形式都已实现（2026-12-10）。**
- **参数旁提示**：关键参数（模型、质量 / UC、steps、scale、sampler、seed、透明、间隔）旁给 `title` 或 ⓘ 说明；文案只写事实，**不编费用数字**。

---

## 9. 首版范围

### v1

- 自动队列（30 张上限、2s / 随机 1–5s、400 停批、429 暂停、unknown 停批）
- 画师串库（手动输入、库选择、可选随机、快照）
- 角色库（本体/衣柜/固定标签，最多 4 槽位）
- 结果回查 / 复制为新任务 / 快照复跑
- 画师串只读解析（顺序、权重、重复）
- 清洁导出（PNG 文本块）
- V5 Effort（High / Medium，Medium 按官方 fixedSettings 锁步数/采样器/UC）
- Anime / Furry 模式（Furry 给正向最前面加 `fur dataset, `；Anime 不加；仅 `hasFurryMode` 模型）
- 一次请求 1–4 张（`n_samples`；整批结果图仍 ≤30；只给额度/Anlas 资格提示）
- 参数旁 ⓘ 解释（悬停 / 键盘 / 触摸均可打开）
- Prompt Guidance Rescale（`cfg_rescale`，0–1 / 默认 0；V5 Medium 不支持，该档不发送此字段）
- 费用资格提示（只写资格：Opus 额度内 / 可能消耗 Anlas；不显示金额、不做估算）
- 批量下载（ZIP；当前批次 / 全部历史 × 原图 / 清洁副本）
- NovelAI PNG 查看器（站内拖拽解析，纯本地不上传）
- 手动推进模式作为替代

### v1.5

- 画师串二级随机（标签拼串）
- A/B 对比
- 库导入/导出（画师串 / 角色 / 衣柜 / 固定标签；**已完成**，见 §5.1）
- alpha LSB 清理（**已完成**，见 §8.2）
- 批量下载（ZIP / 原格式 / 清洁版）
- NovelAI PNG 查看器（上传查参数）
- 参数旁提示
- 费用资格提示（只写资格，不写数字）

### v2

- 局部重绘、增强、放大、图生图、参考图、模型导入（逐项实测后）

---

## 10. 验收标准

1. 建 3 组：A×3、B×2、C×1，启动前显示 `3 组 / 6 张 / 6 次请求`。
2. 启动后同一时间只有 1 个请求；每张完成后等待 2s（或 1–5s 随机）再发下一张。
3. 暂停在当前张完成后生效；停止会中止当前张并清空未发送。
4. 401/402/403 立即停；429 暂停；400 停批；500/网络中断标记 `unknown` 并停。
5. 刷新页面后队列恢复为暂停，原 `sending` 项为 `unknown`，不自动续跑。
6. 画师串库可新增/编辑/删除/搜索；组内手动输入和库选择都能用；每张记录实际串。
7. 角色库可选本体/衣柜/固定标签，组合结果可预览；结果保存最终 prompt。
8. 回查能看到原始/实际/提交三份文本、seed、模型、参数；复跑使用快照。
9. 清洁导出生成新文件，原图与工作台记录不变。
10. 超过 30 张（结果图，含每次请求张数）无法启动；超过 10 组无法添加。
11. 「每次请求张数」1–4 可选；改成 >1 时界面给出额度/Anlas 资格提示，不显示金额。

---

## 11. 待验证

- 自动队列的实际账号风险与官方判定。
- V5 / 高分辨率 / 重试的 Anlas 扣费规则；在可靠前不显示数字预估。
- Inpaint 的 mask 颜色语义与费用。
- Enhance 的 API 参数映射与费用。
- Upscale 的模型限制、返回格式与费用。
- alpha LSB 清理对透明图的影响。
- 角色库多角色在 V4 / V5 下的实际构图稳定性。

---

## 12. 待定

1. 自动队列的首次确认文案与频率（只一次 / 每批一次）。
2. 角色库 v1 的 UI 槽位上限（4 个是否够）。
3. 分析页 A/B 是否提前到 v1。
4. 清洁导出默认开关：已按「默认关闭」实现——普通下载保留元数据，只有结果回查里的「导出清洁副本」才生成去文本块的新文件。
