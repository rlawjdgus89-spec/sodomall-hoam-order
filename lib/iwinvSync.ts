import { collectIwinvRawRows, iwinvBase, type IwinvCredentials } from "./iwinv";
import { importIwinvRows } from "./iwinvImport";
import { getState, newId, saveState } from "./store";
import type { StoreState } from "./types";

/**
 * 소도몰 장부(`sodomall1.iwinv.net`) **자동 연동**.
 *
 * 사장님이 `/admin`에서 지점 계정(0011 + 비밀번호)을 한 번 저장해 두면,
 * 이후에는 손님 조회(`/api/orders/lookup`)나 사장님 화면(`/api/admin/orders`)이
 * 열릴 때 **마지막 동기화로부터 10분이 지났으면** 서버가 스스로 장부를 다시 받아 옵니다.
 * (Vercel Hobby 무료 플랜에는 주기 실행(cron)을 촘촘히 돌릴 수 없어, 요청이 올 때
 *  쿨타임을 보고 맞추는 방식입니다.)
 *
 * - **동시 중복 방지**: Upstash에 짧은 락(기본 60초)을 두어, 여러 요청이 한꺼번에
 *   들어와도 장부는 한 번만 부릅니다. (Upstash 없이 임시 저장소일 때는 메모리 락)
 * - **실패 시 되풀이 방지**: 실패 시각을 남겨 10분은 다시 시도하지 않습니다.
 *   (아이디·비밀번호가 틀렸을 때 장부에 로그인을 계속 던지지 않도록)
 * - **매장에서 손본 값 보호**: 반영은 `importIwinvRows` → `applyCsvImport(preserveLocal)`
 *   규칙을 그대로 씁니다. 앱에서 누른 픽업 시각(`pickedUpAt`), 메모, 결제 상태,
 *   알림 구독(`pushSubscriptions`)·발송 기록(`pushLogs`)은 건드리지 않습니다.
 * - **덮어쓰기 창 줄이기**: 장부에서 주문을 다 받아 온 **뒤에** 저장소를 다시 읽어
 *   반영합니다. 받아 오는 동안 사장님이 누른 [픽업]을 옛 상태로 되돌리지 않으려는 것입니다.
 */

export const AUTO_SYNC_COOLDOWN_MS = 10 * 60 * 1000;
export const SYNC_LOCK_KEY = "sodomall-hoam:sync-lock:iwinv";
export const SYNC_LOCK_TTL_SECONDS = 60;
/** 자동 연동이 장부에서 주문을 받는 데 쓸 수 있는 시간 (서버 함수 60초 안에 저장까지 끝내기) */
export const AUTO_SYNC_DEADLINE_MS = 40_000;

export type SyncTrigger = "lookup" | "admin" | "manual" | "auto";

export interface AutoSyncOutcome {
  /** 이번 호출로 실제 장부 동기화를 했는지 */
  ran: boolean;
  reason: "ran" | "not_configured" | "cooldown" | "locked" | "error";
  /** 마지막으로 성공한 동기화 시각 (ISO) */
  lastSyncAt: string | null;
  /** 이번 동기화 결과 문구 (자동 연동이면 "자동 연동 — ...") */
  message?: string;
  /** 실패 사유 (사람이 읽을 수 있는 문구) */
  error?: string;
  /** 반영 건수 */
  counts?: {
    createdItems: number;
    updatedItems: number;
    createdReservations: number;
    updatedReservations: number;
    unchangedReservations: number;
    cancelledReservations: number;
  };
  /** 장부에서 받아 온 줄 수 */
  fetched?: number;
}

