import { KVStore } from './store.js';
import { handleApi } from './api.js';

function bool(v, def) {
  if (v === undefined || v === null || v === '') return def;
  return /^(1|true|yes|on)$/i.test(String(v));
}

export default {
  async fetch(request, env, ctx) {
    // core.js reads configuration through process.env; expose Worker vars there.
    // mail.tm blocks Workers, so default to Guerrilla Mail on the edge.
    if (typeof globalThis.process === 'undefined') {
      globalThis.process = { env: { ...env, MAIL_PROVIDER: env.MAIL_PROVIDER || 'guerrilla' } };
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const store = new KVStore(env.AC_KV);
      return handleApi(request, {
        store,
        accessKey: env.ACCESS_KEY || '',
        autoRegister: bool(env.AUTO_REGISTER, true),
        log: (...args) => console.log(...args),
      });
    }
    return env.ASSETS.fetch(request);
  },
};
