/**
 * Spec: a cheap-model classification that still needs a strong review must not
 * be filed when the strong-model budget refuses the second call.
 *
 * The scheduled reader (readBatch → readConversation → createReaderRouter)
 * asks withinDailyBudget before the strong call. Call ceiling and dollar cap
 * both come back through that one check. These tests exhaust each one with
 * real model_usage rows and then deliver mail the cheap model files as a new
 * matter, a continuation of an open matter, a matter connection, or a delete
 * that already carries a protective fact.
 *
 * While the router keeps the cheap answer, this file fails. It passes when
 * that mail is left without a current decision, with no matter, link, or
 * yield written. An unprotected delete (no escalation reason) is still filed
 * from the cheap model. A read that still has strong budget files the strong
 * model's answer.
 */
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { startTestDb } from "./v2-testdb.mts";
import { upsertAccount, upsertUser } from "../src/lib/v2/db/accounts.ts";
import type { AccountId } from "../src/lib/v2/db/types.ts";
import { clearContextInputCache } from "../src/lib/v2/intelligence/context-loader.ts";
import {
  createReaderRouter,
  type ModelCallResult,
  type RoutedTier,
} from "../src/lib/v2/intelligence/model.ts";
import {
  recordModelUsage,
  withinDailyBudget,
  withinDailyCallLimit,
  withinDailySpendLimit,
} from "../src/lib/v2/intelligence/model-usage.ts";
import { conversationsNeedingRead } from "../src/lib/v2/intelligence/queue.ts";
import { readBatch } from "../src/lib/v2/intelligence/read-batch.ts";
import type { ReadResult } from "../src/lib/v2/intelligence/schema.ts";

const OWN = "conall@rditrials.com";
const ENV_KEYS = [
  "SEER_FAST_DAILY_CALL_LIMIT",
  "SEER_STRONG_DAILY_CALL_LIMIT",
  "SEER_DAILY_SPEND_LIMIT_USD",
] as const;

const matterRead: ReadResult = {
  home: "matter",
  summary: "Tosoh amendment awaiting countersignature",
  rationale: "The sender asked Conall to countersign the amendment.",
  owner: "you",
  ask: "Countersign the Tosoh contract amendment",
  obligation: true,
  matterRef: "Tosoh contract amendment",
  yields: [],
  evidence: [],
};

const connectionRead: ReadResult = {
  home: "delete",
  summary: "Industry newsletter",
  rationale: "Disposable once the Roche item is captured.",
  owner: "nobody",
  ask: "nothing — informational",
  obligation: false,
  yields: [
    {
      kind: "matter_connection",
      matterRef: "Roche anti-TPO study",
      headline: "FDA cleared Roche anti-TPO assays",
    },
  ],
  evidence: [],
};

const knownSenderDelete: ReadResult = {
  home: "delete",
  summary: "Note from a known partner",
  rationale: "Treated as disposable.",
  owner: "nobody",
  ask: "nothing — informational",
  obligation: false,
  yields: [],
  evidence: [],
};

const plainDelete: ReadResult = {
  home: "delete",
  summary: "Unrelated newsletter",
  rationale: "No connection to the business.",
  owner: "nobody",
  ask: "nothing — informational",
  obligation: false,
  yields: [],
  evidence: [],
};

const strongArchive: ReadResult = {
  ...matterRead,
  home: "record",
  summary: "Strong review kept this off Atlas",
  rationale: "Not live work after the second read.",
  owner: "them",
  ask: "nothing — informational",
  obligation: false,
  matterRef: undefined,
  yields: [],
};

function modelResult(
  output: ReadResult,
  costUsd: string,
): ModelCallResult {
  return {
    output,
    usage: {
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
    },
    providerMetadata: {
      gateway: { generationId: "gen_budget_test", cost: costUsd },
    },
    latencyMs: 5,
  };
}

function routerFor(
  fast: ReadResult,
  strong: ReadResult,
  costUsd: string,
) {
  const calls: RoutedTier[] = [];
  const router = createReaderRouter({
    call: async (_model, tier) => {
      calls.push(tier);
      const output = tier === "fast" ? fast : strong;
      return modelResult(output, costUsd);
    },
  });
  return { router, calls };
}

async function addInbox(
  pool: Pool,
  accountId: AccountId,
  providerId: string,
  subject: string,
  fromEmail: string,
  body: string,
): Promise<string> {
  const row = await pool.query<{ id: string }>(
    `insert into seer.conversations
       (account_id, provider_conversation_id, subject, folders, last_message_at)
     values ($1, $2, $3, array['inbox'], now())
     returning id`,
    [accountId, providerId, subject],
  );
  const id = row.rows[0].id;
  await pool.query(
    `insert into seer.messages
       (account_id, conversation_id, provider_message_id, from_email, to_emails,
        sent_at, body_text, snippet, is_unread, is_outgoing)
     values ($1, $2, $3, $4, array[$5], now(), $6, $7, true, false)`,
    [accountId, id, `${providerId}-m`, fromEmail, OWN, body, body.slice(0, 80)],
  );
  return id;
}

