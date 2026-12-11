/**
 * CRC-32（IEEE 802.3，PNG 与 ZIP 用的都是这一种）。
 *
 * 单独成文件是因为现在有两个使用者：`zip.js`（ZIP 条目校验）与
 * `png-deep-clean.js`（重写 IDAT 后要重算 CRC）。两份实现迟早会漂，合并到一个 owner。
 */

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** @param {Uint8Array} bytes @returns {number} 无符号 32 位 */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
