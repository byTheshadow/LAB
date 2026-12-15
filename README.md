# 绘境实验室

> 一个纯静态、零构建的 NovelAI 绘图工作台。批量排队、一次只发一张、可回查可复跑。
> 目录名仍叫 `生图实验室`（历史原因），产品名是「绘境实验室」。

## 这是什么

把多组 prompt 排成批次，点一次「开始」后按队列自动逐张发送，同一时间永远只有 1 个生成请求在途。
每张成片保存完整快照，可回查、复制为新任务、按快照复跑；可导出清洁副本。

- **纯静态、零构建**：HTML + CSS + 原生 JS ES modules，没有 `package.json`、没有 bundler、不引 CDN 运行时。
- **没有后端**：不写服务、不建数据库，API Key 只存在浏览器 `localStorage` / `sessionStorage`，不发给任何第三方。
- **一次一张**：同账号并发会被官方限流，这里从架构上就不做并发。
- **不覆盖原图**：清洁导出、复跑、复制成新任务都生成新记录；历史结果不因库改动而变。

## 跑起来

```powershell
cd F:\github\生图实验室
node tools\serve.mjs        # http://127.0.0.1:8787/
node tests\run.mjs          # 单测 + 集成测试（单进程跑，本机 node --test 会 spawn 失败）
```

ES modules 不能从 `file://` 直接打开，必须走一个静态服务。
`tools/serve.mjs` 同时提供假 NAI API（`/ai/generate-image-stream`、`/ai/upscale`、`/user/subscription`、`/proxy`），
可以无 Key 跑通整条队列、注入 400 / 429 / 500 / 断流。

**注意**：把设置里的基地址指到本地 mock 时，出的是测试色块，不是真图；界面会显示 `MOCK 测试图`。

## 目录

```text
index.html            功能壳入口（hash 路由：工作台 / 库 / 设置）
css/tokens.css        设计 token（色板、圆角、阴影、字体）
css/app.css           轻玻璃舞台皮肤
js/
  config/             模型表、能力位、质量/UC 常量、参数解释、费用资格
  api/                端点解析、payload 构造、MessagePack、流式分帧、错误映射
  queue/              批次/任务状态机、抽签展开、结果克隆
  artists/            画师串只读解析
  image/              PNG 清洁导出、文本块解析、alpha LSB 取证、ZIP 写入 / 读取
  data/               IndexedDB、设置与 Key、四类库 CRUD
  ui/                 三列舞台、库、设置、查看器、高亮、提示、批量下载
tools/
  serve.mjs           静态服务 + 假 NAI API + 代理契约 + 失败注入
  probe-alpha-lsb.mjs 命令行探测 PNG 的 alpha LSB 水印
  mobile-audit.mjs    CDP 移动端布局审计（溢出 / 点按尺寸 / JS 报错 / 截图）
tests/                run.mjs 单进程串跑全部测试
```

## 文档

| 文件 | 作用 |
|---|---|
| `PRODUCT.md` | 产品定义：对象模型、队列规则、画师串库、回查、清洁导出、v1/v1.5/v2（**产品真源**） |
| `DESIGN.md` | 视觉契约：轻玻璃舞台、色板、动效预算、组件规则（**视觉真源**） |
| `启动包.md` | 交接与排期总表（§3.7 是下一步候选，§9.3 是手工验收清单） |
| `变更记录-2026-12-15.md` | 本轮改了什么（6 个提交、测试 314→396、验证命令、未做项、踩坑提醒） |
| `进度与计划-2026-12-10.md` | 最近一轮的进度、发现的问题、下一步计划 |
| `免责声明.md` | 工具定位、规则依据（ToS 9.1.6 原文）、合规使用边界（站内同内容在**设置页 → 关于与免责声明**，首次自动队列确认弹窗里也能展开） |
| `NAI前端-调研报告.md` | 官方 API、生产 bundle 逆向、CORS 实测、协议细节 |
| `验收/` | 逐项核对记录（Effort、Anime/Furry、cfg_rescale、费用资格、alpha LSB…） |

## 协议要点（改动前先看）

- 图像生成走 `POST /ai/generate-image-stream`，**multipart/form-data**，响应是 MessagePack 帧流。
- 质量词与 UC **必须前端拼进 prompt**，只发 `qualityPresetId` / `ucPresetId` 不够。
- 错误策略：401/402/403/400 停整批；429 暂停不自动重试；500 / 断流 / 主动停止标 `unknown` 且不自动重发。
- 刷新不自动续跑：原 `sending` 项标 `unknown`，队列恢复 `paused`。

细节见 `启动包.md §4` 与 `NAI前端-调研报告.md`。

## 免责

**非官方工具，与 Anlatan 公司（NovelAI）无任何隶属、赞助或认可关系。**

官方 API 说明把 `scripts / loops / batch jobs / scheduled runs` 列为不允许，并要求每一次生成由人工发起；
本项目保留首次启动的风险确认、可见的自动状态、随时可停与「手动推进」模式，但不把它包装成「官方允许」。
使用风险自负。

完整的规则依据、条款原文引用与使用边界见 **[免责声明.md](免责声明.md)**。