async function effects(pool: Pool, accountId: AccountId, conversationId: string) {
  const decisions = await pool.query<{ n: number; home: string | null }>(
    `select count(*)::int as n, max(home) as home
       from seer.conversation_decisions
      where conversation_id = $1`,
    [conversationId],
  );
  const links = await pool.query<{ n: number }>(
    `select count(*)::int as n
       from seer.matter_conversations
      where conversation_id = $1`,
    [conversationId],
  );
  const yields = await pool.query<{ n: number; matter_id: string | null }>(
    `select count(*)::int as n, max(matter_id::text) as matter_id
       from seer.yields
      where conversation_id = $1`,
    [conversationId],
  );
  const matters = await pool.query<{ n: number }>(
    `select count(*)::int as n from seer.matters where account_id = $1`,
    [accountId],
  );
  return {
    decisions: decisions.rows[0].n,
    home: decisions.rows[0].home,
    links: links.rows[0].n,
    yields: yields.rows[0].n,
    yieldMatterId: yields.rows[0].matter_id,
    matters: matters.rows[0].n,
  };
}

function snapshotEnv(): Record<(typeof ENV_KEYS)[number], string | undefined> {
  return {
    SEER_FAST_DAILY_CALL_LIMIT: process.env.SEER_FAST_DAILY_CALL_LIMIT,
    SEER_STRONG_DAILY_CALL_LIMIT: process.env.SEER_STRONG_DAILY_CALL_LIMIT,
    SEER_DAILY_SPEND_LIMIT_USD: process.env.SEER_DAILY_SPEND_LIMIT_USD,
  };
}

