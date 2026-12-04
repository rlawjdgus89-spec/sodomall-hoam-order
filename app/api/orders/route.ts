import { isAdmin, unauthorized } from "@/lib/auth";
import { getState, isStatus, makeOrderNumber, saveState, storageMode } from "@/lib/store";
import type { Order, OrderItem } from "@/lib/types";

export const dynamic = "force-dynamic";

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

interface IncomingItem {
  productId?: string;
  qty?: number;
}

export async function GET(request: Request) {
  if (!isAdmin(request)) return unauthorized();
  const state = await getState();
  const orders = [...state.orders].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return noStore({ orders, mode: storageMode });
}

export async function POST(request: Request) {
  let body: {
    name?: string;
    phone4?: string;
    pickupAt?: string;
    memo?: string;
    items?: IncomingItem[];
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "주문을 읽지 못했어요." }, 400);
  }

  const name = String(body.name ?? "").trim();
  const phone4 = String(body.phone4 ?? "").trim();
  const pickupAt = String(body.pickupAt ?? "").trim();
  const memo = String(body.memo ?? "").trim().slice(0, 200);
  const incoming = Array.isArray(body.items) ? body.items : [];

  if (!name || name.length > 20) return noStore({ error: "성함을 20자 이내로 적어 주세요." }, 400);
  if (!/^\d{4}$/.test(phone4)) return noStore({ error: "연락처 뒤 4자리를 숫자로 적어 주세요." }, 400);
  if (!pickupAt || pickupAt.length > 40) return noStore({ error: "픽업 시간을 골라 주세요." }, 400);
  if (!incoming.length || incoming.length > 30) return noStore({ error: "담긴 상품이 없어요." }, 400);

  const state = await getState();
  const items: OrderItem[] = [];

  for (const entry of incoming) {
    const product = state.products.find((p) => p.id === entry.productId);
    if (!product) return noStore({ error: "품절되었거나 내려간 상품이 있어요. 새로고침 후 다시 담아 주세요." }, 409);
    if (product.soldOut) return noStore({ error: `'${product.name}'은(는) 품절이에요.` }, 409);
    const qty = Math.floor(Number(entry.qty));
    if (!Number.isFinite(qty) || qty < 1 || qty > 99) return noStore({ error: "수량을 다시 확인해 주세요." }, 400);
    items.push({ productId: product.id, name: product.name, price: product.price, qty });
  }

  const total = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  const now = new Date();
  const order: Order = {
    id: `o${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    number: makeOrderNumber(state.seq, now),
    name,
    phone4,
    pickupAt,
    memo,
    items,
    total,
    status: "received",
    createdAt: now.toISOString(),
  };

  state.orders = [order, ...state.orders].slice(0, 500);
  state.seq += 1;
  await saveState(state);

  return noStore({ order }, 201);
}

export async function PATCH(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: { id?: string; status?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }
  if (!body.id || !isStatus(body.status)) return noStore({ error: "바꿀 상태를 확인해 주세요." }, 400);

  const state = await getState();
  const order = state.orders.find((o) => o.id === body.id);
  if (!order) return noStore({ error: "주문을 찾지 못했어요." }, 404);

  order.status = body.status;
  await saveState(state);
  return noStore({ order });
}
