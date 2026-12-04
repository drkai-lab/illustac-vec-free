// KV-backed store used by the Cloudflare Worker.

export class KVStore {
  constructor(kv) {
    this.kv = kv;
  }
  async get(key) {
    const v = await this.kv.get(key, 'json');
    return v ?? null;
  }
  async set(key, value, ttlSec) {
    const opts = ttlSec ? { expirationTtl: Math.max(60, Math.floor(ttlSec)) } : {};
    await this.kv.put(key, JSON.stringify(value), opts);
  }
  async delete(key) {
    await this.kv.delete(key);
  }
}
