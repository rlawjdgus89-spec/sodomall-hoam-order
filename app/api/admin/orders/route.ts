import { isAdmin, unauthorized } from "@/lib/auth";
import { isPickupStatus } from "@/lib/catalog";
import { normalizeArrivalDate } from "@/lib/dates";
import { autoSyncDue, autoSyncStatus, resolveIwinvCredentials, runAutoSync } from "@/lib/iwinvSync";
import { applyReservationEdit, type ReservationPatch } from "@/lib/orders";
import { vapidSource } from "@/lib/push";
import { getState, newId, saveState, storageMode } from "@/lib/store";
import type { PaymentStatus, PickupItem, PickupStatus, Reservation, StoreState } from "@/lib/types";
import { after } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function itemKey(name: string): string {
  return name.replace(/\s+/g, "").toLowerCase();
}

/**
 * 사장님 화면을 열 때도 장부 자동 연동을 한 번 예약합니다.
 * 응답을 기다리지 않고 서버 함수가 살아 있는 동안(`after`) 받아 오며,
 * 다음 30초 폴링에서 최신 주문이 화면에 맣힙니다.
 */
function scheduleAutoSync(state: StoreState): void {
  if (!resolveIwinvCredentials(state)) return;
  if (!autoSyncDue(state.iwinvLast?.at, state.iwinvSync?.lastErrorAt)) return;
  const run = runAutoSync({ state, trigger: "admin" });
  after(async () => {
    await run;
  });
}

/** 사장님 화면 데이터 (품목 · 예약 · 알림 기록) */
export async function GET(request: Request) {
  if (!isAdmin(request)) return unauthorized();
  const state = await getState();
  try {
    scheduleAutoSync(state);
  } catch {
    // `after`를 쓸 수 없는 환경에서도 화면은 그대로
  }

  const pushByPhone4: Record<string, number> = {};
  for (const customer of state.customers) {
    const count = customer.pushSubscriptions?.length ?? 0;
    pushByPhone4[customer.phone4] = (pushByPhone4[customer.phone4] ?? 0) + count;
  }

  return noStore({
    items: state.items,
    reservations: state.reservations,
    pushLogs: state.pushLogs,
    pushByPhone4,
    stats: {
      items: state.items.length,
      reservations: state.reservations.length,
      ready: state.reservations.filter((r) => r.status === "ready").length,
      picked: state.reservations.filter((r) => r.status === "picked").length,
      customers: state.customers.length,
      subscribedCustomers: state.customers.filter((c) => (c.pushSubscriptions?.length ?? 0) > 0).length,
    },
    mode: storageMode,
    vapid: await vapidSource(),
    /** 장부 자동 연동 상태 — 화면 상단에 "자동 연동 중 · 마지막 동기화 …"로 보입니다 */
    autoSync: autoSyncStatus(state),
  });
}

interface IncomingLine {
  phone4?: string;
  qty?: number;
  status?: string;
  nickname?: string;
  amount?: number;
}

interface IncomingItem {
  name?: string;
  price?: number;
  arrivalDate?: string;
  lines?: IncomingLine[];
  orders?: IncomingLine[];
}

/**
 * 카톡 주문표 일괄 등록
 * mode = "replace"  이 주문표 기준으로 맞추기 (해당 품목의 픽업 전 예약을 표와 같게)
 * mode = "append"   표에 있는 예약을 새로 더하기 (이미 있으면 수량 더함)
 */
