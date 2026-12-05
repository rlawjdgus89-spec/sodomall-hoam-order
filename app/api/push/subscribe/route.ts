import { getState, saveState } from "@/lib/store";
import { normalizePhone } from "@/lib/phone";
import type { PushSubscriptionRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

interface IncomingSubscription {
  endpoint?: string;
  keys?: { p256dh?: string; auth?: string };
}

/** 브라우저 푸시 구독을 손님 번호에 연결합니다. 번호를 모르면(미등록) 거절합니다. */
export async function POST(request: Request) {
  let body: { phone?: string; subscription?: IncomingSubscription };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "구독 정보를 읽지 못했어요." }, 400);
  }

  const phone = normalizePhone(String(body.phone ?? ""));
  if (!phone) return noStore({ error: "휴대폰 번호를 확인해 주세요." }, 400);

  const endpoint = String(body.subscription?.endpoint ?? "").trim();
  const p256dh = String(body.subscription?.keys?.p256dh ?? "").trim();
  const auth = String(body.subscription?.keys?.auth ?? "").trim();
  if (!endpoint.startsWith("https://") || !p256dh || !auth) {
    return noStore({ error: "브라우저 알림 정보가 올바르지 않아요." }, 400);
  }

  const state = await getState();
  const customer = state.customers.find((entry) => entry.phone === phone);
  if (!customer) {
    return noStore({ error: "먼저 번호를 등록해 주세요.", needRegister: true }, 404);
  }

  const now = new Date().toISOString();
  const record: PushSubscriptionRecord = {
    endpoint,
    keys: { p256dh, auth },
    createdAt: now,
    userAgent: request.headers.get("user-agent")?.slice(0, 120) ?? undefined,
  };

  // 같은 기기(같은 endpoint)가 다른 번호에 묶여 있으면 이 번호로 옮깁니다.
  for (const entry of state.customers) {
    if (entry.id === customer.id) continue;
    entry.pushSubscriptions = entry.pushSubscriptions.filter((sub) => sub.endpoint !== endpoint);
  }

  customer.pushSubscriptions = customer.pushSubscriptions.filter((sub) => sub.endpoint !== endpoint);
  customer.pushSubscriptions = [...customer.pushSubscriptions, record].slice(-5);
  customer.updatedAt = now;

  await saveState(state);
  return noStore({ ok: true, phone4: customer.phone4, devices: customer.pushSubscriptions.length });
}

/** 알림 끄기 — 이 기기 구독을 뺍니다. */
export async function DELETE(request: Request) {
  let body: { phone?: string; endpoint?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }

  const phone = normalizePhone(String(body.phone ?? ""));
  const endpoint = String(body.endpoint ?? "").trim();
  if (!phone || !endpoint) return noStore({ error: "확인할 정보가 부족해요." }, 400);

  const state = await getState();
  const customer = state.customers.find((entry) => entry.phone === phone);
  if (customer) {
    customer.pushSubscriptions = customer.pushSubscriptions.filter((sub) => sub.endpoint !== endpoint);
    customer.updatedAt = new Date().toISOString();
    await saveState(state);
  }
  return noStore({ ok: true });
}