function timeOf(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 지금 장부를 다시 받아 와야 하는지 — 쿨타임(기본 10분) 판단만 하는 순수 함수.
 *
 * 마지막 **성공** 시각과 마지막 **실패** 시각 중 더 최근 것을 기준으로 셉니다.
 * 그래서 방금 실패한 뒤에는 10분 동안 다시 장부에 로그인하지 않습니다.
 */
export function autoSyncDue(
  lastSyncAt: string | null | undefined,
  lastErrorAt: string | null | undefined,
  now: Date | number = new Date(),
  cooldownMs: number = AUTO_SYNC_COOLDOWN_MS,
): boolean {
  const nowMs = typeof now === "number" ? now : now.getTime();
  const last = Math.max(timeOf(lastSyncAt) ?? -Infinity, timeOf(lastErrorAt) ?? -Infinity);
  if (!Number.isFinite(last)) return true;
  return nowMs - last >= Math.max(0, cooldownMs);
}

/** 다음 자동 연동까지 남은 시간(초) — 사장님 화면 안내용. 0이면 지금 도래 */
export function autoSyncDueInSeconds(
  state: StoreState,
  now: Date | number = new Date(),
  cooldownMs: number = AUTO_SYNC_COOLDOWN_MS,
): number {
  const nowMs = typeof now === "number" ? now : now.getTime();
  const last = Math.max(
    timeOf(state.iwinvLast?.at) ?? -Infinity,
    timeOf(state.iwinvSync?.lastErrorAt) ?? -Infinity,
  );
  if (!Number.isFinite(last)) return 0;
  return Math.max(0, Math.ceil((last + cooldownMs - nowMs) / 1000));
}

/** 환경변수에 넣어 둔 장부 계정 (있으면 저장 계정보다 먼저 씁니다) */
export function envIwinvCredentials(): IwinvCredentials | null {
  const id = String(process.env.IWINV_ID ?? "").trim();
  const pw = String(process.env.IWINV_PW ?? "");
  return id && pw ? { id, pw } : null;
}

/** 장부에 쓸 계정 — 환경변수 → 사장님이 저장한 계정 순서 */
export function resolveIwinvCredentials(
  state: StoreState,
): { creds: IwinvCredentials; source: "env" | "saved" } | null {
  const env = envIwinvCredentials();
  if (env) return { creds: env, source: "env" };
  if (state.iwinv?.id && state.iwinv.pw) {
    return { creds: { id: state.iwinv.id, pw: state.iwinv.pw }, source: "saved" };
  }
  return null;
}

/** 사장님 화면에 보여 줄 자동 연동 상태 (비밀번호는 절대 담지 않습니다) */
export function autoSyncStatus(state: StoreState, now: Date | number = new Date()) {
  return {
    enabled: Boolean(resolveIwinvCredentials(state)),
    cooldownSeconds: Math.round(AUTO_SYNC_COOLDOWN_MS / 1000),
    lastSyncAt: state.iwinvLast?.at ?? null,
    lastAttemptAt: state.iwinvSync?.lastAttemptAt ?? null,
    lastError: state.iwinvSync?.lastError ?? null,
    lastErrorAt: state.iwinvSync?.lastErrorAt ?? null,
    dueInSeconds: autoSyncDueInSeconds(state, now),
  };
}

/* ------------------------------------------------------------------ */
/* 짧은 락 — Upstash(여러 서버가 같은 락을 봄) / 메모리(임시 저장소)     */
/* ------------------------------------------------------------------ */

export interface SyncLock {
  key: string;
  token: string;
  mode: "upstash" | "memory";
}

interface MemoryLock {
  token: string;
  expiresAt: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __hoamSyncLocks: Record<string, MemoryLock> | undefined;
}

function redisConfig(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").replace(/\/$/, "");
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  return url && token ? { url, token } : null;
}

function lockToken(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 락 잡기. 이미 다른 요청이 잡고 있으면 `null`.
 *
 * Upstash가 있으면 `SET key token EX 60 NX`로 서버 간에도 하나만 잡히게 합니다.
 * (Upstash REST는 명령을 JSON 배열로 보내는 방식을 공식으로 안내합니다)
 * 락 서버가 응답을 못 하면, 적어도 한 인스턴스 안에서는 겹치지 않도록 메모리 락으로 내려갑니다.
 */
export async function acquireSyncLock(opts: {
  fetchImpl?: typeof fetch;
  ttlSeconds?: number;
  token?: string;
  key?: string;
} = {}): Promise<SyncLock | null> {
  const key = opts.key ?? SYNC_LOCK_KEY;
  const token = opts.token ?? lockToken();
  const ttl = Math.max(5, Math.floor(opts.ttlSeconds ?? SYNC_LOCK_TTL_SECONDS));
  const redis = redisConfig();

  if (redis) {
    try {
      const res = await (opts.fetchImpl ?? fetch)(redis.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${redis.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(["SET", key, token, "EX", String(ttl), "NX"]),
        cache: "no-store",
      });
      const body = res.ok
        ? ((await res.json().catch(() => null)) as { result?: string | null; error?: string } | null)
        : null;
      if (body?.result === "OK") return { key, token, mode: "upstash" };
      // `result: null` = 이미 다른 요청이 잡고 있음
      if (body && Object.prototype.hasOwnProperty.call(body, "result")) return null;
      // 응답이 이상하면(권한·형식 오류) 아래 메모리 락으로 이어 갑니다.
    } catch {
      /* 아래 메모리 락으로 */
    }
  }

  const store = (globalThis.__hoamSyncLocks ??= {});
  const now = Date.now();
  const held = store[key];
  if (held && held.expiresAt > now) return null;
  store[key] = { token, expiresAt: now + ttl * 1000 };
  return { key, token, mode: "memory" };
}

/** 락 풀기 — 내가 잡은 락일 때만 지웁니다 (TTL이 지나 남의 락을 지우지 않도록) */
export async function releaseSyncLock(lock: SyncLock, fetchImpl?: typeof fetch): Promise<void> {
  if (lock.mode === "memory") {
    const store = globalThis.__hoamSyncLocks;
    if (store?.[lock.key]?.token === lock.token) delete store[lock.key];
    return;
  }

  const redis = redisConfig();
  if (!redis) return;
  const script =
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
  try {
    await (fetchImpl ?? fetch)(redis.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${redis.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(["EVAL", script, "1", lock.key, lock.token]),
      cache: "no-store",
    });
  } catch {
    // 못 지워도 TTL(60초)이 지나면 저절로 풀립니다.
  }
}

/* ------------------------------------------------------------------ */
/* 자동 연동 본체                                                      */
/* ------------------------------------------------------------------ */

export interface AutoSyncOptions {
  trigger?: SyncTrigger;
  /** 이미 읽어 둔 상태가 있으면 넘겨 주세요 (저장소 읽기를 아끼려고) */
  state?: StoreState;
  now?: Date;
  /** 픽업완료·취소·노쇼를 최근 며칠까지 가져올지 (기본 30일) */
  closedDays?: number;
  base?: string;
  fetchImpl?: typeof fetch;
  deadlineMs?: number;
  cooldownMs?: number;
  lockTtlSeconds?: number;
}

function errorText(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message?: unknown }).message ?? "").trim();
    if (message) return message.slice(0, 200);
  }
  return "장부를 불러오지 못했어요.";
}

