import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { normalizeArrivalDate } from "./dates";
import { normalizeReservation } from "./orders";
import type { Customer, PickupItem, Reservation, StoreState } from "./types";

/**
 * 저장소
 * 1) Upstash Redis 환경변수가 있으면 Upstash Redis (여러 기기에서 같은 데이터)
 *    - UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN (Upstash 직접 연결)
 *    - KV_REST_API_URL / KV_REST_API_TOKEN (Vercel Marketplace 연동 시 자동 주입되는 이름)
 * 2) 없으면 메모리 + /tmp 파일 (체험 모드: 서버가 새로 뜨면 사라질 수 있음)
 *
 * v2 = 카톡 예약 · 픽업 알림판. 이전(v1) 주문형 데이터는 지우지 않고
 * `legacy` 칸에 그대로 옮겨 보관합니다.
 */
const KEY = "sodomall-hoam:state:v2";
const LEGACY_KEY = "sodomall-hoam:state:v1";
const TMP_FILE = path.join(os.tmpdir(), "sodomall-hoam-state-v2.json");

const redisUrl = (
  process.env.UPSTASH_REDIS_REST_URL ||
  process.env.KV_REST_API_URL ||
  ""
).replace(/\/$/, "");
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

export const storageMode: "upstash" | "temporary" = redisUrl && redisToken ? "upstash" : "temporary";

declare global {
  // eslint-disable-next-line no-var
  var __hoamStateV2: StoreState | undefined;
}

export function emptyState(): StoreState {
  return {
    version: 2,
    customers: [],
    items: [],
    reservations: [],
    pushLogs: [],
    seq: 1,
  };
}

export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeItems(raw: unknown): PickupItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is PickupItem => Boolean(entry) && typeof entry === "object")
    .map((item) => {
      // 예전에 "12/9"로 저장한 입고일을 `YYYY-MM-DD` 한 모양으로 맞춥니다.
      if (typeof item.arrivalDate === "string" && item.arrivalDate && !/^\d{4}-\d{2}-\d{2}$/.test(item.arrivalDate)) {
        return { ...item, arrivalDate: normalizeArrivalDate(item.arrivalDate) };
      }
      return item;
    });
}

function normalizeReservations(raw: unknown): Reservation[] {
  if (!Array.isArray(raw)) return [];
  const list: Reservation[] = [];
  for (const entry of raw) {
    // 예전 기록에는 결제상태·픽업일시 칸이 없습니다 — prepaid로 채워 읽습니다.
    const reservation = normalizeReservation(entry);
    if (reservation) list.push(reservation);
  }
  return list;
}

function normalizeCustomers(raw: unknown): Customer[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is Customer => Boolean(entry) && typeof entry === "object")
    .map((customer) => {
      // 닉네임은 나중에 생긴 칸입니다 — 없으면 그대로 두고, 있으면 다듬어 둡니다.
      const nickname = typeof customer.nickname === "string" ? customer.nickname.trim().slice(0, 20) : "";
      if (nickname) return { ...customer, nickname };
      const { nickname: _drop, ...rest } = customer;
      return rest as Customer;
    });
}

function normalizeIwinv(raw: unknown): StoreState["iwinv"] {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const id = typeof value.id === "string" ? value.id.trim().slice(0, 40) : "";
  const pw = typeof value.pw === "string" ? value.pw.slice(0, 100) : "";
  if (!id || !pw) return undefined;
  return {
    id,
    pw,
    savedAt: typeof value.savedAt === "string" ? value.savedAt : new Date(0).toISOString(),
  };
}

function normalizeIwinvLast(raw: unknown): StoreState["iwinvLast"] {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const at = typeof value.at === "string" ? value.at : "";
  const message = typeof value.message === "string" ? value.message.slice(0, 200) : "";
  if (!at || !message) return undefined;
  return { at, message };
}

