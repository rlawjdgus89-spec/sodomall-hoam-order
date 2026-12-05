import { digitsOnly } from "@/lib/phone";
import { getState } from "@/lib/store";

export const dynamic = "force-dynamic";

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * 번호 등록 전에, 이 뒷 4자리로 주문한 **닉네임 목록**만 돌려줍니다.
 *
 * 같은 뒷 4자리를 여러 명이 쓰는 매장이라, 알림을 받으려는 손님이
 * 자기 닉네임을 고를 수 있어야 합니다. 주문 내용·금액·다른 정보는 넣지 않습니다.
 */
export async function POST(request: Request) {
  let body: { phone4?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "입력을 읽지 못했어요." }, 400);
  }

  const phone4 = digitsOnly(String(body.phone4 ?? "")).slice(-4);
  if (phone4.length !== 4) return noStore({ error: "연락처 뒤 4자리 숫자를 확인해 주세요." }, 400);

  const state = await getState();
  const counts = new Map<string, { count: number; active: number }>();

  for (const reservation of state.reservations) {
    if (reservation.phone4 !== phone4) continue;
    const nickname = (reservation.nickname ?? "").replace(/\s+/g, " ").trim().slice(0, 30);
    if (!nickname) continue;
    const entry = counts.get(nickname) ?? { count: 0, active: 0 };
    entry.count += 1;
    if (reservation.status === "waiting" || reservation.status === "confirmed" || reservation.status === "ready") {
      entry.active += 1;
    }
    counts.set(nickname, entry);
  }

  const nicknames = [...counts.entries()]
    .map(([nickname, value]) => ({ nickname, ...value }))
    .sort((a, b) => b.active - a.active || b.count - a.count || a.nickname.localeCompare(b.nickname, "ko"))
    .slice(0, 12);

  return noStore({ ok: true, phone4, nicknames });
}
