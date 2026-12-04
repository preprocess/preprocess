// Better Auth secondaryStorage on a SQLite-backed Durable Object. Each
// method runs synchronously against the object's SQLite, so getAndDelete and
// increment are atomic, which the SecondaryStorage contract in
// @better-auth/core 1.7.29 requires and Workers KV cannot give.
import { DurableObject } from "cloudflare:workers";

export class AuthStore extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.storage.sql.exec(
      "create table if not exists kv (key text primary key, value text not null, expires_at integer)",
    );
  }

  #live(key: string) {
    const row = this.ctx.storage.sql
      .exec("select value, expires_at from kv where key = ?", key)
      .toArray()[0];
    if (!row) return null;
    if (row.expires_at !== null && (row.expires_at as number) <= Date.now()) {
      this.ctx.storage.sql.exec("delete from kv where key = ?", key);
      return null;
    }
    return row.value as string;
  }

  get(key: string) {
    return this.#live(key);
  }

  getAndDelete(key: string) {
    const value = this.#live(key);
    if (value !== null) this.ctx.storage.sql.exec("delete from kv where key = ?", key);
    return value;
  }

  increment(key: string, ttl: number) {
    const current = this.#live(key);
    if (current === null) {
      this.set(key, "1", ttl);
      return 1;
    }
    const next = Number(current) + 1;
    this.ctx.storage.sql.exec("update kv set value = ? where key = ?", String(next), key);
    return next;
  }

  set(key: string, value: string, ttl?: number) {
    this.ctx.storage.sql.exec(
      "insert into kv (key, value, expires_at) values (?, ?, ?) on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at",
      key,
      value,
      ttl ? Date.now() + ttl * 1000 : null,
    );
  }

  delete(key: string) {
    this.ctx.storage.sql.exec("delete from kv where key = ?", key);
  }
}
