# NovelAI 绘图前端 · 调研报告

> 调研时间：2026-12-09
> 范围：NovelAI 图像生成 API 的官方资料、生产协议、浏览器可行性、模型/参数/计费边界，以及纯静态前端的架构判断。
> 结论先行：**可以做一个零后端的纯静态网页**。浏览器直连 `image.novelai.net` 的 CORS 已实测开放；请求要用官方前端同款的 **multipart/form-data + MessagePack 流**；质量词和负面预设必须由前端自己拼进 prompt，不能只传 `qualityPresetId`。

---

## 0. 证据等级

| 等级 | 来源 | 用途 |
|---|---|---|
| A · 官方 | `image.novelai.net/docs` 的 OpenAPI、`docs.novelai.net` 的模型/质量词/UC/订阅/FAQ 文档 | 端点、模型 ID、预设文本、额度规则 |
| B · 官方生产包 | `novelai.net` 当前 Turbopack bundle（2026-12-09 抓取） | 真实请求格式、字段拼装、流解析、默认参数 |
| C · 社区生产实现 | NovelAI-Image-MCP、NekoAI-API/JS、Auto-NovelAI-Refactor、Nai2API | 交叉验证、计费公式、429 行为 |
| D · 本机实测 | 对 `image.novelai.net` 的 OPTIONS/POST（伪 token） | CORS、允许的请求头、multipart 可达性 |

官方文档本身**没有**公开 V4/V5 的请求体细节；B 是本报告里最关键的证据。所有 B/C 结论都应按“可能随官方前端更新而变化”对待，实现时要留降级路径。

---

## 1. 官方 API 表面

### 1.1 入口

| 角色 | Host | 路径 |
|---|---|---|
| 图像生成（V4/V4.5/V5） | `https://image.novelai.net` | `POST /ai/generate-image-stream` |
| 图像生成（V3/Furry V3） | `https://image.novelai.net` | `POST /ai/generate-image` |
| 账号/订阅/额度 | `https://image.novelai.net` | `GET /user/subscription`、`GET /user/data` |
| 持久令牌 | `https://image.novelai.net` | `POST /user/create-persistent-token`（需要 JWT，不是 pst） |

官方 OpenAPI：<https://image.novelai.net/docs/index.html>（`/docs/doc.json`）。

### 1.2 鉴权

```http
Authorization: Bearer pst-xxxxxxxx...
```

- 用户在官网 `Account → Get Persistent API Token` 生成，前缀 `pst-`。
- 官方说明：第三方应用应让**每个用户提供自己的 Persistent API Token**，不应在服务端明文保存。
- 官方只支持 `novelai.net` 这个前端；第三方接口是 best-effort，不提供支持。

### 1.3 合规边界（ToS 9.1.6）

- **每一次生成必须由人触发**。脚本循环、批量任务、定时任务都不允许。
- 我们的 UI 是“点一次生成一张/一组”，符合这一条；不要做“自动连抽”“后台队列刷图”。
- 用 Anlas 的生成可以绕过部分并发限制，但不能绕过“人工触发”。

---

## 2. 浏览器可行性：CORS 实测

对三个端点都做了预检 + 真实 POST（`Origin: http://localhost:5173`，伪 token）：

```http
OPTIONS /ai/generate-image-stream
Access-Control-Allow-Origin: *
Access-Control-Allow-Headers: Authorization, Content-Type, X-Correlation-Id, X-Initiated-At
Access-Control-Allow-Methods: POST
Access-Control-Max-Age: 300
```

```http
POST /ai/generate-image-stream   (multipart/form-data)
HTTP 401
Access-Control-Allow-Origin: *
Content-Type: application/json
{"statusCode":401,"message":"Unauthorized"}
```

`/ai/generate-image`、`/user/subscription` 同样返回 `Access-Control-Allow-Origin: *`。

**结论：**

