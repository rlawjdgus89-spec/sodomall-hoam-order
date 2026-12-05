import { normalizePhone, last4, maskPhone } from "@/lib/phone";
import { getState, newId, saveState, storageMode } from "@/lib/store";
import type { Customer } from "@/lib/types";

export const dynamic = "force-dynamic";

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * 손님 번호 등록 (최초 1회)
 * - 전체 번호 + 동의 시각을 저장하고, 화면에는 뒷 4자리와 가림 처리한 번호만 돌려줍니다.
 * - 닉네임(카톡·당근 이름)은 선택이지만, 같은 뒷 4자리를 여러 명이 쓰는 매장에서는
 *   이 값이 있어야 입고 알림을 그 사람에게만 보낼 수 있습니다.
 */
export async function POST(request: Request) {
  let body: { phone?: string; consent?: boolean; nickname?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "입력을 읽지 못했어요." }, 400);
  }

  if (body.consent !== true) {
    return noStore({ error: "개인정보 수집·알림 수신에 동의해 주세요." }, 400);
  }

  const phone = normalizePhone(String(body.phone ?? ""));
  if (!phone) {
    return noStore({ error: "휴대폰 번호를 010-0000-0000 형식으로 적어 주세요." }, 400);
  }

  const nickname = String(body.nickname ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 20);

  const state = await getState();
  const now = new Date().toISOString();
  let customer = state.customers.find((entry) => entry.phone === phone);
  const alreadyRegistered = Boolean(customer);

  if (customer) {
    customer.consentAt = now;
    customer.updatedAt = now;
    if (nickname && customer.nickname !== nickname) customer.nickname = nickname;
  } else {
    customer = {
      id: newId("c"),
      phone,
      phone4: last4(phone),
      consentAt: now,
      createdAt: now,
      updatedAt: now,
      pushSubscriptions: [],
    };
    if (nickname) customer.nickname = nickname;
    state.customers = [...state.customers, customer];
  }
  await saveState(state);

  const saved = customer as Customer;
  return noStore({
    ok: true,
    customerId: saved.id,
    phone4: saved.phone4,
    nickname: saved.nickname ?? "",
    maskedPhone: maskPhone(saved.phone),
    alreadyRegistered,
    pushDevices: saved.pushSubscriptions.length,
    mode: storageMode,
  });
}