export async function POST(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: { items?: IncomingItem[]; mode?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "주문표를 읽지 못했어요." }, 400);
  }

  const incoming = Array.isArray(body.items) ? body.items : [];
  const mode = body.mode === "append" ? "append" : "replace";
  if (!incoming.length) return noStore({ error: "등록할 품목이 없어요." }, 400);
  if (incoming.length > 300) return noStore({ error: "한 번에 300개 품목까지만 등록할 수 있어요." }, 400);

  const state = await getState();
  const now = new Date().toISOString();
  let createdItems = 0;
  let updatedItems = 0;
  let createdReservations = 0;
  let updatedReservations = 0;
  let skippedPicked = 0;

  for (const rawItem of incoming) {
    const name = String(rawItem.name ?? "").trim().slice(0, 80);
    if (!name) continue;
    const price = Math.max(0, Math.min(10_000_000, Math.floor(Number(rawItem.price ?? 0)) || 0));
    const arrivalDate = normalizeArrivalDate(String(rawItem.arrivalDate ?? ""));

    const lookup = itemKey(name);
    let item: PickupItem | undefined = state.items.find(
      (entry) => itemKey(entry.name) === lookup && (!arrivalDate || !entry.arrivalDate || entry.arrivalDate === arrivalDate),
    );
    if (!item) item = state.items.find((entry) => itemKey(entry.name) === lookup);

    if (!item) {
      item = {
        id: newId("i"),
        name,
        price,
        arrivalDate,
        createdAt: now,
        updatedAt: now,
      };
      state.items = [item, ...state.items];
      createdItems += 1;
    } else {
      if (price) item.price = price;
      if (arrivalDate) item.arrivalDate = arrivalDate;
      item.updatedAt = now;
      updatedItems += 1;
    }

    const rawLines = Array.isArray(rawItem.lines)
      ? rawItem.lines
      : Array.isArray(rawItem.orders)
        ? rawItem.orders
        : [];
    const lines = rawLines
      .map((line) => ({
        phone4: String(line.phone4 ?? "").replace(/\D/g, "").slice(-4),
        qty: Math.floor(Number(line.qty ?? 1)),
        status: line.status === "confirmed" ? ("confirmed" as const) : ("waiting" as const),
        nickname: String(line.nickname ?? "").trim().slice(0, 30),
        amount:
          line.amount !== undefined && Number.isFinite(Number(line.amount))
            ? Math.max(0, Math.floor(Number(line.amount)))
            : undefined,
      }))
      .filter((line) => line.phone4.length === 4 && Number.isFinite(line.qty) && line.qty > 0 && line.qty <= 9999);

    if (!lines.length) continue;

    const itemId = item.id;
    const existing = state.reservations.filter((r) => r.itemId === itemId);

    if (mode === "replace") {
      const keep = existing.filter((r) => r.status === "picked");
      const dropped = existing.filter((r) => r.status !== "picked");
      state.reservations = state.reservations.filter((r) => r.itemId !== itemId || r.status === "picked");

      for (const line of lines) {
        const pickedSame = keep.find((r) => r.phone4 === line.phone4);
        if (pickedSame) {
          skippedPicked += 1;
          continue;
        }
        const target = dropped.find((r) => r.phone4 === line.phone4 && r.status === line.status);
        if (target) {
          target.qty = line.qty;
          if (line.nickname) target.nickname = line.nickname;
          if (line.amount !== undefined) target.amount = line.amount;
          else if (price > 0) target.amount = price * line.qty;
          target.updatedAt = now;
          state.reservations.push(target);
          updatedReservations += 1;
        } else {
          const created: Reservation = {
            id: newId("r"),
            itemId,
            phone4: line.phone4,
            qty: line.qty,
            status: line.status,
            createdAt: now,
            updatedAt: now,
          };
          if (line.nickname) created.nickname = line.nickname;
          if (line.amount !== undefined) created.amount = line.amount;
          else if (price > 0) created.amount = price * line.qty;
          state.reservations.push(created);
          createdReservations += 1;
        }
      }
    } else {
      for (const line of lines) {
        const target = state.reservations.find(
          (r) => r.itemId === itemId && r.phone4 === line.phone4 && r.status === line.status,
        );
        if (target) {
          if (target.status === "picked") {
            skippedPicked += 1;
            continue;
          }
          target.qty += line.qty;
          if (line.nickname) target.nickname = line.nickname;
          if (line.amount !== undefined) target.amount = (target.amount ?? 0) + line.amount;
          else if (price > 0) target.amount = price * target.qty;
          target.updatedAt = now;
          updatedReservations += 1;
        } else {
          const created: Reservation = {
            id: newId("r"),
            itemId,
            phone4: line.phone4,
            qty: line.qty,
            status: line.status,
            createdAt: now,
            updatedAt: now,
          };
          if (line.nickname) created.nickname = line.nickname;
          if (line.amount !== undefined) created.amount = line.amount;
          else if (price > 0) created.amount = price * line.qty;
          state.reservations.push(created);
          createdReservations += 1;
        }
      }
    }
  }

  await saveState(state);

  return noStore({
    ok: true,
    mode,
    createdItems,
    updatedItems,
    createdReservations,
    updatedReservations,
    skippedPicked,
    items: state.items,
    reservations: state.reservations,
  });
}