1. 不需要后端代理，纯静态站可以直接从浏览器请求。
2. `Authorization`、`X-Correlation-Id`、`X-Initiated-At` 都在允许头里，官方前端的请求头可以原样复刻。
3. `multipart/form-data` 也被接受（401 而不是 400），说明官方同款格式在浏览器里可行。
4. 唯一不可控的是 Cloudflare 对个别网络/地区的 WAF 挑战；正常浏览器环境应可通过。保留“自定义 API 基地址”作为逃生口即可。

---

## 3. 生产请求协议（官方 bundle 逆向 + 社区交叉验证）

### 3.1 请求形态

官方前端默认不是发 JSON，而是：

```js
const fd = new FormData();
fd.append('request', new Blob([JSON.stringify(payload)], { type: 'application/json' }));
fetch('https://image.novelai.net/ai/generate-image-stream', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'x-correlation-id': correlationId, // 6 位字母数字
    'x-initiated-at': new Date().toISOString(),
  },
  body: fd,
});
```

- **不要手写 `Content-Type`**，让浏览器生成 multipart boundary。
- 请求头只放 `Authorization`、`x-correlation-id`、`x-initiated-at`；官方没有显式 `Accept`。
- `cache: 'no-store'`、`mode: 'cors'`。

根对象：

```json
{
  "input": "最终正向 prompt（含质量后缀）",
  "model": "nai-diffusion-5-full",
  "action": "generate",
  "parameters": { "...": "..." },
  "use_new_shared_trial": true
}
```

> 免费试用（Paper）还会带 `recaptcha_token`，本工具不支持免费试用；有订阅的 `pst-` 不需要。

### 3.2 响应：MessagePack 帧流

`/ai/generate-image-stream` 返回的是连续二进制帧，不是 SSE：

```
[4 字节大端无符号长度 N][N 字节 MessagePack 对象] [4 字节长度][...] ...
```

每个对象是一个 map：

| 字段 | 类型 | 含义 |
|---|---|---|
| `event_type` | string | `intermediate` / `final` / `error` / `retry` |
| `image` | bin | 中间帧是 JPEG 预览；`final` 是最终 PNG/WebP 字节 |
| `samp_ix` | int | 第几张图（0 起） |
| `step_ix` | int | 当前步数（中间帧） |
| `gen_id` | string | 生成 ID |
| `sigma` | float | 当前 sigma |
| `code` / `message` | int/string | `error` 事件 |

`n_samples > 1` 时，每个样本各自有 `final`，用 `samp_ix` 区分。收到 `error` 立即失败；流结束仍缺 `final` 也要报错。

**实现要点：**

- `ReadableStream` 累加 buffer，循环读 4 字节长度，够长才切帧。
- 只实现 MessagePack 子集即可：map / array / str / bin / 正负 fixint / uint/int 8-64 / float32/64 / bool / nil。约 200 行，无依赖。
- 中间帧是 JPEG，用 `createImageBitmap` + canvas 节流显示（~5fps）；不要每帧都 `img.src =`。
- `final` 字节先嗅探 PNG/WebP 魔数，再决定 MIME 和扩展名。

### 3.3 V3 / Furry V3

- 端点：`POST /ai/generate-image`（不是 stream）。
- 成功：HTTP 201，`application/zip`，内含 `image_0.png`（或 webp）。
- 浏览器解 ZIP：读中央目录，`DecompressionStream('deflate-raw')` 解 method 8；method 0 直接切片。约 100 行，无依赖。
- 若只做 V4+，可以先不做 ZIP；但“完整 txt2img”建议保留 V3。

### 3.4 错误

非 2xx 时 body 是 JSON：

```json
{"statusCode": 400, "message": "...", "details": { }}
```

| HTTP | 含义 | UI 文案方向 |
|---|---|---|
| 400 | 参数校验失败 | 指出哪个参数越界；展示 message |
| 401 | token 错误/失效 | 重新输入 Key |
| 402 | 订阅/Anlas 不足 | 提示订阅或点数；显示余额 |
| 409 | 冲突 | 重试 |
| 429 | 并发/频率限制 | 等约 15 秒；不要自动重试 |
| 500 | 上游错误 | 展示 correlation id |

