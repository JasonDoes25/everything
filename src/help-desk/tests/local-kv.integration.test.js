import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { PostgresKV } from '../src/server/local-kv.js';

const enabled = !!process.env.DATABASE_URL;
const { Pool } = pg;

describe.skipIf(!enabled)('PostgreSQL KV adapter', () => {
  let pool;
  let kv;
  const prefix = `hd:kvtest${Date.now().toString(36)}:`;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    kv = new PostgresKV(pool);
    await kv.init();
  });

  afterAll(async () => {
    if (pool) {
      const page = await kv.list({ pattern: prefix, limit: 1000 });
      await Promise.all(page.items.map((key) => kv.del(key)));
      await pool.end();
    }
  });

  it('supports batch reads, paged prefix scans, atomic increments, updates and expiry', async () => {
    await kv.setMany([
      { key: `${prefix}a`, value: { n: 1 } },
      { key: `${prefix}b`, value: { n: 2 } },
      { key: `${prefix}c`, value: { n: 3 } },
    ]);
    expect(await kv.get(`${prefix}a`)).toEqual({ n: 1 });
    expect(await kv.get([`${prefix}a`, `${prefix}b`])).toEqual([{ n: 1 }, { n: 2 }]);

    const first = await kv.list({ pattern: prefix, limit: 2, returnValues: true });
    expect(first.items).toHaveLength(2);
    expect(first.cursor).toBeTruthy();
    const second = await kv.list({ pattern: prefix, limit: 2, cursor: first.cursor, returnValues: true });
    expect(second.items).toHaveLength(1);
    expect([...first.items, ...second.items].map((item) => item.key)).toEqual([
      `${prefix}a`, `${prefix}b`, `${prefix}c`,
    ]);

    expect(await kv.incr(`${prefix}counter`)).toBe(1);
    expect(await kv.incr(`${prefix}counter`)).toBe(2);
    expect(await kv.incr(`${prefix}stats`, { views: 1 })).toEqual({ views: 1 });
    expect(await kv.incr(`${prefix}stats`, { views: 1 })).toEqual({ views: 2 });

    await kv.set(`${prefix}profile`, { profile: { name: 'A' }, removeMe: true });
    await kv.update(`${prefix}profile`, { 'profile.name': 'B', 'profile.email': 'b@example.test' });
    expect(await kv.remove(`${prefix}profile`, 'removeMe')).toEqual({
      profile: { name: 'B', email: 'b@example.test' },
    });

    await kv.set(`${prefix}temporary`, 'expires');
    await kv.expire(`${prefix}temporary`, 1);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await kv.get(`${prefix}temporary`)).toBeNull();
  });
});
