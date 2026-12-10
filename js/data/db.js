/**
 * IndexedDB 封装。
 *
 * 库：`nai-studio`，版本 1。
 * 表：batches / tasks / results / artists / characters / wardrobes / fragments。
 *
 * 只做存取，不做业务判断；业务在 queue/ 与 data/artists|characters 里。
 * 结果图存 Blob（不是 dataURL），历史按 100 条 + 250 MB 双上限淘汰最旧的。
 */

import { LIMITS } from '../config/models.js';

export const DB_NAME = 'nai-studio';
export const DB_VERSION = 1;

export const STORE = {
  batches: 'batches',
  tasks: 'tasks',
  results: 'results',
  artists: 'artists',
  characters: 'characters',
  wardrobes: 'wardrobes',
  fragments: 'fragments',
};

let dbPromise = null;

/** 生成 id。浏览器与 Node 都有 crypto.randomUUID。 */
export function newId(prefix = '') {
  const uuid =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}_${uuid}` : uuid;
}

export function openDb() {
  if (dbPromise) return dbPromise;
  if (!globalThis.indexedDB) {
    dbPromise = Promise.reject(new Error('这个浏览器没有 IndexedDB，无法保存历史'));
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE.batches)) {
        const store = db.createObjectStore(STORE.batches, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains(STORE.tasks)) {
        const store = db.createObjectStore(STORE.tasks, { keyPath: 'id' });
        store.createIndex('batchId', 'batchId');
        store.createIndex('status', 'status');
      }
      if (!db.objectStoreNames.contains(STORE.results)) {
        const store = db.createObjectStore(STORE.results, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
        store.createIndex('batchId', 'batchId');
      }
      for (const name of [STORE.artists, STORE.characters, STORE.wardrobes, STORE.fragments]) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打不开 IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB 被另一个标签页占用'));
  });

  return dbPromise;
}

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'));
  });
}

async function withStore(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    try {
      result = fn(store, tx);
    } catch (error) {
      tx.abort();
      reject(error);
      return;
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'));
  });
}

/* ---------------- 通用 CRUD ---------------- */

export function put(storeName, value) {
  return withStore(storeName, 'readwrite', (store) => {
    store.put(value);
  });
}

export function putMany(storeName, values) {
  return withStore(storeName, 'readwrite', (store) => {
    for (const value of values) store.put(value);
  });
}

export async function get(storeName, key) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readonly');
  return promisify(tx.objectStore(storeName).get(key));
}

export async function getAll(storeName) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readonly');
  return promisify(tx.objectStore(storeName).getAll());
}

export function remove(storeName, key) {
  return withStore(storeName, 'readwrite', (store) => {
    store.delete(key);
  });
}

export function clearStore(storeName) {
  return withStore(storeName, 'readwrite', (store) => {
    store.clear();
  });
}

export async function getAllByIndex(storeName, indexName, value) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readonly');
  return promisify(tx.objectStore(storeName).index(indexName).getAll(value));
}

/* ---------------- 批次 / 任务 ---------------- */

export function saveBatch(batch) {
  return put(STORE.batches, batch);
}

export async function listBatches() {
  const batches = await getAll(STORE.batches);
  return batches.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

export function getBatch(id) {
  return get(STORE.batches, id);
}

export function deleteBatch(id) {
  return withStore(STORE.batches, 'readwrite', (store) => {
    store.delete(id);
  });
}

export function saveTasks(tasks) {
  return putMany(STORE.tasks, tasks);
}

export async function listTasks(batchId) {
  const tasks = await getAllByIndex(STORE.tasks, 'batchId', batchId);
  return tasks.sort((a, b) => a.index - b.index);
}

export function saveTask(task) {
  return put(STORE.tasks, task);
}

/* ---------------- 结果 ---------------- */

export function resultSize(result) {
  return Number(result?.size ?? result?.blob?.size ?? 0) || 0;
}

/** 写一条结果，并执行 100 条 / 250 MB 双上限淘汰。 */
export async function saveResult(result) {
  await put(STORE.results, result);
  const removed = await evictResults();
  return { result, removed };
}

export async function listResults({ limit = 0 } = {}) {
  const results = await getAll(STORE.results);
  results.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return limit > 0 ? results.slice(0, limit) : results;
}

export function getResult(id) {
  return get(STORE.results, id);
}

export function deleteResult(id) {
  return remove(STORE.results, id);
}

/**
 * 双上限淘汰：先按时间从旧到新删，直到条数与总字节都在上限内。
 * 只删结果图，不动任务记录（任务会显示「图片已清理」）。
 */
export async function evictResults() {
  const results = await getAll(STORE.results);
  results.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));

  let total = results.reduce((sum, item) => sum + resultSize(item), 0);
  let count = results.length;
  const removed = [];

  for (const item of results) {
    if (count <= LIMITS.maxResults && total <= LIMITS.maxResultBytes) break;
    await remove(STORE.results, item.id);
    removed.push(item.id);
    count -= 1;
    total -= resultSize(item);
  }

  return removed;
}

/* ---------------- 库 ---------------- */

export async function listLibrary(storeName) {
  const items = await getAll(storeName);
  return items.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

export function putLibrary(storeName, item) {
  return put(storeName, item);
}

export function deleteLibrary(storeName, id) {
  return remove(storeName, id);
}