function normalizeIwinvSync(raw: unknown): StoreState["iwinvSync"] {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const text = (key: string, max = 200) =>
    typeof value[key] === "string" ? (value[key] as string).slice(0, max) : undefined;
  const lastAttemptAt = text("lastAttemptAt", 40);
  const lastAutoSyncAt = text("lastAutoSyncAt", 40);
  const lastError = text("lastError");
  const lastErrorAt = text("lastErrorAt", 40);
  if (!lastAttemptAt && !lastAutoSyncAt && !lastError && !lastErrorAt) return undefined;
  const result: NonNullable<StoreState["iwinvSync"]> = {};
  if (lastAttemptAt) result.lastAttemptAt = lastAttemptAt;
  if (lastAutoSyncAt) result.lastAutoSyncAt = lastAutoSyncAt;
  if (lastError) result.lastError = lastError;
  if (lastErrorAt) result.lastErrorAt = lastErrorAt;
  return result;
}

function normalize(raw: unknown): StoreState {
  const base = emptyState();
  if (!raw || typeof raw !== "object") return base;
  const value = raw as Partial<StoreState> & { products?: unknown[]; orders?: unknown[] };

  // v1(주문형) JSON을 그대로 읽은 경우 — 내용을 잃지 않게 legacy로 보관
  const legacy =
    value.legacy ??
    (Array.isArray(value.products) || Array.isArray(value.orders)
      ? { products: value.products ?? [], orders: value.orders ?? [] }
      : undefined);

  return {
    version: 2,
    customers: normalizeCustomers(value.customers),
    items: normalizeItems(value.items),
    reservations: normalizeReservations(value.reservations),
    pushLogs: Array.isArray(value.pushLogs) ? value.pushLogs : [],
    seq: typeof value.seq === "number" && value.seq > 0 ? value.seq : 1,
    vapid:
      value.vapid && typeof value.vapid.publicKey === "string" && typeof value.vapid.privateKey === "string"
        ? value.vapid
        : undefined,
    iwinv: normalizeIwinv((value as { iwinv?: unknown }).iwinv),
    iwinvLast: normalizeIwinvLast((value as { iwinvLast?: unknown }).iwinvLast),
    iwinvSync: normalizeIwinvSync((value as { iwinvSync?: unknown }).iwinvSync),
    legacy,
  };
}

async function redisGet(key: string): Promise<unknown | null> {
  const res = await fetch(`${redisUrl}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${redisToken}` },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`upstash get ${res.status}`);
  const json = (await res.json()) as { result?: string | null };
  if (!json.result) return null;
  try {
    return JSON.parse(json.result);
  } catch {
    return null;
  }
}

async function redisSet(key: string, value: unknown): Promise<void> {
  const res = await fetch(`${redisUrl}/set/${encodeURIComponent(key)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${redisToken}`,
      "Content-Type": "text/plain",
    },
    body: JSON.stringify(value),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`upstash set ${res.status}`);
}

async function fileGet(): Promise<unknown | null> {
  try {
    const raw = await fs.readFile(TMP_FILE, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function fileSet(state: StoreState): Promise<void> {
  try {
    await fs.writeFile(TMP_FILE, JSON.stringify(state), "utf8");
  } catch {
    /* 서버리스에서 쓰기가 막혀도 메모리 상태로 계속 동작합니다. */
  }
}

export async function getState(): Promise<StoreState> {
  if (storageMode === "upstash") {
    try {
      const remote = await redisGet(KEY);
      if (remote) return normalize(remote);
      // 처음 v2로 올라올 때 예전 v1 데이터를 legacy로 옮겨 둡니다.
      let legacyState: StoreState | undefined;
      try {
        const old = await redisGet(LEGACY_KEY);
        if (old && typeof old === "object") legacyState = normalize(old);
      } catch {
        /* 예전 키가 없거나 오류면 그냥 새로 시작 */
      }
      const fresh = legacyState ? { ...emptyState(), legacy: legacyState.legacy } : emptyState();
      await redisSet(KEY, fresh);
      return fresh;
    } catch {
      // Redis 오류 시에도 앱이 죽지 않게 메모리로 내려갑니다.
    }
  }

  if (globalThis.__hoamStateV2) return globalThis.__hoamStateV2;

  const fromFile = await fileGet();
  globalThis.__hoamStateV2 = fromFile ? normalize(fromFile) : emptyState();
  return globalThis.__hoamStateV2;
}

export async function saveState(state: StoreState): Promise<void> {
  globalThis.__hoamStateV2 = state;
  if (storageMode === "upstash") {
    try {
      await redisSet(KEY, state);
      return;
    } catch {
      /* 아래 /tmp에도 남겨 둡니다. */
    }
  }
  await fileSet(state);
}