**并发**：同一账号同时只能有 1 个生成；第二个请求会 429（社区实测约 15 秒）。UI 必须在生成中禁用按钮，不要自动并发。

---

## 4. 质量词与负面预设：必须前端拼

这是最容易做错的一点。官方前端在发请求前，会把预设文本拼进 prompt / negative prompt，然后同时写入两处：

- `input` 和 `parameters.v4_prompt.caption.base_caption` 必须相同（拼好的正向）。
- `parameters.negative_prompt` 和 `parameters.v4_negative_prompt.caption.base_caption` 必须相同（拼好的负向）。

只传 `qualityPresetId` / `ucPresetId` 而不拼文本，会得到“没有质量词、没有官方 UC”的图。

### 4.1 质量后缀（Quality）

追加到正向 prompt 末尾；V4+ 有 `Text:` 块时放在第一个 `Text:` 之前。透明背景时顺序是：

```
base prompt, transparent background, <quality suffix>
```

| 模型 | standard | light |
|---|---|---|
| V5 Full / Curated | `very aesthetic, masterpiece, no text` | `very aesthetic, amazing quality, no text` |
| V4.5 Full | `very aesthetic, masterpiece, no text` | — |
| V4.5 Curated | `very aesthetic, masterpiece, no text, -0.8::feet::, rating:general` | — |
| V4 Full | `no text, best quality, very aesthetic, absurdres` | — |
| V4 Curated | `rating:general, best quality, very aesthetic, absurdres` | — |
| V3 | `best quality, amazing quality, very aesthetic, absurdres` | — |
| Furry V3 | `{best quality}, {amazing quality}` | — |

> 注：官方文档的 V4.5 / V4 Curated 质量词与当前生产 bundle 有细微差异（是否带 `location` 前缀、`amazing quality` 还是 `best quality`）。上表按 2026-12 的生产 bundle 记录。实现时把这些字符串集中成一张常量表并注明来源，后续以真实出图为准；这些差异不影响请求结构。

### 4.2 负面预设（UC）

拼装规则（官方 bundle 的 `to()`）：

```
uc = UC前缀 + ", " + 用户负向
若模型是 Full 系（非 Curated/custom）
  且 UC 非 none
  且 正向 prompt 不含 "nsfw"（不区分大小写）
  → uc = "nsfw, " + uc
```

- `none` 时不加任何前缀。
- `Curated` 模型不加 `nsfw` 前缀（V4 Curated、V4.5 Curated、V5 Curated、custom）。
- 角色自己的 `uc` 只进该角色的 `v4_negative_prompt.caption.char_captions`，不参与整图 UC 前缀。

V5 官方 UC 文本（V5 Full 与 V5 Curated 相同）：

```text
heavy:
lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page

light:
lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::

furryFocus:
{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic

humanFocus:
lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy
```

> V4/V4.5/V3 的 UC 文本见官方 Undesired Content 页；实现时建议内置为常量表，而不是让用户自己粘贴。

### 4.3 透明背景（V5）

- 只对 V5 两个模型开放。
- 勾选时：正向加 `transparent background`（在质量后缀之前），并发送 `tag_hint_transparent_background: true`。
- `straight_alpha` 是 V5 固定字段，无论是否勾选透明都发送 `true`。

---

## 5. 模型与能力表

