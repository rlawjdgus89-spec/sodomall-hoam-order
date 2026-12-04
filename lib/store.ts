import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { seedProducts } from "./seed-products";
import type { Order, OrderStatus, Product, StoreState } from "./types";

/**
 * 저장소
 * 1) UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN 이 있으면 Upstash Redis에 저장 (여러 기기에서 같은 데이터)
 * 2) 없으면 메모리 + /tmp 파일 (체험 모드: 서버가 새로 뜨면 사라질 수 있음)
 */
const KEY = "sodomall-hoam:state:v1";
const TMP_FILE = path.join(os.tmpdir(), "sodomall-hoam-state.json");

const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

export const storageMode: "upstash" | "temporary" =
  redisUrl && redisToken ? "upstash" : "temporary";

declare global {
  // eslint-disable-next-line no-var
  var __hoamState: StoreState | undefined;
}

function emptyState(): StoreState {
  return {
    products: seedProducts.map((p) => ({ ...p })),
    orders: [],
    seq: 1,
  };
}

function normalize(state: StoreState): StoreState {
  return {
    products: Array.isArray(state.products) && state.products.length ? state.products : emptyState().products,
    orders: Array.isArray(state.orders) ? state.orders : [],
    seq: typeof state.seq === "number" && state.seq > 0 ? state.seq : 1,
  };
}

async function redisGet(): Promise<StoreState | null> {
  const res = await fetch(`${redisUrl}/get/${encodeURIComponent(KEY)}`, {
    headers: { Authorization: `Bearer ${redisToken}` },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`upstash get ${res.status}`);
  const json = (await res.json()) as { result?: string | null };
  if (!json.result) return null;
  return JSON.parse(json.result) as StoreState;
}

async function redisSet(state: StoreState): Promise<void> {
  const res = await fetch(`${redisUrl}/set/${encodeURIComponent(KEY)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${redisToken}`,
      "Content-Type": "text/plain",
    },
    body: JSON.stringify(state),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`upstash set ${res.status}`);
}

async function fileGet(): Promise<StoreState | null> {
  try {
    const raw = await fs.readFile(TMP_FILE, "utf8");
    return JSON.parse(raw) as StoreState;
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
      const remote = await redisGet();
      if (remote) return normalize(remote);
      const fresh = emptyState();
      await redisSet(fresh);
      return fresh;
    } catch {
      // Redis 오류 시에도 앱이 죽지 않게 메모리로 내려갑니다.
    }
  }

  if (globalThis.__hoamState) return globalThis.__hoamState;

  const fromFile = await fileGet();
  globalThis.__hoamState = fromFile ? normalize(fromFile) : emptyState();
  return globalThis.__hoamState;
}

export async function saveState(state: StoreState): Promise<void> {
  globalThis.__hoamState = state;
  if (storageMode === "upstash") {
    try {
      await redisSet(state);
      return;
    } catch {
      /* 아래 /tmp에도 남겨 둡니다. */
    }
  }
  await fileSet(state);
}

export async function listProducts(): Promise<Product[]> {
  const state = await getState();
  return state.products;
}

export async function listOrders(): Promise<Order[]> {
  const state = await getState();
  return state.orders;
}

export function makeOrderNumber(seq: number, date = new Date()): string {
  const yy = String(date.getFullYear()).slice(2);
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `H${yy}${mm}${dd}-${String(seq).padStart(3, "0")}`;
}

export function isStatus(value: unknown): value is OrderStatus {
  return value === "received" || value === "ready" || value === "done" || value === "canceled";
}
