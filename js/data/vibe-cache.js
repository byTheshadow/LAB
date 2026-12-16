/**
 * Vibe Transfer 编码缓存。
 *
 * 与历史结果库分开，避免升级 nai-studio 的 schema 影响已有数据。只保存编码
 * 与可复用的哈希，不保存第二份源图；源图仍由结果库负责保存。
 */

import { clampVibeValue, vibeCacheKey } from '../config/vibe.js';

export const VIBE_DB_NAME = 'nai-studio-vibes';
export const VIBE_DB_VERSION = 1;
export const VIBE_STORE = 'encodings';

let dbPromise = null;

function bytesOf(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new TextEncoder().encode(String(value ?? ''));
}

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(value) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('当前环境没有 Web Crypto，无法建立 Vibe 缓存键');
  const digest = await subtle.digest('SHA-256', bytesOf(value));
  return hex(new Uint8Array(digest));
}

export async function hashBlob(blob) {
  if (!blob || typeof blob.arrayBuffer !== 'function') throw new Error('Vibe 源图不是可读取的 Blob');
  return sha256Hex(await blob.arrayBuffer());
}

export function openVibeDb() {
  if (dbPromise) return dbPromise;
  if (!globalThis.indexedDB) {
    dbPromise = Promise.reject(new Error('这个浏览器没有 IndexedDB，无法保存 Vibe 编码缓存'));
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(VIBE_DB_NAME, VIBE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(VIBE_STORE)) {
        const store = db.createObjectStore(VIBE_STORE, { keyPath: 'id' });
        store.createIndex('sourceHash', 'sourceHash');
        store.createIndex('createdAt', 'createdAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打不开 Vibe 编码缓存'));
    request.onblocked = () => reject(new Error('Vibe 编码缓存被另一个标签页占用'));
  });
  return dbPromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Vibe 编码缓存读取失败'));
  });
}

export async function getVibeEncoding({ sourceBlob, modelId, informationExtracted, maskBlob = null }) {
  const sourceHash = await hashBlob(sourceBlob);
  const maskHash = maskBlob ? await hashBlob(maskBlob) : '';
  const info = clampVibeValue(informationExtracted, 'informationExtracted');
  const id = vibeCacheKey({ sourceHash, modelId, informationExtracted: info, maskHash });
  const db = await openVibeDb();
  const tx = db.transaction(VIBE_STORE, 'readonly');
  const record = await requestResult(tx.objectStore(VIBE_STORE).get(id));
  return record ? { ...record, cacheHit: true } : null;
}

export async function saveVibeEncoding({
  sourceBlob,
  modelId,
  informationExtracted,
  maskBlob = null,
  encoding,
}) {
  if (typeof encoding !== 'string' || !encoding) throw new Error('Vibe 编码为空，不能写入缓存');
  const sourceHash = await hashBlob(sourceBlob);
  const maskHash = maskBlob ? await hashBlob(maskBlob) : '';
  const info = clampVibeValue(informationExtracted, 'informationExtracted');
  const id = vibeCacheKey({ sourceHash, modelId, informationExtracted: info, maskHash });
  const cacheSecretKey = await sha256Hex(encoding);
  const db = await openVibeDb();

  await new Promise((resolve, reject) => {
    const tx = db.transaction(VIBE_STORE, 'readwrite');
    tx.objectStore(VIBE_STORE).put({
      id,
      sourceHash,
      maskHash,
      modelId: String(modelId ?? ''),
      informationExtracted: info,
      encoding,
      cacheSecretKey,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error ?? new Error('Vibe 编码缓存写入失败'));
    tx.onabort = () => reject(tx.error ?? new Error('Vibe 编码缓存事务被中止'));
  });

  return { id, sourceHash, maskHash, modelId, informationExtracted: info, encoding, cacheSecretKey, cacheHit: false };
}