| 展示名 | API ID | 流式 | 角色上限 | 定位 | 质量档 | UC 档 |
|---|---|---|---|---|---|---|
| V5 Full | `nai-diffusion-5-full` | 是 | 22（官方页面；bundle 上限 32） | 自由坐标 | standard/light/none | heavy/light/furryFocus/humanFocus/none |
| V5 Curated | `nai-diffusion-5-curated` | 是 | 22 | 自由坐标 | 同上 | 同上 |
| V5 Full Medium | `nai-diffusion-5-full-medium` | 是 | 22 | 省额度，固定 14 步 | 同上 | 同上 |
| V4.5 Full | `nai-diffusion-4-5-full` | 是 | 6 | 5×5 网格 | standard/none | heavy/light/furryFocus/humanFocus/none |
| V4.5 Curated | `nai-diffusion-4-5-curated` | 是 | 6 | 5×5 网格 | standard/none | heavy/light/humanFocus/none |
| V4 Full | `nai-diffusion-4-full` | 是 | 6 | 5×5 网格 | standard/none | heavy/light/none |
| V4 Curated | `nai-diffusion-4-curated-preview` | 是 | 6 | 5×5 网格 | standard/none | heavy/light/none |
| V3 | `nai-diffusion-3` | 否（ZIP） | — | — | standard/none | heavy/light/humanFocus/none |
| Furry V3 | `nai-diffusion-furry-3` | 否（ZIP） | — | — | standard/none | heavy/light/none |

### 5.1 默认参数（官方 bundle，2026-12）

| 模型 | 尺寸 | scale | steps | sampler | noise_schedule |
|---|---|---|---|---|---|
| V5 系 | 832×1216 | 7 | 23 | `k_euler_ancestral` | 不发送（固定 karras） |
| V4.5 系 | 832×1216 | 5 | 23 | `k_euler_ancestral` | `karras` |
| V4 系 | 832×1216 | 5.5 | 23 | `k_euler_ancestral` | `karras` |
| V3 | 832×1216 | 5 | 23 | `k_euler_ancestral` | `karras` |
| Furry V3 | 832×1216 | 6.2 | 23 | `k_euler_ancestral` | `karras` |

### 5.2 参数版本

官方当前对所有模型都发 `params_version: 4`（社区旧资料里的 3 已过时）。V5 的 `params_version` 也接受 3/4，但统一发 4。

### 5.3 采样器

官方枚举：`k_euler`、`k_euler_ancestral`、`k_dpmpp_2s_ancestral`、`k_dpmpp_2m`、`k_dpmpp_sde`、`k_dpmpp_2m_sde`、`k_dpmpp_3m_sde`、`ddim_v3`、`k_dpm_2`、`k_dpm_2_ancestral`、`k_dpm_adaptive`、`k_dpm_fast`、`plms`、`ddim`、`k_lms`、`nai_smea`、`nai_smea_dyn`。

- V5 建议只暴露官方页面列的 7 个：`k_euler`、`k_euler_ancestral`、`k_dpmpp_2s_ancestral`、`k_dpmpp_2m`、`k_dpmpp_sde`、`k_dpmpp_2m_sde`、`ddim_v3`。
- V4/V4.5 可加 `k_dpmpp_3m_sde`。
- V3 可暴露 SMEA / SMEA DYN（发送对应 sampler，或 `sm`/`sm_dyn` 开关）。

### 5.4 其它参数边界

| 参数 | 建议范围 | 说明 |
|---|---|---|
| `width` / `height` | 64 的倍数 | 常用预设：832×1216、1216×832、1024×1024、512×768、768×512、640×640、1024×1536、1536×1024、1472×1472、1088×1920、1920×1088 |
| `steps` | 1–50（默认 23/28） | Opus 免费要求 ≤28 |
| `scale` | 1–10 | V5 默认 7；V4.5 默认 5；官方推荐 5–6 |
| `seed` | 0–4294967295 | 前端自己随机，才能显示真实种子 |
| `n_samples` | 1–4 | Opus 免费要求 1 |
| `input` | ≤ 40000 字符 | 超长会被拒绝 |
| 像素总量 | 建议 ≤ 4MP | 超过 1024×1024 通常消耗 Anlas |

---

## 6. V4+ 结构化 prompt

V4/V4.5/V5 请求里必须带：

