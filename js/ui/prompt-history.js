/**
 * 提示词编辑器的撤销 / 重做栈（§3.7 第 2 项）。
 *
 * 纯逻辑，不碰 DOM：
 * - 时间窗内连续输入合并成一步（撤销不会一个字符一个字符地退）；
 * - 显式操作（提示词库插入、重置）用 coalesce:false，成为独立一步，也不吸收后续输入；
 * - 撤销 / 重做后新的输入会清空 redo 栈；
 * - 栈有上限，防止长时间编辑占内存。
 */

export const HISTORY_LIMIT = 50;
export const COALESCE_MS = 600;

export function createPromptHistory(
  initial = '',
  { limit = HISTORY_LIMIT, coalesceMs = COALESCE_MS, now = () => Date.now() } = {},
) {
  let value = String(initial ?? '');
  const past = [];
  const future = [];
  let lastAt = 0;
  let open = false;

  function pushBase() {
    if (past.length >= limit) past.shift();
    past.push(value);
  }

  /**
   * 记录一次修改并返回合并后的当前值。
   * @param {string} next
   * @param {{ coalesce?: boolean, at?: number }} [options]
   */
  function change(next, { coalesce = true, at = now() } = {}) {
    const text = String(next ?? '');
    if (text === value) return value;
    const merge = coalesce && open && past.length > 0 && at - lastAt <= coalesceMs;
    if (!merge) {
      pushBase();
      open = coalesce; // 显式操作后关闭合并窗口，后面的输入另起一步
    }
    lastAt = at;
    value = text;
    future.length = 0;
    return value;
  }

  function undo() {
    if (past.length === 0) return value;
    future.push(value);
    value = past.pop();
    open = false;
    return value;
  }

  function redo() {
    if (future.length === 0) return value;
    pushBase();
    value = future.pop();
    open = false;
    return value;
  }

  /** 清空历史并设值（换组 / 外部整体替换时用）。 */
  function reset(next = '') {
    value = String(next ?? '');
    past.length = 0;
    future.length = 0;
    open = false;
    lastAt = 0;
  }

  /** 只改当前值，不记入历史。 */
  function replace(next = '') {
    value = String(next ?? '');
    open = false;
  }

  return {
    get value() {
      return value;
    },
    change,
    undo,
    redo,
    reset,
    replace,
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    depth: () => ({ past: past.length, future: future.length }),
  };
}
