import { digitsOnly } from "@/lib/phone";
import { buildLookupLines, chooseNickname, groupNicknames, summarizeLines } from "@/lib/lookup";
import { getState } from "@/lib/store";

export const dynamic = "force-dynamic";

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * 뒷 4자리로 내 픽업 내역 조회
 *
 * ⚠️ 응답에는 절대 전체 전화번호·이름·다른 손님 정보를 넣지 않습니다. (뒷 4자리 + 주문 상태만)
 *
 * 같은 뒷 4자리를 쓰는 손님이 둘 이상이면 **닉네임을 먼저 고르게** 합니다.
 *   - `{ phone4 }` 만 보내면 `needsNickname: true` 와 닉네임 목록만 돌려주고 주문은 비워 둡니다.
 *   - `{ phone4, nickname: "꼼지" }` 로 다시 보내면 그 닉네임의 주문만 돌려줍니다.
 * 한 명뿐이면 지금까지처럼 바로 주문을 돌려줍니다.
 */
export async function POST(request: Request) {
  let body: { phone4?: string; nickname?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "입력을 읽지 못했어요." }, 400);
  }

  const phone4 = digitsOnly(String(body.phone4 ?? "")).slice(-4);
  if (phone4.length !== 4) return noStore({ error: "연락처 뒤 4자리 숫자를 적어 주세요." }, 400);

  const state = await getState();
  const all = buildLookupLines(state.reservations, state.items, phone4);
  const choice = chooseNickname(all, body.nickname);
  const registered = state.customers.some((customer) => customer.phone4 === phone4);

  return noStore({
    ok: true,
    phone4,
    registered,
    needsNickname: choice.needsNickname,
    nicknameGroups: groupNicknames(all),
    selectedNickname: choice.selectedNickname,
    items: choice.lines,
    summary: summarizeLines(choice.lines),
  });
}