```json
{
  "characterPrompts": [
    {
      "prompt": "girl, red hair",
      "uc": "bad hands",
      "center": { "x": 0.3, "y": 0.5 },
      "enabled": true
    }
  ],
  "v4_prompt": {
    "caption": {
      "base_caption": "拼好的正向 prompt",
      "char_captions": [
        { "char_caption": "girl, red hair", "centers": [{ "x": 0.3, "y": 0.5 }] }
      ]
    },
    "use_coords": true,
    "use_order": true
  },
  "v4_negative_prompt": {
    "caption": {
      "base_caption": "拼好的负向",
      "char_captions": [
        { "char_caption": "bad hands", "centers": [{ "x": 0.3, "y": 0.5 }] }
      ]
    },
    "legacy_uc": false
  }
}
```

- `char_captions` 的 `centers` 与 `characterPrompts[].center` 必须一致。
- V4/V4.5 坐标是 5×5 网格：A–E / 1–5 → `0.1 / 0.3 / 0.5 / 0.7 / 0.9`。
- V5 支持 0–1 自由浮点坐标；UI 可以给“网格 + 自由拖拽”两种。
- `use_coords`：用户选择“自定义位置”时为 true；全部 AI 选择时为 false。
- `use_order` 固定 true。
- `legacy_uc`：V4 为 true，V4.5/V5 为 false（官方能力表）。
- 没有角色时也发送空数组/空 `char_captions`，不要省略整个结构。

---

## 7. 账号、订阅、额度

`GET /user/subscription`（Bearer pst）：

```json
{
  "tier": 3,
  "active": true,
  "expiresAt": 1790674321,
  "accountType": 0,
  "perks": {
    "maxPriorityActions": 10000,
    "startPriority": 10,
    "contextTokens": 28672,
    "unlimitedMaxPriority": true
  },
  "trainingStepsLeft": { "fixedTrainingStepsLeft": 9500, "purchasedTrainingSteps": 0 },
  "usage": { "percent": 82, "isNegative": false }
}
```

- `tier`：0 = 免费，1 = Tablet，2 = Scroll，3 = Opus。
- `trainingStepsLeft` 可能是数字或对象；**Anlas 余额 = fixed + purchased**（NovelAI 内部把 Anlas 叫 training steps）。
- `usage` 是 V5 Opus 额度条；字段可能变化，按对象/`percent` 防御式读取。
- `expiresAt` 是 Unix 秒。
- 连接测试只需这一个接口；显示套餐、到期日、Anlas、Opus 额度。

### 7.1 Opus 免费条件

同时满足：

- tier = 3 且 active；
- `n_samples = 1`；
- 无参考图/图生图；
- `steps ≤ 28`；
- 尺寸在 “Normal” 范围内（约 ≤1024×1024，默认 832×1216 属于正常）；
- V5 还要看 Opus 额度条是否有余量；V4.5 及以下不计额度。

不满足就消耗 Anlas。UI 不必给精确价格，给“Opus 免费 / 可能消耗 Anlas”的判断即可；精确计费公式属于社区逆向，容易随官方调整。

### 7.2 429

同一账号并发 1 张；第二个请求约 15 秒内返回 429。不要自动重试；让用户等或点“重试”。

---

## 8. 纯静态前端架构判断

### 8.1 结论

**可以做纯静态、零构建、零依赖的 SPA。** 不需要 Node 代理、不需要数据库、不需要服务端保存 Key。

- 部署：GitHub Pages / 任意静态托管 / 本地 `python -m http.server`。
- Key：只存在用户浏览器（`localStorage` 或 `sessionStorage`），请求直接从浏览器发往 `image.novelai.net`。
- 风险：Key 在浏览器里，XSS 会偷 Key；因此必须严格禁用 `innerHTML` 渲染用户内容、加 CSP、不引第三方脚本。

### 8.2 推荐模块

```text
index.html
css/
  tokens.css        色板、字体、间距、栅格
  app.css           布局、组件、响应式
js/
  main.js           启动、路由（单页视图）
  config.js         模型表、质量/UC 常量、尺寸预设
  store.js          应用状态（轻量订阅式）
  api/
    nai.js          端点、请求、错误映射
    payload.js      按模型构造 parameters、拼质量/UC、v4_prompt
    msgpack.js      最小 MessagePack 解码器
    stream.js       4 字节长度分帧 + ReadableStream 读取
    zip.js          V3 ZIP 解包（DecompressionStream）
  data/
    db.js           IndexedDB 历史
    settings.js     localStorage/sessionStorage
  ui/
    prompt.js       正向/负向/角色卡片
    params.js       模型、尺寸、步数、采样器、种子
    canvas.js       画布、中间帧、进度、灯箱
    history.js      胶片条、恢复参数
    key.js          Key 输入、测试连接、账户卡片
    toast.js        错误/成功提示
```

