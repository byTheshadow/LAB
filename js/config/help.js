/**
 * 参数旁的解释文案（§3.4 第 14 项）。
 *
 * 纪律：
 * - 不编数字、不编费用；能引官方原文的引官方原文（`_research/chunks` 的 i18n 表）；
 * - UC / 质量档的解释必须与 `models.js` 里真正发出去的前缀一致；
 * - 这里只放「这是什么」，不放「哪个更好」这类偏好判断。
 *
 * 官方原文对照（`2jsebfb8x0c0y.js` i18n）：
 *   promptGuidance:"Prompt Guidance (CFG)"
 *   modelSettingsTTSteps:"Steps: The number of iterations to refine the image for."
 *   modelSettingsTTScale:"Scale: At high scale the prompt will be followed more closely,
 *     with finer detail and sharpness. Low scale often results in greater creative freedom,
 *     but reduced definition."
 *   undesiredContentSub:"Write what you want removed from the generation."
 *   seedSub:"Enter a seed"
 *   effortTooltip:"Medium effort generations cost fewer Anlas and use less of your Opus
 *     Usage Limit. Some settings are unavailable on medium effort."
 */

import { QUALITY_SUFFIX } from './models.js';

export const HELP = {
  model:
    '选生成模型。V5 / V4.5 走流式接口，出图过程中能看到中间帧；V3 / Furry V3 还没接入。',
  effort:
    'Effort 就是换模型：High = V5 Full（23 步），Medium = V5 Full Medium（官方锁 14 步、k_euler_ancestral、UC Heavy）。Medium 更省 Anlas 与 Opus 额度，部分设置不可用。',
  modelMode:
    'Anime / Furry 模式：Furry 会在正向提示词最前面加 `fur dataset, `（官方为兽人题材训练集准备的标签）；Anime 不加任何数据集标签。官方说这个模式还会影响标签建议——我们没有标签建议，所以这里只体现 dataset 标签。已经以 `fur dataset` / `background dataset` 开头时不会重复加。',
  size:
    '输出宽高，都必须是 64 的倍数。V5 / V4.5 常用 832 × 1216（约 2:3 竖图）。',
  steps:
    '步数：细化图像的迭代次数。步数越多细节越稳、耗时越长；步数太低容易出现糊和结构错。',
  scale:
    '引导（官方叫 Prompt Guidance / CFG）：越高越贴近提示词、细节更锐利；越低创作自由度越大，但画面更模糊、更散。',
  cfgRescale:
    'Prompt Guidance Rescale（官方简称 CFG Rescale）：官方范围 0–1，默认 0（关）。官方只说它提供给支持的模型，没有给推荐值；V5 Medium 档不支持，这个控件会被禁用且请求里不发这个字段。',
  sampler:
    '采样器：去噪算法。不同采样器的差别在细节质感与稳定性，不确定时用默认的 k_euler_ancestral。',
  quality:
    '质量档：会把一组质量词拼到你正向提示词的末尾一起发送（None = 不拼）。',
  uc:
    'UC = Undesired Content（负向提示）：写你不想出现的内容。官方会把它的一组词拼在你写的负向前面一起发送。',
  seed:
    '随机种子：同一 seed + 同一组参数会得到同一张图。每张随机 = 每张各抽一个；固定 seed 便于复现。',
  interval:
    '推进间隔：一张完成后等多久再发下一张。选随机 1–5 秒更像真人在操作，也不改变出图结果。',
  samples:
    '每次请求张数：一次生成请求里要几张（1–4）。这 N 张在同一个请求里跑完，之后才等间隔、发下一个请求。张数越多越占生成额度；Opus 免费额度用完或非 Opus 时会消耗 Anlas——具体金额不显示，也不做估算。',
  promptPrefix:
    '全局正向词：整批所有组共用的一段正向内容，只填一次。拼装顺序是 `fur dataset, 全局正向词, 画师串, 本组 prompt, transparent background, 质量词`——全局词在画师串之前、本组 prompt 之前，质量词永远最后。下面那行「实际拼装顺序」里的 `〈画师串〉` 与 `〈本组 prompt〉` 是占位符，只表示位置；画师串为空或某组 prompt 为空时不会多出逗号。留空 = 完全不拼，请求体与没有这个功能时一样。复跑 / 复制会从结果快照还原它，不靠反推提交文本。',
  billing:
    '费用资格：只说明这一批是否有机会走 Opus 免费额度，不显示金额、不做 Anlas 估算。官方说明：Opus 订阅包含「正常分辨率、最高 28 步」的 V5 免费生成；额度有限、会随时间自动回补，用完就按 Anlas 计费。另外按官方客户端的计费逻辑，一次请求多张时免费额度只覆盖其中 1 张。',
  transparent:
    '透明背景：只有 V5 支持。会在正向提示词里加 transparent background，并要求返回带 alpha 的 PNG。',
  artistMode:
    '画师串来源：不加 = 直接把画师标签写进正向提示词；手动 = 单独输入一串；从库选择 / 随机抽签 = 用画师串库里勾选的条目。',
  resolution: '输出分辨率。宽高都要是 64 的倍数。',
};

/** 每个 UC 档在本模型里到底拼了什么（与 models.js 的 UC_PREFIX 语义一致）。 */
export const UC_HELP = {
  heavy: '最长的一组通用低质词：低分辨率、噪点、扫描痕、水印、多视角、负空间等。最常用。',
  light: '更短的一组低质词，压制更轻，画面更自由一些。',
  humanFocus: '偏重人体的一组：解剖、手、瞳孔、发光眼等。画人像时更稳。',
  furryFocus: '面向兽人题材：压制素描感、平涂、多人同框、多场景等。',
  none: '不加官方负向，只发送你自己写的负向。',
};

/**
 * 质量档解释：直接读会拼上去的原文，避免文案与真实请求漂移。
 * 每个 family 的质量词不同（V4.5 Curated 带 `-0.8::feet::, rating:general`），
 * 所以这里必须按 family 取。
 */
export function qualityHelpFor(family, presetId) {
  if (presetId === 'none') return '不拼任何质量词。';
  const suffix = QUALITY_SUFFIX?.[family]?.[presetId];
  return suffix ? `拼上：${suffix}` : '';
}

/** 拼「逐档说明」行；未知档返回空串，不抛错。 */
export function ucHelpFor(presetId) {
  return UC_HELP[presetId] ?? '';
}