function restoreEnv(
  saved: Record<(typeof ENV_KEYS)[number], string | undefined>,
) {
  for (const key of ENV_KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function budgetEnv(limits: {
  fast: string;
  strong: string;
  spend?: string;
}) {
  process.env.SEER_FAST_DAILY_CALL_LIMIT = limits.fast;
  process.env.SEER_STRONG_DAILY_CALL_LIMIT = limits.strong;
  if (limits.spend === undefined) delete process.env.SEER_DAILY_SPEND_LIMIT_USD;
  else process.env.SEER_DAILY_SPEND_LIMIT_USD = limits.spend;
}

const savedEnv = snapshotEnv();
const db = await startTestDb();
const failures: string[] = [];

async function check(name: string, fn: () => Promise<void>) {
  clearContextInputCache();
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.push(`${name}: ${message}`);
    console.error(`FAIL ${name}: ${message}`);
  }
}

try {
  const userId = await upsertUser(OWN);

  async function account(email: string): Promise<AccountId> {
    return upsertAccount({ userId, provider: "microsoft", email });
  }

  await check(
    "call ceiling: new matter that passes promotion is not created",
    async () => {
      budgetEnv({ fast: "100", strong: "1" });
      const accountId = await account("ceiling-new@rditrials.com");
      await recordModelUsage({
        accountId,
        tier: "strong",
        model: "anthropic/claude-sonnet-4.6",
        escalationReasons: ["proposed_matter"],
        latencyMs: 10,
        costUsd: 0.01,
      });
      assert.equal(await withinDailyBudget(accountId, "fast"), true);
      assert.equal(await withinDailyCallLimit(accountId, "strong"), false);
      assert.equal(await withinDailyBudget(accountId, "strong"), false);

      const conversationId = await addInbox(
        db.pool,
        accountId,
        "ceiling-new",
        "Tosoh contract amendment",
        "legal@tosoh.com",
        "Hi Conall, please countersign the Tosoh contract amendment today.",
      );
      const before = await effects(db.pool, accountId, conversationId);
      const { router, calls } = routerFor(matterRead, strongArchive, "0.01");
      const batch = await readBatch(accountId, OWN, router, {
        limit: 10,
        concurrency: 1,
      });

      const after = await effects(db.pool, accountId, conversationId);
      assert.deepEqual(calls, ["fast"], "strong review was refused by the call ceiling");
      assert.equal(
        batch.decided,
        0,
        `filed home=${after.home} matters=${after.matters} links=${after.links} yields=${after.yields}`,
      );
      assert.equal(batch.failed, 1);
      assert.equal(after.decisions, 0, `cheap home was filed as ${after.home}`);
      assert.equal(after.links, 0);
      assert.equal(after.yields, 0);
      assert.equal(after.matters, before.matters);

      await db.pool.query(
        `update seer.model_usage
            set created_at = now() - interval '20 minutes'
          where conversation_id = $1`,
        [conversationId],
      );
      const queued = await conversationsNeedingRead(accountId);
      assert.ok(
        queued.some((id) => String(id) === conversationId),
        "a later run must still be able to verify the thread",
      );
    },
  );

  await check(
    "call ceiling: open matter is not extended",
    async () => {
      budgetEnv({ fast: "100", strong: "1" });
      const accountId = await account("ceiling-live@rditrials.com");
      await recordModelUsage({
        accountId,
        tier: "strong",
        model: "anthropic/claude-sonnet-4.6",
        escalationReasons: ["live_matter"],
        latencyMs: 10,
        costUsd: 0.01,
      });
      const matter = await db.pool.query<{ id: string }>(
        `insert into seer.matters (account_id, title, org_unit)
         values ($1, 'Tosoh contract amendment', 'tosoh')
         returning id`,
        [accountId],
      );
      const conversationId = await addInbox(
        db.pool,
        accountId,
        "ceiling-live",
        "Tosoh contract amendment",
        "legal@tosoh.com",
        "Hi Conall, please countersign the Tosoh contract amendment today.",
      );
      const { router, calls } = routerFor(matterRead, strongArchive, "0.01");
      const batch = await readBatch(accountId, OWN, router, {
        limit: 10,
        concurrency: 1,
      });
      const after = await effects(db.pool, accountId, conversationId);
      assert.deepEqual(calls, ["fast"]);
      assert.equal(
        batch.decided,
        0,
        `filed home=${after.home} matters=${after.matters} links=${after.links} yields=${after.yields}`,
      );
      assert.equal(batch.failed, 1);
      assert.equal(after.decisions, 0, `cheap home was filed as ${after.home}`);
      assert.equal(after.links, 0, "conversation was linked onto the open matter");
      assert.equal(after.matters, 1);
      assert.notEqual(after.home, "matter");
      const linked = await db.pool.query<{ n: number }>(
        `select count(*)::int as n
           from seer.matter_conversations
          where matter_id = $1`,
        [matter.rows[0].id],
      );
      assert.equal(linked.rows[0].n, 0);
    },
  );

  await check(
    "call ceiling: matter connection is not attached",
    async () => {
      budgetEnv({ fast: "100", strong: "1" });
      const accountId = await account("ceiling-yield@rditrials.com");
      await recordModelUsage({
        accountId,
        tier: "strong",
        model: "anthropic/claude-sonnet-4.6",
        escalationReasons: ["matter_connection"],
        latencyMs: 10,
        costUsd: 0.01,
      });
      const matter = await db.pool.query<{ id: string }>(
        `insert into seer.matters (account_id, title, org_unit)
         values ($1, 'Roche anti-TPO study', 'roche')
         returning id`,
        [accountId],
      );
      const conversationId = await addInbox(
        db.pool,
        accountId,
        "ceiling-yield",
        "Daily News: FDA clears assays",
        "newsletters@360dx.com",
        "FDA cleared new Roche anti-TPO assays this month.",
      );
      const { router, calls } = routerFor(connectionRead, strongArchive, "0.01");
      const batch = await readBatch(accountId, OWN, router, {
        limit: 10,
        concurrency: 1,
      });
      const after = await effects(db.pool, accountId, conversationId);
      assert.deepEqual(calls, ["fast"]);
      assert.equal(
        batch.decided,
        0,
        `filed home=${after.home} matters=${after.matters} links=${after.links} yields=${after.yields} yieldMatter=${after.yieldMatterId}`,
      );
      assert.equal(batch.failed, 1);
      assert.equal(after.decisions, 0, `cheap home was filed as ${after.home}`);
      assert.equal(after.yields, 0);
      assert.equal(after.links, 0);
      assert.notEqual(after.yieldMatterId, matter.rows[0].id);
    },
  );

  await check(
    "call ceiling: delete with a protective fact is not filed",
    async () => {
      budgetEnv({ fast: "100", strong: "1" });
      const accountId = await account("ceiling-delete@rditrials.com");
      await recordModelUsage({
        accountId,
        tier: "strong",
        model: "anthropic/claude-sonnet-4.6",
        escalationReasons: ["delete_known_sender"],
        latencyMs: 10,
        costUsd: 0.01,
      });
      await db.pool.query(
        `insert into seer.people (account_id, email, tier)
         values ($1, 'contact@partner.com', 'known')`,
        [accountId],
      );
      const conversationId = await addInbox(
        db.pool,
        accountId,
        "ceiling-delete",
        "Numbers",
        "contact@partner.com",
        "Sharing the latest figures for your files.",
      );
      const { router, calls } = routerFor(knownSenderDelete, strongArchive, "0.01");
      const batch = await readBatch(accountId, OWN, router, {
        limit: 10,
        concurrency: 1,
      });
      const after = await effects(db.pool, accountId, conversationId);
      assert.deepEqual(calls, ["fast"]);
      assert.equal(
        batch.decided,
        0,
        `filed home=${after.home} matters=${after.matters} links=${after.links} yields=${after.yields}`,
      );
      assert.equal(batch.failed, 1);
      assert.equal(
        after.decisions,
        0,
        `protective delete was filed as ${after.home}`,
      );
      assert.equal(after.yields, 0);
      assert.equal(after.links, 0);
    },
  );

  await check(
    "dollar cap: cheap matter is not filed when the fast call crosses the cap",
    async () => {
      budgetEnv({ fast: "100", strong: "50", spend: "1" });
      const accountId = await account("spend-cap@rditrials.com");
      await recordModelUsage({
        accountId,
        tier: "strong",
        model: "anthropic/claude-sonnet-4.6",
        escalationReasons: ["proposed_matter"],
        latencyMs: 10,
        costUsd: 0.4,
      });
      assert.equal(await withinDailyCallLimit(accountId, "strong"), true);
      assert.equal(await withinDailySpendLimit(accountId), true);
      assert.equal(await withinDailyBudget(accountId, "strong"), true);
      assert.equal(await withinDailyBudget(accountId, "fast"), true);

      const conversationId = await addInbox(
        db.pool,
        accountId,
        "spend-cap",
        "Tosoh contract amendment",
        "legal@tosoh.com",
        "Hi Conall, please countersign the Tosoh contract amendment today.",
      );
      const before = await effects(db.pool, accountId, conversationId);
      const { router, calls } = routerFor(matterRead, strongArchive, "0.70");
      const batch = await readBatch(accountId, OWN, router, {
        limit: 10,
        concurrency: 1,
      });
      const after = await effects(db.pool, accountId, conversationId);

      assert.equal(
        await withinDailyCallLimit(accountId, "strong"),
        true,
        "the dollar cap must be what refused the strong call",
      );
      assert.equal(await withinDailySpendLimit(accountId), false);
      assert.deepEqual(calls, ["fast"]);
      assert.equal(
        batch.decided,
        0,
        `filed home=${after.home} matters=${after.matters} links=${after.links} yields=${after.yields}`,
      );
      assert.equal(batch.failed, 1);
      assert.equal(after.decisions, 0, `cheap home was filed as ${after.home}`);
      assert.equal(after.links, 0);
      assert.equal(after.yields, 0);
      assert.equal(after.matters, before.matters);
    },
  );

  await check(
    "call ceiling: unprotected delete is still filed from the cheap model",
    async () => {
      budgetEnv({ fast: "100", strong: "1" });
      const accountId = await account("ceiling-plain@rditrials.com");
      await recordModelUsage({
        accountId,
        tier: "strong",
        model: "anthropic/claude-sonnet-4.6",
        escalationReasons: [],
        latencyMs: 10,
        costUsd: 0.01,
      });
      const conversationId = await addInbox(
        db.pool,
        accountId,
        "ceiling-plain",
        "Weekly lab digest",
        "newsletters@labmanager.com",
        "A metallurgy note about stainless steel and water.",
      );
      const { router, calls } = routerFor(plainDelete, strongArchive, "0.01");
      const batch = await readBatch(accountId, OWN, router, {
        limit: 10,
        concurrency: 1,
      });
      const after = await effects(db.pool, accountId, conversationId);
      assert.deepEqual(calls, ["fast"]);
      assert.equal(batch.decided, 1);
      assert.equal(batch.failed, 0);
      assert.equal(after.decisions, 1);
      assert.equal(after.home, "delete");
      assert.equal(after.matters, 0);
      assert.equal(after.yields, 0);
    },
  );

  await check(
    "strong budget remaining: the strong answer is what gets filed",
    async () => {
      budgetEnv({ fast: "100", strong: "10" });
      const accountId = await account("budget-open@rditrials.com");
      const conversationId = await addInbox(
        db.pool,
        accountId,
        "budget-open",
        "Tosoh contract amendment",
        "legal@tosoh.com",
        "Hi Conall, please countersign the Tosoh contract amendment today.",
      );
      const { router, calls } = routerFor(matterRead, strongArchive, "0.01");
      const batch = await readBatch(accountId, OWN, router, {
        limit: 10,
        concurrency: 1,
      });
      const after = await effects(db.pool, accountId, conversationId);
      assert.deepEqual(calls, ["fast", "strong"]);
      assert.equal(batch.decided, 1);
      assert.equal(batch.failed, 0);
      assert.equal(after.home, "record");
      assert.equal(after.matters, 0);
      assert.equal(after.links, 0);
    },
  );
} finally {
  restoreEnv(savedEnv);
  await db.stop();
}

if (failures.length > 0) {
  console.error(`v2-strong-budget-fail-closed: ${failures.length} failed`);
  process.exit(1);
}
console.log("v2-strong-budget-fail-closed: OK");