### 8.3 请求流水线

```text
用户点“生成”
  → 校验（Key、尺寸 64 倍数、steps、n_samples、像素预算）
  → 生成 correlation id（6 位）+ seed
  → payload.js：
       拼质量后缀 + 透明后缀 → input
       拼 UC 前缀 + nsfw → negative_prompt
       构造 characterPrompts / v4_prompt / v4_negative_prompt
       按模型填默认参数，删除不支持的字段
  → 选端点（V4+ stream / V3 zip）
  → FormData('request' = JSON Blob)
  → fetch（AbortController）
  → 读流 → msgpack 解帧 → 中间帧预览 + step 进度
  → final → Blob → 结果网格 + IndexedDB 历史
  → error → 映射文案 + correlation id
```

### 8.4 存储

- `localStorage`：模型、参数、UI 偏好、是否记住 Key。
- `sessionStorage`：不记住 Key 时的临时 Key。
- IndexedDB：历史图片（Blob）+ 参数快照。按总大小（例如 250MB）和条数（例如 100）双上限淘汰。
- 不做云端同步；导出/导入 JSON 可作为后续增量。

### 8.5 安全

- CSP：`default-src 'self'; connect-src https://image.novelai.net; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'`。
- `Referrer-Policy: no-referrer`。
- 所有用户文本用 `textContent`，绝不用 `innerHTML`。
- 不在 console/错误上报里打印 Key、prompt、图片。
- Key 输入框默认 password + 显示切换；清除按钮二次确认。
- 如果以后加“自定义 API 基地址”，必须提示“代理会看到你的 Key”。

---

## 9. 产品与视觉方向（已选：极简黑白画廊）

### 9.1 概念

界面像一间白盒子画廊：墙是暖白，字是墨黑，分隔是 1px 细线；图片是唯一有颜色的东西。控件尽量退后，像展签而不是仪表盘。

- 色板：`#F4F2ED` 墙、`#111111` 墨、`#6E6A63` 次级、`#D8D3C9` 细线、`#B3261E` 仅用于错误/录制点。
- 字体：标题用衬线（系统 Songti/Noto Serif/Georgia），正文用无衬线（Inter/Helvetica），标签用等宽大写 10px、字距 0.12em。
- 形状：0–2px 圆角，无阴影，无渐变；按钮是黑底白字或下划线文字。
- 布局：12 栏，最大宽 1440，桌面 48–96px 外边距；图片留白像装裱。
- 动效：150ms 透明度/位移；尊重 `prefers-reduced-motion`。

### 9.2 桌面结构

```text
┌──────────────────────────────────────────────────────────────┐
│ PLATE   NovelAI 绘图台        [模型]   [账户 ●]   [设置]      │
├───────────────┬──────────────────────────────┬───────────────┤
│ 提示词         │                              │ 参数           │
│ [textarea]    │        图像展台               │ 尺寸 / 步数    │
│ 负向           │   （空态 / 中间帧 / 结果）     │ 采样器 / 种子  │
│ 角色卡片       │                              │ 质量 / UC      │
│               │  caption: seed · size · time  │ 张数 / 透明    │
├───────────────┴──────────────────────────────┴───────────────┤
│ 历史  [缩略图] [缩略图] [缩略图] ...                          │
└──────────────────────────────────────────────────────────────┘
```

### 9.3 首版功能（完整 txt2img）

