import { after } from "next/server";
import { digitsOnly } from "@/lib/phone";
import { buildLookupLines, chooseNickname, groupNicknames, summarizeLines } from "@/lib/lookup";
import { autoSyncDue, resolveIwinvCredentials, runAutoSync } from "@/lib/iwinvSync";
import { getState } from "@/lib/store";
import type { StoreState } from "@/lib/types";

export const dynamic = "force-dynamic";
// 자동 연동이 응답 뒤에도 장부를 다 받아 올 수 있게 여유를 둡니다. (응답 자체는 바로 갑니다)
export const maxDuration = 60;

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * 손님이 조회할 때 장부 자동 연동을 한 번 예약합니다.
 *
 * - 마지막 동기화로부터 10분이 지났을 때만 돕니다. (`autoSyncDue`)
 * - 응답은 기다리지 않고, 서버 함수가 살아 있는 동안(`after`) 장부를 받아 옵니다.
 *   받아 오는 데 10~40초 걸려서, 손님을 그만큼 세워 두지 않으려는 것입니다.
 * - 겹쳐 들어온 조회는 Upstash 락에 걸려 장부를 한 번만 부릅니다.
 */
function scheduleAutoSync(state: StoreState): void {
  if (!resolveIwinvCredentials(state)) return;
  if (!autoSyncDue(state.iwinvLast?.at, state.iwinvSync?.lastErrorAt)) return;
  const run = runAutoSync({ state, trigger: "lookup" });
  after(async () => {
    await run;
  });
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
  try {
    scheduleAutoSync(state);
  } catch {
    // `after`를 쓸 수 없는 환경에서도 조회는 그대로 동작해야 합니다.
  }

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
