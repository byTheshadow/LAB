/**
 * 「查看器现在该显示哪一条结果」的单一所有者（问题 3，2026-12-11）。
 *
 * 原来的写法是 `if (!state.selectedResultId) state.selectedResultId = result.id;`
 * —— 只有「什么都没选中」时才把选中项指向新结果。所以 A 的第一张一旦占了位，
 * 后面 B / C 的结果永远抢不过来，查看器就「永远停在 A」。
 *
 * 修法不是再补一个 `if`：谁决定当前显示哪张，收成一份可单测的状态机。
 *
 *   auto   —— 跟随最新：每张结果落库后自动跳过去；点左栏组行 = 回到 auto。
 *   pinned —— 钉住：用户主动挑图（胶片 / 上一张 / 下一张 / 回查跳转）后新结果不抢画面。
 *
 * 纯逻辑：不碰 DOM / IndexedDB，输入「旧状态 + 动作」，输出「新的 { follow, selectedResultId }」。
 * 调用方（`js/main.js`）负责把它写回 `state` 并重画视图。
 */

export const FOLLOW_AUTO = 'auto';
export const FOLLOW_PINNED = 'pinned';

function stampOf(result) {
  const value = Number(result?.createdAt);
  return Number.isFinite(value) ? value : 0;
}

/**
 * 最新的一条结果：按 `createdAt` 比较，**不依赖数组顺序**。
 *
 * 同一请求的 3 张常常落在同一毫秒，`createdAt` 会完全相等；
 * 此时保留数组里**靠前**的那个——`state.results` 是前插（`[result, ...]`），
 * 靠前 = 后写入 = 这一请求里的最后一张。这样「点组行显示最后一张」仍然成立。
 */
export function latestResult(results) {
  let best = null;
  for (const item of Array.isArray(results) ? results : []) {
    if (!item) continue;
    if (!best || stampOf(item) > stampOf(best)) best = item;
  }
  return best;
}

/** 某个组最新的一条结果；该组还没跑过时返回 `null`（查看器落回空态 / 实时预览）。 */
export function latestResultOfGroup(results, groupId) {
  if (!groupId) return null;
  return latestResult((Array.isArray(results) ? results : []).filter((item) => item?.groupId === groupId));
}

/** 只认两种模式，其余一律当 auto，避免旧数据 / 手写值把查看器锁死。 */
export function normalizeFollow(mode) {
  return mode === FOLLOW_PINNED ? FOLLOW_PINNED : FOLLOW_AUTO;
}

/**
 * 状态机。
 *
 * @param {{ follow?: string, selectedResultId?: string|null }} state
 * @param {object} action
 *   - `{ type: 'result-added', result }`            新结果落库（auto 跟着走，pinned 不动）
 *   - `{ type: 'select-group', results, groupId }`  点左栏组行：回到 auto + 该组最新一张
 *   - `{ type: 'pin', resultId? }`                  用户主动挑图：钉住
 *   - `{ type: 'follow', results }`                 显式「跟随最新」：回到 auto + 全历史最新
 *   - `{ type: 'selection-lost', results }`         选中项被删 / 被容量淘汰：退回自动跟随
 * @returns {{ follow: string, selectedResultId: string|null }}
 */
export function reduceViewer(state, action) {
  const follow = normalizeFollow(state?.follow);
  const current = state?.selectedResultId ?? null;

  switch (action?.type) {
    case 'result-added': {
      if (follow === FOLLOW_PINNED) return { follow, selectedResultId: current };
      return { follow: FOLLOW_AUTO, selectedResultId: action.result?.id ?? current };
    }
    case 'select-group': {
      const latest = latestResultOfGroup(action.results, action.groupId);
      return { follow: FOLLOW_AUTO, selectedResultId: latest?.id ?? null };
    }
    case 'pin': {
      if (!action.resultId) return { follow: FOLLOW_PINNED, selectedResultId: current };
      return { follow: FOLLOW_PINNED, selectedResultId: action.resultId };
    }
    case 'follow': {
      const latest = latestResult(action.results);
      return { follow: FOLLOW_AUTO, selectedResultId: latest?.id ?? null };
    }
    case 'selection-lost': {
      // 钉住的那张已经不在本地了：钉不住，落回最新，并明确改回自动。
      const latest = latestResult(action.results);
      return { follow: FOLLOW_AUTO, selectedResultId: latest?.id ?? null };
    }
    default:
      return { follow, selectedResultId: current };
  }
}
