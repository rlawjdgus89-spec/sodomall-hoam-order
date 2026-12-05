import { isAdmin, unauthorized } from "@/lib/auth";
import { isPickupStatus } from "@/lib/catalog";
import { normalizeArrivalDate, normalizeDateTime } from "@/lib/dates";
import { applyCsvImport } from "@/lib/importOrders";
import { getState, newId, saveState } from "@/lib/store";
import type { CsvOrderRow, CsvPayment } from "@/lib/csvImport";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

interface IncomingRow {
  externalId?: string;
  phone4?: string;
  nickname?: string;
  product?: string;
  arrivalDate?: string;
  qty?: number | string;
  amount?: number | string | null;
  status?: string;
  statusText?: string;
  prepaid?: boolean;
  payment?: string;
  memo?: string;
  orderedAt?: string;
  pickupAt?: string;
}

function sanitize(row: IncomingRow): CsvOrderRow | null {
  const phone4 = String(row.phone4 ?? "").replace(/\D/g, "").slice(-4);
  const product = String(row.product ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (phone4.length !== 4 || !product) return null;

  const qtyRaw = Number(String(row.qty ?? 1).replace(/[^\d]/g, ""));
  const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 && qtyRaw <= 9999 ? Math.floor(qtyRaw) : 1;

  const amountText = String(row.amount ?? "").replace(/[^\d-]/g, "");
  const amount = amountText && amountText !== "-" ? Number(amountText) : null;

  const payment: CsvPayment =
    row.payment === "paid" || row.payment === "unpaid" || row.payment === "refunded" ? row.payment : "";

  return {
    externalId: String(row.externalId ?? "").trim().slice(0, 60),
    phone4,
    nickname: String(row.nickname ?? "").replace(/\s+/g, " ").trim().slice(0, 30),
    product,
    arrivalDate: normalizeArrivalDate(String(row.arrivalDate ?? "")),
    qty,
    amount: amount !== null && Number.isFinite(amount) ? amount : null,
    status: isPickupStatus(row.status) ? row.status : "confirmed",
    statusText: String(row.statusText ?? "").slice(0, 20),
    prepaid: Boolean(row.prepaid) || payment === "paid",
    payment,
    memo: String(row.memo ?? "").slice(0, 200),
    orderedAt: normalizeDateTime(String(row.orderedAt ?? "")),
    pickupAt: normalizeDateTime(String(row.pickupAt ?? "")),
  };
}

/**
 * 주문목록 CSV 반영 (관리자 사이트 [CSV 다운로드] 파일을 브라우저에서 읽어 보낸 줄들)
 *
 * 같은 파일을 다시 올려도 예약이 중복되지 않습니다.
 * 이미 알림을 보낸(픽업가능) 건은 CSV가 `예약`이어도 그대로 둡니다.
 */
export async function POST(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: { rows?: IncomingRow[] };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "CSV 내용을 읽지 못했어요." }, 400);
  }

  const incoming = Array.isArray(body.rows) ? body.rows : [];
  if (!incoming.length) return noStore({ error: "등록할 주문이 없어요." }, 400);
  if (incoming.length > 3000) return noStore({ error: "한 번에 3,000건까지만 올릴 수 있어요." }, 400);

  const rows: CsvOrderRow[] = [];
  let dropped = 0;
  for (const raw of incoming) {
    const row = sanitize(raw);
    if (row) rows.push(row);
    else dropped += 1;
  }
  if (!rows.length) return noStore({ error: "전화끝(뒷 4자리)과 상품명이 있는 줄이 없어요." }, 400);

  const state = await getState();
  const now = new Date().toISOString();
  const counts = applyCsvImport(state, rows, { now, nextId: newId });
  await saveState(state);

  return noStore({
    ok: true,
    ...counts,
    dropped,
    items: state.items.length,
    reservations: state.reservations.length,
    message: summarize(counts, dropped),
  });
}

function summarize(
  counts: {
    createdItems: number;
    updatedItems: number;
    createdReservations: number;
    updatedReservations: number;
    unchangedReservations: number;
    cancelledReservations: number;
  },
  dropped: number,
): string {
  const parts = [
    `주문 ${counts.createdReservations}건 새로 · ${counts.updatedReservations}건 갱신`,
  ];
  if (counts.unchangedReservations) parts.push(`이미 있던 ${counts.unchangedReservations}건 그대로`);
  if (counts.cancelledReservations) parts.push(`취소 ${counts.cancelledReservations}건`);
  if (counts.createdItems) parts.push(`품목 ${counts.createdItems}개 추가`);
  if (dropped) parts.push(`읽지 못한 줄 ${dropped}`);
  return parts.join(" · ");
}
