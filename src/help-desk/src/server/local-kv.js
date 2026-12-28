import { randomBytes } from 'node:crypto';

function clone(value) {
  return value === undefined ? null : structuredClone(value);
}

function assignPath(target, path, value) {
  const parts = path.split('.').filter(Boolean);
  if (!parts.length) return;
  let node = target;
  for (const part of parts.slice(0, -1)) {
    if (!node[part] || typeof node[part] !== 'object' || Array.isArray(node[part])) node[part] = {};
    node = node[part];
  }
  node[parts.at(-1)] = clone(value);
}

/** PostgreSQL-backed adapter for the small KV interface used by the existing helpdesk domain. */
export class PostgresKV {
  constructor(pool) {
    this.pool = pool;
  }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS helpdesk_kv (
        key text PRIMARY KEY,
        value jsonb NOT NULL,
        expires_at bigint
      );
      CREATE INDEX IF NOT EXISTS helpdesk_kv_expiry_idx ON helpdesk_kv (expires_at)
      WHERE expires_at IS NOT NULL;
    `);
  }

  async get(key) {
    if (Array.isArray(key)) return Promise.all(key.map((k) => this.get(k)));
    const { rows } = await this.pool.query(
      'SELECT value FROM helpdesk_kv WHERE key = $1 AND (expires_at IS NULL OR expires_at > $2)',
      [key, Date.now()],
    );
    return rows[0]?.value ?? null;
  }

  async list({ pattern, cursor, limit = 500, reverse = false, returnValues = false } = {}) {
    if (typeof pattern !== 'string' || !/^hd:[^:*]+:/.test(pattern)) throw new Error('A listing needs a desk key prefix');
    const op = reverse ? '<' : '>';
    const order = reverse ? 'DESC' : 'ASC';
    const args = [pattern.replace(/[\\%_]/g, (m) => `\\${m}`) + '%', Date.now()];
    let where = 'key LIKE $1 ESCAPE \'\\\\\' AND (expires_at IS NULL OR expires_at > $2)';
    if (cursor) {
      args.push(cursor);
      where += ` AND key ${op} $3`;
    }
    args.push(Math.min(Math.max(Number(limit) || 500, 1), 1000) + 1);
    const { rows } = await this.pool.query(
      `SELECT key${returnValues ? ', value' : ''} FROM helpdesk_kv WHERE ${where} ORDER BY key ${order} LIMIT $${args.length}`,
      args,
    );
    const more = rows.length > args.at(-1) - 1;
    const page = rows.slice(0, args.at(-1) - 1);
    return {
      items: page.map((r) => returnValues ? { key: r.key, value: r.value } : r.key),
      cursor: more && page.length ? page.at(-1).key : null,
    };
  }

  async set(key, value, expireAt) {
    if (Array.isArray(key)) return this.setMany(key);
    const expires = expireAt ? Number(expireAt) * 1000 : null;
    await this.pool.query(
      `INSERT INTO helpdesk_kv(key,value,expires_at) VALUES($1,$2::jsonb,$3)
       ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, expires_at=EXCLUDED.expires_at`,
      [key, JSON.stringify(value), expires],
    );
    return true;
  }

  async setMany(items) {
    if (!items.length) return true;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of items) {
        await client.query(
          `INSERT INTO helpdesk_kv(key,value,expires_at) VALUES($1,$2::jsonb,$3)
           ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, expires_at=EXCLUDED.expires_at`,
          [item.key, JSON.stringify(item.value), item.expireAt ? Number(item.expireAt) * 1000 : null],
        );
      }
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async update(key, paths) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        'SELECT value FROM helpdesk_kv WHERE key=$1 FOR UPDATE',
        [key],
      );
      const value = rows[0]?.value && typeof rows[0].value === 'object' ? clone(rows[0].value) : {};
      for (const [path, next] of Object.entries(paths || {})) assignPath(value, path, next);
      await client.query(
        `INSERT INTO helpdesk_kv(key,value) VALUES($1,$2::jsonb)
         ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`,
        [key, JSON.stringify(value)],
      );
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async incr(key, amount = 1) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query('SELECT value FROM helpdesk_kv WHERE key=$1 FOR UPDATE', [key]);
      let value = rows[0]?.value;
      if (amount && typeof amount === 'object' && !Array.isArray(amount)) {
        value = value && typeof value === 'object' ? clone(value) : {};
        for (const [field, by] of Object.entries(amount)) value[field] = (Number(value[field]) || 0) + (Number(by) || 0);
      } else {
        value = (Number(value) || 0) + Number(amount || 1);
      }
      await client.query(
        `INSERT INTO helpdesk_kv(key,value) VALUES($1,$2::jsonb)
         ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`,
        [key, JSON.stringify(value)],
      );
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async remove(key, ...paths) {
    const value = clone(await this.get(key)) || {};
    for (const path of paths) {
      const parts = String(path).split('.');
      const last = parts.pop();
      const parent = parts.reduce((node, part) => node && typeof node === 'object' ? node[part] : null, value);
      if (parent && typeof parent === 'object') delete parent[last];
    }
    await this.set(key, value);
    return value;
  }

  async del(key) {
    await this.pool.query('DELETE FROM helpdesk_kv WHERE key=$1', [key]);
    return true;
  }

  async expire(key, seconds) {
    await this.pool.query('UPDATE helpdesk_kv SET expires_at=$2 WHERE key=$1', [key, Date.now() + Number(seconds) * 1000]);
    return true;
  }
}