/**
 * 쿨타임(10분)을 보고 장부를 한 번 동기화합니다.
 *
 * 실제로 동기화했으면 `ran: true`. 아직 쿨타임이거나 다른 요청이 동기화 중이면
 * 아무것도 하지 않고 이유만 돌려줍니다. (예외를 던지지 않습니다 — 화면 조회를 막지 않으려고)
 */
export async function runAutoSync(opts: AutoSyncOptions = {}): Promise<AutoSyncOutcome> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const cooldownMs = opts.cooldownMs ?? AUTO_SYNC_COOLDOWN_MS;

  const state = opts.state ?? (await getState());
  const found = resolveIwinvCredentials(state);
  if (!found) {
    return { ran: false, reason: "not_configured", lastSyncAt: state.iwinvLast?.at ?? null };
  }

  if (!autoSyncDue(state.iwinvLast?.at, state.iwinvSync?.lastErrorAt, now, cooldownMs)) {
    return { ran: false, reason: "cooldown", lastSyncAt: state.iwinvLast?.at ?? null };
  }

  const lock = await acquireSyncLock({
    fetchImpl: opts.fetchImpl,
    ttlSeconds: opts.lockTtlSeconds,
  });
  if (!lock) {
    return { ran: false, reason: "locked", lastSyncAt: state.iwinvLast?.at ?? null };
  }

  try {
    const collected = await collectIwinvRawRows({
      creds: found.creds,
      base: opts.base ?? iwinvBase(),
      fetchImpl: opts.fetchImpl,
      now,
      closedDays: opts.closedDays ?? 30,
      deadlineMs: opts.deadlineMs ?? AUTO_SYNC_DEADLINE_MS,
    });

    // 장부를 받아 오는 동안 사장님이 누른 픽업·메모를 덮지 않도록, 반영 직전에 다시 읽습니다.
    const fresh = await getState();
    const applied = importIwinvRows(fresh, collected.rows, {
      now: nowIso,
      nextId: newId,
      skippedOld: collected.skippedOld,
      truncated: collected.truncated,
      fetched: collected.fetched,
      pages: collected.pages,
      branchName: collected.branchName,
      username: collected.username,
    });

    const message = `자동 연동 — ${applied.message}`;
    fresh.iwinvLast = { at: nowIso, message };
    fresh.iwinvSync = {
      ...(fresh.iwinvSync ?? {}),
      lastAttemptAt: nowIso,
      lastAutoSyncAt: nowIso,
    };
    delete fresh.iwinvSync.lastError;
    delete fresh.iwinvSync.lastErrorAt;
    await saveState(fresh);

    return {
      ran: true,
      reason: "ran",
      lastSyncAt: nowIso,
      message,
      fetched: collected.fetched,
      counts: applied.counts,
    };
  } catch (error) {
    const message = errorText(error);
    let lastSyncAt = state.iwinvLast?.at ?? null;
    try {
      const fresh = await getState();
      lastSyncAt = fresh.iwinvLast?.at ?? lastSyncAt;
      fresh.iwinvSync = {
        ...(fresh.iwinvSync ?? {}),
        lastAttemptAt: nowIso,
        lastError: message,
        lastErrorAt: nowIso,
      };
      await saveState(fresh);
    } catch {
      /* 실패 기록을 못 남겨도 화면 조회는 그대로 */
    }
    return { ran: false, reason: "error", lastSyncAt, error: message };
  } finally {
    await releaseSyncLock(lock, opts.fetchImpl);
  }
}