- Key 引导 + 连接测试（套餐/到期/Anlas/Opus 额度）。
- 9 个模型（含 V5 Full Medium），按模型切换参数集。
- 正向 / 负向；质量档；UC 档；透明背景（V5）。
- 多角色卡片（V4/V4.5 最多 6，V5 最多 22；5×5 网格 + V5 自由坐标）。
- 尺寸预设 + 自定义（64 倍数）；步数、scale、采样器、seed（随机/锁定）、张数。
- 流式中间帧 + step 进度 + 取消。
- 结果网格、灯箱、下载 PNG、复制 seed/prompt、按参数重绘。
- IndexedDB 历史（刷新不丢），恢复参数，删除。
- 错误映射（401/402/429/500/网络）。
- 移动端三标签（创作 / 参数 / 历史）。

首版不做：img2img、inpaint、Vibe Transfer、Precise Reference、放大/增强、tag 自动补全、多语言、云同步。

### 9.4 验收标准

1. 粘贴 `pst-` Key，测试连接显示套餐/到期/Anlas。
2. V5 Curated 与 V4.5 Full 各能真实出图（需要用户 Key）。
3. 生成中显示中间帧和 `step_ix / steps`；取消 2 秒内生效。
4. 401/402/429 有可行动文案，不出现原始英文堆栈。
5. 刷新后历史仍在；灯箱可下载、复制 seed、恢复参数。
6. 390px 宽可用，控件不溢出。
7. DevTools 网络面板里，除 `image.novelai.net` 外没有任何请求携带 Key。
8. 所有用户文本不经过 `innerHTML`。

---

## 10. 风险与未决项

| 风险 | 影响 | 处理 |
|---|---|---|
| 生产协议是逆向的，官方前端更新会变 | 请求失败/字段失效 | 把 payload 构造集中在一个模块；保留 ZIP/JSON 降级；出错时展示 correlation id |
| 免费试用需要 reCAPTCHA | Paper 用户无法用 API | 连接测试时识别 tier 0 并提示“需订阅” |
| Cloudflare WAF 对个别网络不友好 | 403/挑战页 | 正常浏览器应通过；保留自定义基地址逃生口 |
| V5 角色上限 22 vs bundle 32 | UI 限制不一致 | 先用 22（官方页面），后续实测再放宽 |
| 精确 Anlas 价格未官方公开 | 无法准确显示费用 | 只显示“Opus 免费/可能消耗”，不显示精确数字 |
| 大图历史占空间 | IndexedDB 膨胀 | 250MB/100 条双上限，LRU 淘汰 |
| Key 在浏览器 | XSS 风险 | CSP、无第三方脚本、textContent、无日志 |

### 需要实测确认（等有 Key 时）

- V5 请求用 multipart 后，`image_format: "png"` 是否稳定返回 PNG。
- V5 中间帧是否每步都发；节流阈值。
- `use_coords` 在 V5 全 AI 选择时的行为。
- 429 的实际等待时间。
- 订阅 `usage` 字段的实际形状。
- V3 ZIP 的压缩方法（store/deflate）。

---

## 11. 参考

- 官方图像 API：<https://image.novelai.net/docs/index.html>
- 官方模型说明：<https://docs.novelai.net/en/image/models>
- 官方质量词：<https://docs.novelai.net/en/image/qualitytags>
- 官方 UC 预设：<https://docs.novelai.net/en/image/undesiredcontent>
- 官方多角色：<https://docs.novelai.net/en/image/multiplecharacters>
- 官方订阅：<https://docs.novelai.net/en/subscription>
- 官方 FAQ（Opus 额度）：<https://docs.novelai.net/en/faq#opus-usage-limits>
- 持久令牌说明：<https://docs.novelai.net/en/text/usersettings/account>
- ToS：<https://novelai.net/terms>
- 社区协议实现：<https://github.com/xinvxueyuan/NovelAI-Image-MCP>
- 社区 Python 客户端：<https://github.com/Nya-Foundation/NekoAI-API>
- 社区 JS 客户端：<https://github.com/Nya-Foundation/NekoAI-JS>
- 计费/网关参考：<https://github.com/STA1N156/Nai2API>
