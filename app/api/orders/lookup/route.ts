import { digitsOnly } from "@/lib/phone";
import { STATUS_ORDER } from "@/lib/catalog";
import { getState } from "@/lib/store";
import type { PickupStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

interface LookupLine {
  id: string;
  name: string;
  price: number;
  qty: number;
  amount: number;
  arrivalDate: string;
  status: PickupStatus;
  itemReady: boolean;
}

/**
 * 뒷 4자리로 내 픽업 내역 조회
 * ⚠️ 응답에는 절대 전체 전화번호·이름·다른 손님 정보를 넣지 않습니다. (뒷 4자리 + 주문 상태만)
 */
export async function POST(request: Request) {
  let body: { phone4?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "입력을 읽지 못했어요." }, 400);
  }

  const phone4 = digitsOnly(String(body.phone4 ?? "")).slice(-4);
  if (phone4.length !== 4) return noStore({ error: "연락처 뒤 4자리 숫자를 적어 주세요." }, 400);

  const state = await getState();
  const lines: LookupLine[] = [];

  for (const reservation of state.reservations) {
    if (reservation.phone4 !== phone4) continue;
    const item = state.items.find((entry) => entry.id === reservation.itemId);
    if (!item) continue;
    const status: PickupStatus =
      reservation.status === "picked" || reservation.status === "ready"
        ? reservation.status
        : reservation.status === "confirmed" && item.readyAt
          ? "ready"
          : reservation.status;
    lines.push({
      id: reservation.id,
      name: item.name,
      price: item.price,
      qty: reservation.qty,
      amount: item.price * reservation.qty,
      arrivalDate: item.arrivalDate,
      status,
      itemReady: Boolean(item.readyAt),
    });
  }

  lines.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name, "ko"));

  const registered = state.customers.some((customer) => customer.phone4 === phone4);
  const now = Date.now();
  const summary = {
    total: lines.length,
    ready: lines.filter((line) => line.status === "ready").length,
    upcoming: lines.filter((line) => line.status === "waiting" || line.status === "confirmed").length,
    picked: lines.filter((line) => line.status === "picked").length,
    readyAmount: lines
      .filter((line) => line.status === "ready")
      .reduce((sum, line) => sum + line.amount, 0),
    // 화면에서 "입고되면 알려드릴게요" 안내용
    checkedAt: new Date(now).toISOString(),
  };

  return noStore({ ok: true, phone4, registered, items: lines, summary });
}
