import { promises as fs } from "fs";
import path from "path";
import { Redis } from "@upstash/redis";
import { pgDelete, pgEnabled, pgGet, pgGetMany, pgSet } from "@/lib/store/pg";

/**
 * One storage facade for every Seer memory (accounts, action memory,
 * taught senders, decision cache, personal context, mail history,
 * profile, understanding, matters). JSON documents by key.
 *
 * Backend, in order of preference:
 * - Postgres (Supabase) when POSTGRES_URL exists — durable and queryable,
 *   the system of record. During the transition it DUAL-WRITES to Redis
 *   (so a rollback loses nothing) and, on a Postgres miss, reads through
 *   to Redis and backfills — existing data migrates lazily as it's touched.
 * - Upstash Redis when only the KV integration is present.
 * - Local .data/ files otherwise (dev).
 */

const DATA_DIR =
  process.env.SEER_DATA_DIR || path.join(process.cwd(), ".data");

let redis: Redis | null | undefined;

function getRedis(): Redis | null {
  if (redis !== undefined) return redis;
  const url =
    process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  redis =
    url && token
      ? new Redis({ url, token, automaticDeserialization: false })
      : null;
  return redis;
}

/** True when a durable backend (Postgres or Redis) is active. */
export function kvDurable(): boolean {
  return pgEnabled() || getRedis() !== null;
}

function fileFor(key: string) {
  const safe = key.toLowerCase().replace(/[^a-z0-9@._:-]/g, "_");
  return path.join(DATA_DIR, `${safe.replace(/:/g, "-")}.json`);
}

// ---- Redis helpers (also the transition mirror) ----------------------

async function redisGet<T>(key: string): Promise<T | null> {
  const r = getRedis();
  if (!r) return null;
  try {
    const raw = await r.get<string>(`seer:${key}`);
    return raw == null ? null : (JSON.parse(raw) as T);
  } catch (e) {
    console.error("[seer] redis get failed:", key, e instanceof Error ? e.message : e);
    return null;
  }
}

async function redisGetMany<T>(keys: string[]): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  const r = getRedis();
  if (!r || keys.length === 0) return out;
  try {
    const raws = await r.mget<(string | null)[]>(keys.map((k) => `seer:${k}`));
    keys.forEach((key, i) => {
      const raw = raws[i];
      if (raw != null) out.set(key, JSON.parse(raw) as T);
    });
  } catch (e) {
    console.error("[seer] redis mget failed:", e instanceof Error ? e.message : e);
  }
  return out;
}

async function redisSet<T>(
  key: string,
  value: T,
  opts?: { ttlSeconds?: number },
): Promise<void> {
  const r = getRedis();
  if (!r) return;
  try {
    const raw = JSON.stringify(value);
    if (opts?.ttlSeconds) await r.set(`seer:${key}`, raw, { ex: opts.ttlSeconds });
    else await r.set(`seer:${key}`, raw);
  } catch (e) {
    console.error("[seer] redis set failed:", key, e instanceof Error ? e.message : e);
  }
}

async function fileGet<T>(key: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(fileFor(key), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function fileSet<T>(key: string, value: T): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(fileFor(key), JSON.stringify(value), "utf8");
}

// ---- Public facade ---------------------------------------------------

export async function kvGet<T>(key: string): Promise<T | null> {
  if (pgEnabled()) {
    try {
      const hit = await pgGet<T>(key);
      if (hit !== null) return hit;
      // Miss in Postgres: fall through to Redis and backfill so existing
      // data migrates the first time it's read.
      const fromRedis = await redisGet<T>(key);
      if (fromRedis !== null) {
        pgSet(key, fromRedis).catch(() => {});
        return fromRedis;
      }
      return null;
    } catch (e) {
      console.error("[seer] pg get failed, falling back:", key, e instanceof Error ? e.message : e);
      return (await redisGet<T>(key)) ?? (await fileGet<T>(key));
    }
  }
  if (getRedis()) return redisGet<T>(key);
  return fileGet<T>(key);
}

/** kvGet for many keys at once; keys without a value are absent from the map. */
export async function kvGetMany<T>(keys: string[]): Promise<Map<string, T>> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return new Map();
  if (pgEnabled()) {
    try {
      const hits = await pgGetMany<T>(unique);
      const misses = unique.filter((k) => !hits.has(k));
      if (misses.length > 0) {
        for (const [k, v] of await redisGetMany<T>(misses)) {
          hits.set(k, v);
          pgSet(k, v).catch(() => {});
        }
      }
      return hits;
    } catch (e) {
      console.error("[seer] pg get many failed, falling back:", e instanceof Error ? e.message : e);
      if (getRedis()) return redisGetMany<T>(unique);
    }
  } else if (getRedis()) {
    return redisGetMany<T>(unique);
  }
  const out = new Map<string, T>();
  await Promise.all(
    unique.map(async (k) => {
      const v = await fileGet<T>(k);
      if (v !== null) out.set(k, v);
    }),
  );
  return out;
}

export async function kvSet<T>(
  key: string,
  value: T,
  opts?: { ttlSeconds?: number },
): Promise<void> {
  if (pgEnabled()) {
    try {
      await pgSet(key, value, opts);
      // Mirror to Redis during the transition so a rollback loses nothing.
      redisSet(key, value, opts).catch(() => {});
      return;
    } catch (e) {
      console.error("[seer] pg set failed, falling back:", key, e instanceof Error ? e.message : e);
      if (getRedis()) return redisSet(key, value, opts);
      return fileSet(key, value);
    }
  }
  if (getRedis()) return redisSet(key, value, opts);
  return fileSet(key, value);
}

export async function kvDelete(key: string): Promise<void> {
  if (pgEnabled()) {
    try {
      await pgDelete(key);
    } catch (e) {
      console.error("[seer] pg del failed:", key, e instanceof Error ? e.message : e);
    }
  }
  const r = getRedis();
  if (r) {
    try {
      await r.del(`seer:${key}`);
    } catch (e) {
      console.error("[seer] redis del failed:", key, e instanceof Error ? e.message : e);
    }
  }
  if (!pgEnabled() && !r) await fs.unlink(fileFor(key)).catch(() => {});
}

/** Normalized account key fragment shared by all per-account stores. */
export function accountKey(accountEmail: string): string {
  return accountEmail.toLowerCase().trim();
}
