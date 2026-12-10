# alpha LSB / `stealth_pngcomp` 核对（§3.4 第 7 项 · 第 1 步）

> 状态（2026-12-10）：**机制已核实、取证工具已就绪；「我们的出图到底带不带」还没有真实样本，等一张官方 PNG。**
> 结论未定之前，**不写清理器**（第 2、3 步按启动包原顺序等这一步的答案）。

---

## 1. 官方到底怎么做的（以 bundle 为准，不以社区文章为准）

出处：`_research/chunks/0exk9_z2vks2n.js`，偏移 9557 起的 `function w(e)`（检测）。
`_research/chunks/*.js` 全文只有这一处出现 `stealth_pngcomp`，**写入端不在已抓到的 bundle 里**
（大概率在未抓取的 chunk 或服务端），所以「谁写、什么时候写」不能靠静态阅读断定。

官方检测函数原文（压缩后，变量已还原）：

```js
function w(bitmap) {
  const { data, width: W, height: H } = bitmap;
  const marker = 'stealth_pngcomp';              // 16 字符 × 8 bit = 128 bit
  if (W * H < 8 * marker.length) return false;   // 少于 128 像素直接判否
  for (let i = 0; i < marker.length; i += 1) {
    let code = 0;
    for (let n = 0; n < 8; n += 1) {
      const l = 8 * i + n;                       // 第 l 个 bit
      code |= (1 & data[4 * ((l % H) * W + Math.floor(l / H)) + 3]) << (7 - n);
    }
    if (code !== marker.codePointAt(i)) return false;
  }
  return true;
}
```

要点（四条，缺一条实现就会对不上）：

1. **每字符 8 bit、MSB 在前**：`code |= bit << (7 - n)`。
2. **128 bit 打在 alpha（第 4 字节）的最低位**：`& 1`；只动了 alpha 的 LSB，所以肉眼与解码器都看不出来。
3. **位序不是「前 128 个像素」**。下标是 `(l % H) * W + floor(l / H)`——
   JS 里 `%` 与 `*` 同级左结合，等价于 `((l % H) * W) + floor(l / H)`。
   对高 ≥ 128 的竖图（NAI 默认 832×1216 就是），它等于**第 0 列从上往下**第 0–127 个像素；
   对横图则会跳到第 `l % H` 列。启动包原文写的「前 128 个像素」是**不准确**的，已按 bundle 修正。
4. 官方自己的「清理」不是逐位写 0，而是**整图重新编码一次**，再修两个哨兵值
   （`function M`：alpha `254 → 255`、`1 → 0`，因为往返编码会把这俩值改掉）。
   这说明：**重编码本身就会破坏 LSB**，清零不是唯一解。

## 2. 它和「清洁导出」是什么关系

| | 去文本块（已做，§3.1 C） | alpha LSB（本项） |
|---|---|---|
| 藏什么 | `tEXt` / `zTXt` / `iTXt` 里的 Comment JSON | 像素 alpha 最低位里的压缩串 |
| 有损吗 | 无损（像素一个字节都不动） | **有损**（改 alpha 最低位，1/255 精度） |
| 适用 | 所有 PNG | 只有带 alpha 的 PNG 才可能有 |
| 现状 | 默认关闭，点一次导一次 `_clean.png` | **未实现，等第 1 步结论** |

两者互补：删了文本块，参数仍可能留在像素里。所以「清洁」按钮如果只去文本块，
对带 stealth 的图**是不够的**——但这一点在拿到真实样本前无法确认。

## 3. 第 1 步：怎么确认我们的出图带不带（三条路，任选一条）

工具已经落地，用的是**同一份算法**（`js/image/png-alpha.js`）：

- 站内：结果「回查」→ 新按钮 **「查 alpha LSB」** → 直接出结论（只读，不下载、不改图）。
- 站内：中栏「查 PNG」→ 拖任意 PNG 进去 → 会多一行 alpha LSB 结论。
- 命令行：`node tools/probe-alpha-lsb.mjs <某个.png>`（可一次给多个文件，`--json` 出机器可读）。

已用合成样本证明工具本身是对的（`tests/png-alpha.test.mjs`，10 项）：

- 五种行 filter（0–4）逐行混解的像素与原始逐字节相同；
- 竖图 / 横图（横图专门验证 `(l % H) * W + floor(l / H)` 没被「优化」成 `l`）；
- 有标记 / 没标记 / **只错一个 bit**（不模糊匹配）；
- 灰阶+alpha 按每像素 2 字节定位；
- 无 alpha、少于 128 像素、16 bit、隔行、非 PNG、截断都出中文可读错误。

工作区里现成的 PNG 都**不是**官方出图（`shots/` 是截图，`nov2/启动包/*.png` 是 RGB 且没有 Comment 块），
不能当证据。

## 4. 三种可能的结论，分别怎么办

| 结论 | 依据 | 后续动作 |
|---|---|---|
| **A. API 出图不带**（预期） | 探测显示前 128 bit 不是 `stealth_pngcomp` | 本项记「不需要做」，不写清理器；把工具留在「查 PNG / 回查」当取证入口。启动包 §3.4 第 7 项收口，直接进第 8 项。 |
| **B. 带，且只在透明图 / 特定模型上** | 有的文件带、有的不带 | 需要更多样本定位触发条件；再决定「深度清洁」做不做。 |
| **C. 带（普遍）** | 探测显示 `stealth_pngcomp` | 按第 2、3 步做：新增**独立的**「深度清洁（含 alpha LSB）」按钮（默认关闭、文件名加后缀区分），实现 PNG 解码 / 反 filter / 改 alpha / 重新 filter + deflate / CRC 重算；解压用 `DecompressionStream('deflate')`，压缩用 `CompressionStream('deflate')`，不引第三方库。策略二选一：**清零 alpha LSB**（最彻底）或**只重编码**（更保守，和官方一致）。 |

## 5. 目前**没有**做的事（避免被误读成已完成）

- 没有清理器、没有「深度清洁」按钮、没有改任何导出语义；
- 没有改协议、没有改视觉；
- 没有把 `stealth_pngcomp` 当成泄漏结论——**未验证**。
