# V5 Effort 核对记录（§3.4 第 2 项）

> 核对对象：`启动包.md` §3.4 第 2 项「V5 Effort（medium / high）」。
> 核对来源：`_research/chunks/` 里抓下来的官方生产 bundle。**没有凭记忆改协议。**
> 结论时间：2026-12-10。

---

## 1. 结论（先看这个）

| 问题 | 结论 | 证据 |
|---|---|---|
| 请求字段名 | **不存在 `effort` 请求字段**。Effort 是「选哪个模型 ID」，不是参数 | `cfg_rescale` 附近的 payload 组装里没有任何 `effort`（脚本扫全部 chunk，0 命中）；`effort:` 只出现在 i18n 表里 |
| 允许值 | `medium` / `high` | `let t3=["medium","high"]`（`1ijy4lfs3m211.js` @1968636） |
| 怎么落到请求 | 两个独立模型 ID：`nai-diffusion-5-full`（High）/ `nai-diffusion-5-full-medium`（Medium） | `X.naiDiffusionV5FullMedium="nai-diffusion-5-full-medium"`（`2jsebfb8x0c0y.js` @435370） |
| 哪些模型可用 | **只有 V5 Full 有 Effort**；Curated / V4.x / V3 没有 | 模型清单里只附加了一个 `naiDiffusionV5FullMedium` 条目（`0exk9_z2vks2n.js` @15223）；能力表只对 `nai-diffusion-5-full-medium` 做覆盖 |
| 与 steps 的关系 | Medium **锁死** `steps: 14`、`sampler: k_euler_ancestral`、`ucPresetId: heavy`，并关掉 `cfgRescale` | `case"nai-diffusion-5-full-medium": return {...eK("nai-diffusion-5-full"), cfgRescale:!1, fixedSettings:{steps:14,sampler:"k_euler_ancestral",ucPresetId:"heavy"}}`（@441880） |
| 与收费的关系 | Medium **更省**：「cost fewer Anlas and use less of your Opus Usage Limit. Some settings are unavailable on medium effort.」 | `effortTooltip`（`2jsebfb8x0c0y.js` @184426） |
| 默认值 | 官方已把 **V5 Full 默认改成 Medium** | `mediumEffortDefault:"V5 Full now defaults to Medium Effort"` / `mediumEffortDefaultSub`（@191370） |
| 与 Precise Reference 冲突 | Precise Reference 只能用 High；有精密参考图时 Medium 选项被禁用 | `effortForcedByPreciseReference`（@184782）；UI `disabled:h&&"medium"===e`（`1ijy4lfs3m211.js` @1969007） |

**推论**：我方 `payload.js` 不需要新增字段；只要把 `model` 换成 `nai-diffusion-5-full-medium`，并让步数 / 采样器 / UC 走 Medium 的锁死值即可。Medium 的 family 仍是 `v5`，所以 `noise_schedule` 不发送、`straight_alpha: true` 维持不变。

「只换模型 ID」的官方证据——反向映射函数只做 ID 归一化，不产出参数：

```js
"G",0,function(W){return "nai-diffusion-5-full-medium"===W ? "nai-diffusion-5-full" : void 0}
```

---

## 2. 原文摘录（可复核）

### 2.1 i18n 里的 Effort 文案（`2jsebfb8x0c0y.js` @184426）

```text
effort:"Effort",
effortLevels:{medium:"Medium",high:"High"},
effortTooltip:"Medium effort generations cost fewer Anlas and use less of your Opus Usage Limit. Some settings are unavailable on medium effort.",
effortForcedByPreciseReference:"Precise Reference needs High effort. Remove your Precise Reference images to use Medium effort.",
```

日文版（@493975）把 Effort 叫「生成モード」、Medium 叫「節約」、High 叫「通常」，语义一致。

### 2.2 模型清单（`0exk9_z2vks2n.js` @15223）

```js
let q=[{id:a.A.naiDiffusionV5FullMedium,name:"NAI Diffusion V5 Full (Medium Effort)",shortName:"V5 Full Medium",description:"naid5FullTurboDesc"}]
```

即 Medium 在官方 UI 里**也是模型下拉里的一个独立条目**，同时还有 Effort 分段控件（两者在官方是同一件事的两种入口）。

### 2.3 能力覆盖（`2jsebfb8x0c0y.js` @441880）

```js
case"nai-diffusion-5-full-medium":
case"nai-diffusion-5-full-medium-inpainting":
  return{...eK("nai-diffusion-5-full"),cfgRescale:!1,fixedSettings:{steps:14,sampler:"k_euler_ancestral",ucPresetId:"heavy"}}
```

### 2.4 分段控件（`1ijy4lfs3m211.js` @1968636）

```js
let t3=["medium","high"];
function t5(){let ... p=(0,M.G)(d)?"medium":"high", m=h?l.image.effortForcedByPreciseReference:l.image.effortTooltip; ...
  t=t3.map(e=>({value:e,label:l.image.effortLevels[e],disabled:h&&"medium"===e,width:72}))
```

`M.G` 就是上面那个「medium → full」的反向映射：控件显示哪个档，完全由当前模型 ID 决定，点控件则设置「是不是 medium」的布尔，再据此换模型 ID。

---

## 3. 我方落地取舍（实现时遵守）

1. **唯一真源是模型 ID**。`shared.model` 仍然只存模型 ID，不新增 `effort` 字段；Effort 控件是它的派生视图（`effortLevelOf()`）。
2. **下拉里去掉重复条目**：`nai-diffusion-5-full-medium` 标记 `effortVariantOf`，默认不在模型下拉里出现，避免「下拉能选 + 控件能选」两个入口互相打架。模型表里保留该条目，旧批次仍能 `getModel()` 解析、复跑不炸。
3. **Medium 的锁死值由模型表提供**（`fixed: { steps:14, sampler:'k_euler_ancestral' }` + `defaults.ucPresetId:'heavy'`），UI 的步数滑杆本来就 `disabled: Boolean(model.fixed?.steps)`。
4. **切档只动锁死项**：`withEffort()` 保留尺寸 / 引导 / 质量 / seed / 间隔 / 透明，只换 `model` 并套上 Medium 的锁死步数、采样器、UC；回 High 时回到该模型默认 23 步。
5. **不跟随官方的「V5 Full 默认 Medium」**：我们的默认模型是 V5 Curated，V5 Full 仍默认 High（23 步），避免静默把用户步数从 23 掉到 14。要 Medium 就显式点。
6. **不新增请求字段**，因此 `payload.js` 无协议改动；只补单测证明 medium/high 的请求体差异。
7. `cfgRescale:false` 只影响第 4 项（`cfg_rescale` UI），本项不动。

---

## 4. 复核方法

```powershell
cd F:\github\生图实验室
node _research\probe-bundle.mjs all 'Effort' 200 6
node _research\probe-bundle.mjs all 'nai-diffusion-5-full-medium' 400 6
```
