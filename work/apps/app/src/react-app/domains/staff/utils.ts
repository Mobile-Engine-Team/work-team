// 使用 import.meta.glob 导入图片。

import CryptoJS from 'crypto-js';

import otherAvatarUrl from './assets/newAvatar/其他.png';

/** 新头像目录：随机取一张 */
const newAvatarModules = import.meta.glob('./assets/newAvatar/*', { eager: true });
const newAvatarUrls: string[] = [];
for (const path in newAvatarModules) {
  newAvatarUrls.push((newAvatarModules[path] as any).default);
}

/** 从新头像目录随机获取一张图片 URL */
export const getRandomNewAvatarUrl = (): string => {
  if (newAvatarUrls.length === 0) {
    return otherAvatarUrl || '';
  }
  const randomIndex = Math.floor(Math.random() * newAvatarUrls.length);
  return newAvatarUrls[randomIndex];
};

/** 字符串 → 32 位稳定哈希（FNV-1a）。同一字符串每次结果一致。 */
function hash32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** 由哈希种子驱动的小型伪随机数生成器（mulberry32），保证同种子输出序列一致。 */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * agentId 对应的确定性头像 URL：同一 agent 每次、跨会话、跨用户都取同一张，
 * 且不缓存、无内存增长。字符串/数字输入统一处理，避免同 agent 双条目。
 */
export const getAvatarUrlForAgent = (agentId: number | string): string => {
  if (newAvatarUrls.length === 0) {
    return otherAvatarUrl || '';
  }
  const seed = hash32(String(agentId));
  const random = mulberry32(seed);
  const randomIndex = Math.floor(random() * newAvatarUrls.length);
  return newAvatarUrls[randomIndex];
};

/**
 * AES-128-ECB 加密，迁移自 Vue 版 `src/ts/utils/encrypt/aes_new/aes.ts`。
 *
 * 只搬了数智员工工作输入用到的 `encryptNodeVersion`（密码参数提交前加密）。
 * key 的处理刻意保持与 Vue 版逐字节一致 —— 后端解密依赖同一套填充规则，
 * 换成 `padEnd` 之类的写法会在多字节字符 key 上得出不同结果。
 */

/** 字符串 → UTF-8 字节数组。等价 Vue 版的 `str2UTF8`。 */
function str2UTF8(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0x010000 && c <= 0x10ffff) {
      bytes.push(((c >> 18) & 0x07) | 0xf0);
      bytes.push(((c >> 12) & 0x3f) | 0x80);
      bytes.push(((c >> 6) & 0x3f) | 0x80);
      bytes.push((c & 0x3f) | 0x80);
    } else if (c >= 0x000800 && c <= 0x00ffff) {
      bytes.push(((c >> 12) & 0x0f) | 0xe0);
      bytes.push(((c >> 6) & 0x3f) | 0x80);
      bytes.push((c & 0x3f) | 0x80);
    } else if (c >= 0x000080 && c <= 0x0007ff) {
      bytes.push(((c >> 6) & 0x1f) | 0xc0);
      bytes.push((c & 0x3f) | 0x80);
    } else {
      bytes.push(c & 0xff);
    }
  }
  return bytes;
}

/** UTF-8 字节数组 → 字符串。等价 Vue 版的 `UTF8ToStr`。 */
function UTF8ToStr(arr: number[]): string {
  let val = "";
  arr.forEach((item) => {
    if (item < 127) {
      val += String.fromCharCode(item);
    } else {
      val += "%" + item.toString(16).toUpperCase();
    }
  });
  try {
    return decodeURI(val);
  } catch {
    return val;
  }
}

/**
 * AES-128-ECB + Pkcs7 加密，输出 base64。
 *
 * key 先转 UTF-8 字节，再循环填充到 16 字节 —— 等价 Node 的
 * `Buffer.alloc(16, key, 'utf8')`，也是 Vue 版注释里强调的「和 Node 版结果 100% 一致」。
 */
export function encryptNodeVersion(data: string, key: string): string {
  const keyUtf8 = str2UTF8(key);
  const buf3: number[] = [];
  for (let i = 0; i < 16; i++) {
    buf3[i] = keyUtf8[i % keyUtf8.length] || 0;
  }
  const keyWordArray = CryptoJS.enc.Utf8.parse(UTF8ToStr(buf3));
  const dataWordArray = CryptoJS.enc.Utf8.parse(data);

  return CryptoJS.AES.encrypt(dataWordArray, keyWordArray, {
    mode: CryptoJS.mode.ECB,
    padding: CryptoJS.pad.Pkcs7,
  }).toString();
}

/** 与 {@link encryptNodeVersion} 对应的解密；解密失败返回空串（同 Vue 版）。 */
export function decryptNodeVersion(data: string, key: string): string {
  try {
    const keyUtf8 = str2UTF8(key);
    const buf3: number[] = [];
    for (let i = 0; i < 16; i++) {
      buf3[i] = keyUtf8[i % keyUtf8.length] || 0;
    }
    const keyWordArray = CryptoJS.enc.Utf8.parse(UTF8ToStr(buf3));

    return CryptoJS.AES.decrypt(data, keyWordArray, {
      mode: CryptoJS.mode.ECB,
      padding: CryptoJS.pad.Pkcs7,
    }).toString(CryptoJS.enc.Utf8);
  } catch {
    return "";
  }
}