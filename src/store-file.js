import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Simple JSON-file backed key/value store with TTL.
 * Values are JSON serializable. Good enough for a personal service.
 */
export class FileStore {
  constructor(file) {
    this.file = file;
    this.data = null;
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.data) return this.data;
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      this.data = JSON.parse(raw);
    } catch {
      this.data = { kv: {} };
    }
    if (!this.data.kv) this.data.kv = {};
    return this.data;
  }

  async persist() {
    const dir = path.dirname(this.file);
    await fs.mkdir(dir, { recursive: true });
    const tmp = this.file + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(this.data), 'utf8');
    await fs.rename(tmp, this.file);
  }

  async get(key) {
    const data = await this.load();
    const entry = data.kv[key];
    if (!entry) return null;
    if (entry.exp && entry.exp <= Date.now()) {
      delete data.kv[key];
      return null;
    }
    return entry.v;
  }

  async set(key, value, ttlSec) {
    const data = await this.load();
    data.kv[key] = {
      v: value,
      exp: ttlSec ? Date.now() + ttlSec * 1000 : null,
    };
    // Serialize writes.
    this.queue = this.queue.then(() => this.persist()).catch(() => {});
    await this.queue;
  }

  async delete(key) {
    const data = await this.load();
    delete data.kv[key];
    this.queue = this.queue.then(() => this.persist()).catch(() => {});
    await this.queue;
  }
}
