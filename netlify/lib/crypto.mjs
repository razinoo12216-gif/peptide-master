import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const keyBytes = key => {
  const k = Buffer.from(key || '', 'base64');
  if (k.length !== 32) throw new Error('PREMIUM_KEY must be 32 bytes, base64 encoded');
  return k;
};

// The tab id is authenticated too, so one tab's blob can't be passed off as another's.
export function encryptTab(id, html, key) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyBytes(key), iv).setAAD(Buffer.from(id));
  const data = Buffer.concat([c.update(html, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}

export function decryptTab(id, blob, key) {
  const b = Buffer.from(blob, 'base64');
  const d = createDecipheriv('aes-256-gcm', keyBytes(key), b.subarray(0, 12))
    .setAAD(Buffer.from(id))
    .setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

export function safeEqual(a, b) {
  const h = s => createHash('sha256').update(String(s)).digest();
  return timingSafeEqual(h(a), h(b));
}
