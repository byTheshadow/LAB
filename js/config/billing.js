/**
 * 费用资格提示（§3.4 第 6 项）。
 *
 * 纪律：**只给资格文字，不显示金额、不做 Anlas 估算。**
 * 结论必须来自官方说明或官方客户端逻辑，不猜。
 *
 * 官方原文（`_research/chunks/2jsebfb8x0c0y.js` @213054）：
 *   opusUsageExplanation:"Your Opus subscription includes free NovelAI Diffusion V5
 *     generations at normal resolutions and up to 28 steps.\nThis allowance is limited
 *     and refills automatically over time. When it runs out, you can still generate
 *     images by spending Anlas."
 *   opusUsageEmpty:"Your Opus Generations allowance is used up. Generations will cost
 *     Anlas until it refills."
 *   effortTooltip:"Medium effort generations cost fewer Anlas and use less of your Opus Usage Limit."
 *
 * 「多张只免费 1 张」来自官方客户端的计费函数（`0exk9_z2vks2n.js` @57075）：
 *   `if (tier >= 3 && active && !usageNegative) c -= 1;`  // c = n_samples
 * 即：Opus 免费额度只覆盖一次请求里的 1 张，其余按 Anlas 计。
 */

/** 官方说明里的免费步数上限。 */
export const OPUS_FREE_STEPS = 28;

/**
 * @param {{
 *   connection?: object|null,  // normalizeSubscription 的结果（或 {error}）
 *   steps?: number,
 *   samples?: number,
 * }} input
 * @returns {{ level: 'free'|'maybe'|'paid'|'unknown', text: string }}
 */
export function billingHint({ connection = null, steps = 0, samples = 1 } = {}) {
  const tier = Number(connection?.tier);
  const connected = Boolean(connection) && !connection?.error && Number.isFinite(tier);

  if (!connected) {
    return {
      level: 'unknown',
      text: '还没连上账号：无法确认是否在 Opus 免费额度内，出图可能消耗 Anlas。',
    };
  }

  if (connection.active === false) {
    return { level: 'paid', text: '订阅未激活：出图会消耗 Anlas。' };
  }

  if (tier < 3) {
    return {
      level: 'paid',
      text: `当前是 ${connection.tierLabel ?? '非 Opus'} 档：出图会消耗 Anlas。`,
    };
  }

  const usage = connection.usagePercent;
  if (typeof usage === 'number' && usage >= 100) {
    return {
      level: 'paid',
      text: 'Opus 额度已用完：出图会消耗 Anlas，直到额度自动回补。',
    };
  }

  const stepCount = Number(steps);
  if (Number.isFinite(stepCount) && stepCount > OPUS_FREE_STEPS) {
    return {
      level: 'maybe',
      text: `步数 ${stepCount} 超过官方 Opus 免费的 ${OPUS_FREE_STEPS} 步上限：可能消耗 Anlas。`,
    };
  }

  const count = Math.max(1, Number(samples) || 1);
  if (count > 1) {
    return {
      level: 'maybe',
      text: `一次 ${count} 张时，Opus 免费额度只覆盖其中 1 张：其余张数可能消耗 Anlas。`,
    };
  }

  return {
    level: 'free',
    text: '在 Opus 免费额度内：出图不消耗 Anlas（额度用完才计费）。',
  };
}
