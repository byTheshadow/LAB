# `cfg_rescale` 核对记录（§3.4 第 4 项）

> 问题：请求里 `cfg_rescale` 一直恒 0，要不要开、范围多少、哪些模型能用、和 Effort 什么关系。
> 来源：`_research/chunks/`。时间：2026-12-10。

---

## 1. 结论

| 问题 | 结论 | 证据 |
|---|---|---|
| 字段 | 已有 `parameters.cfg_rescale`（number） | `0exk9_z2vks2n.js` @10120 的参数白名单里有它 |
| 官方范围 | `min:0, max:1, step:.02` | `1ijy4lfs3m211.js` @1982137：`{... title:s.image.cfgRescale, value:u, onChange:t, min:0,max:1,step:.02}` |
| 默认值 | `0` | 同上 `u = d.cfg_rescale ?? 0`；`146396erbtcdn.js` @5690：`void 0===r.cfg_rescale&&(r.cfg_rescale=0)` |
| 官方名称 | `Prompt Guidance Rescale`（短写 `CFG Rescale`） | i18n `cfgRescale` / `cfgRescaleShort`（`2jsebfb8x0c0y.js` @191799） |
| 哪些模型支持 | 能力位 `cfgRescale`：V5 Full / V5 Curated / V4.5 / V4 / V3 为真；**V5 Full Medium 为假** | 能力表 @438996 起；Medium 覆盖 `{...eK("nai-diffusion-5-full"), cfgRescale:!1, …}` @442115 |
| 不支持的模型怎么发 | **删除字段**，不是发 0 | `0bd-9gxz_7p0p.js` @92502：`(0,C.H)(i).cfgRescale||delete r.cfg_rescale` |
| 说明文案 | 只有一句「for models that support it」，**没有推荐值、没有公式** | i18n @216106 `cfgRescale:"Prompt Guidance Rescale, for models that support it."` |

即：这是「支持就发、不支持就删」的普通数值参数，官方没给语义解释，也没给推荐区间。
所以我们只做**能调 + 如实说明**，不编「调到 0.7 最好看」这种话。

## 2. 落地

| 位置 | 改动 |
|---|---|
| `js/config/models.js` | 9 个模型加 `cfgRescale` 能力位（只有 V5 Medium 为 false）；新增 `CFG_RESCALE = {min:0,max:1,step:0.02}`；`defaultSharedFor().cfgRescale = 0`；`withEffort()` 切档时归零 |
| `js/api/payload.js` | 基础参数里删掉恒 0 的 `cfg_rescale`，改成 `if (model.cfgRescale) parameters.cfg_rescale = Number(...)`——**不支持就不发这个键** |
| `js/ui/params.js` | 「Prompt Guidance Rescale」滑杆 + 数字框（0–1 / .02）；Medium 档禁用并写明「该档不支持，请求里不会发送」 |
| `js/config/help.js` | `HELP.cfgRescale`：官方范围、默认 0、Medium 不支持 |
| `js/queue/clone.js` | 复跑从 `params.cfg_rescale` 还原；不支持的模型恒 0 |
| `tests/cfg-rescale.test.mjs` | 7 项：范围常量、默认 0、能力位、Medium 删字段、切档归零、复跑还原、非法值 |

## 3. 与 Effort 的关系（用户提出的疑惑）

`cfg_rescale` 和 Effort 在官方是**耦合的**：Medium 档的 `fixedSettings` 把 `cfgRescale` 关掉了。
所以我们跟着做：选 Medium 时既不能调、也不发送；切回 High 后控件恢复、但值回到 0（不把已失效的旧值偷偷带回）。

## 4. 复核命令

```powershell
cd F:\github\生图实验室
node _research\probe-bundle.mjs 1ijy4lfs3m211.js 'image\.cfgRescale' 400 2
node _research\probe-bundle.mjs 0bd-9gxz_7p0p.js 'cfgRescale\|\|delete' 200 2
node _research\probe-bundle.mjs 2jsebfb8x0c0y.js 'cfgRescaleShort' 200 2
```