/** 예약 한 줄(또는 여러 건) 고치기 — 상태 · 결제상태 · 메모
 *
 * POST body 예)
 *   { reservationIds: ["r1","r2"], status: "picked" }        픽업
 *   { reservationIds: ["r1"], paymentStatus: "결제완료" }     결제완료 / 미결제
 *   { reservationId: "r1", memo: "생일선물" }                메모 저장 (""이면 지우기)
 */
export async function PATCH(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: {
    reservationId?: string;
    reservationIds?: string[];
    status?: string;
    paymentStatus?: string;
    memo?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }

  const ids = [
    ...(body.reservationId ? [String(body.reservationId)] : []),
    ...(Array.isArray(body.reservationIds) ? body.reservationIds.map(String) : []),
  ].filter(Boolean);
  if (!ids.length) return noStore({ error: "바꿀 주문을 골라 주세요." }, 400);
  if (ids.length > 500) return noStore({ error: "한 번에 500건까지만 바꿀 수 있어요." }, 400);

  const patch: ReservationPatch = {};
  if (body.status !== undefined) {
    if (!isPickupStatus(body.status)) return noStore({ error: "바꿀 상태를 확인해 주세요." }, 400);
    patch.status = body.status as PickupStatus;
  }
  if (body.paymentStatus !== undefined) {
    if (body.paymentStatus !== "미결제" && body.paymentStatus !== "결제완료") {
      return noStore({ error: "결제 상태는 미결제·결제완료 둘 중 하나예요." }, 400);
    }
    patch.paymentStatus = body.paymentStatus as PaymentStatus;
  }
  if (body.memo !== undefined) {
    if (typeof body.memo !== "string") return noStore({ error: "메모를 확인해 주세요." }, 400);
    patch.memo = body.memo;
  }
  if (patch.status === undefined && patch.paymentStatus === undefined && patch.memo === undefined) {
    return noStore({ error: "바꿀 값을 골라 주세요." }, 400);
  }

  const state = await getState();
  const now = new Date().toISOString();
  const updated: Reservation[] = [];
  for (const id of new Set(ids)) {
    const reservation = state.reservations.find((entry) => entry.id === id);
    if (!reservation) continue;
    if (applyReservationEdit(reservation, patch, now)) updated.push(reservation);
  }
  if (!updated.length) {
    const found = state.reservations.some((entry) => ids.includes(entry.id));
    if (found) return noStore({ ok: true, updated: 0, reservations: [] });
    return noStore({ error: "예약을 찾지 못했어요." }, 404);
  }

  await saveState(state);
  return noStore({ ok: true, updated: updated.length, reservations: updated });
}

/** 예약 여러 줄 한 번에 지우기 — `?reservationIds=r1,r2` */
export async function DELETE(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  const url = new URL(request.url);
  const reservationId = url.searchParams.get("reservationId");
  const itemId = url.searchParams.get("itemId");
  const manyIds = (url.searchParams.get("reservationIds") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const state = await getState();

  if (manyIds.length) {
    if (manyIds.length > 500) return noStore({ error: "한 번에 500건까지만 지울 수 있어요." }, 400);
    const remove = new Set(manyIds);
    const before = state.reservations.length;
    state.reservations = state.reservations.filter((entry) => !remove.has(entry.id));
    const removed = before - state.reservations.length;
    if (!removed) return noStore({ error: "지울 주문을 찾지 못했어요." }, 404);
    await saveState(state);
    return noStore({ ok: true, removed });
  }

  if (reservationId) {
    const before = state.reservations.length;
    state.reservations = state.reservations.filter((entry) => entry.id !== reservationId);
    if (state.reservations.length === before) return noStore({ error: "예약을 찾지 못했어요." }, 404);
    await saveState(state);
    return noStore({ ok: true });
  }

  if (itemId) {
    const before = state.items.length;
    state.items = state.items.filter((entry) => entry.id !== itemId);
    state.reservations = state.reservations.filter((entry) => entry.itemId !== itemId);
    if (state.items.length === before) return noStore({ error: "품목을 찾지 못했어요." }, 404);
    await saveState(state);
    return noStore({ ok: true });
  }

  return noStore({ error: "지울 대상을 지정해 주세요." }, 400);
}
