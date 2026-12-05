import { isAdmin, unauthorized } from "@/lib/auth";
import { STORE } from "@/lib/catalog";
import { sendToSubscription } from "@/lib/push";
import { getState, newId, saveState } from "@/lib/store";
import type { PushLogError } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * [입고 완료 · 무료 알림 보내기]
 * 품목 상태를 '픽업가능'으로 바꾸고, 그 품목을 예약한 손님 중 알림을 켜 둔 분들께
 * 웹 푸시를 보냅니다. 예약자 수 기준으로 성공/알림 꺼짐/번호 미등록/만료/실패를 돌려줍니다.
 */
export async function POST(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: { itemId?: string; message?: string; includeWaiting?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }

  const itemId = String(body.itemId ?? "");
  if (!itemId) return noStore({ error: "알림을 보낼 품목을 골라 주세요." }, 400);
  // 기본은 예약대기(대기자)까지 포함해 그 품목 예약자 전원에게 보냅니다.
  const includeWaiting = body.includeWaiting !== false;

  const state = await getState();
  const item = state.items.find((entry) => entry.id === itemId);
  if (!item) return noStore({ error: "품목을 찾지 못했어요." }, 404);

  const now = new Date().toISOString();
  item.readyAt = now;
  item.updatedAt = now;

  const allTargets = state.reservations.filter(
    (entry) =>
      entry.itemId === itemId &&
      (entry.status === "waiting" || entry.status === "confirmed" || entry.status === "ready"),
  );
  const targets = includeWaiting
    ? allTargets
    : allTargets.filter((entry) => entry.status !== "waiting");
  const waitingSkipped = allTargets.length - targets.length;
  for (const reservation of targets) {
    reservation.status = "ready";
    reservation.updatedAt = now;
  }

  const phone4Set = [...new Set(targets.map((entry) => entry.phone4))];
  const customers = state.customers.filter((customer) => phone4Set.includes(customer.phone4));

  let sent = 0;
  let noSub = 0;
  let expired = 0;
  let stale = 0;
  let failed = 0;
  const expiredEndpoints = new Set<string>();
  const staleEndpoints = new Set<string>();
  // 실패 원인 기록 — 개인정보(전체 endpoint·토큰)는 담지 않고 상태코드·호스트·메시지만
  const failures: PushLogError[] = [];

  const arrival = item.arrivalDate ? ` (${item.arrivalDate} 입고)` : "";
  const custom = String(body.message ?? "").trim().slice(0, 80);

  for (const customer of customers) {
    const subscriptions = customer.pushSubscriptions ?? [];
    if (!subscriptions.length) {
      noSub += 1;
      continue;
    }
    let delivered = false;
    let sawExpired = false;
    let sawStale = false;
    let sawFailure = false;
    for (const subscription of subscriptions) {
      const result = await sendToSubscription(subscription, {
        title: `🧺 ${STORE.name} · 픽업 가능`,
        body: custom || `${item.name}${arrival} 들어왔어요. 영업시간 안에 매장에서 찾아가 주세요!`,
        url: `/?p=${customer.phone4}`,
        tag: `hoam-item-${item.id}`,
        icon: "/icon-192.png",
      });
      if (result.ok) delivered = true;
      else if (result.expired) {
        sawExpired = true;
        expiredEndpoints.add(subscription.endpoint);
      } else if (result.stale) {
        // 키가 바뀌어 그 구독으로는 계속 403이 나는 경우.
        // 원인은 로그에 그대로 남기고(사장님이 무엇이 문제였는지 볼 수 있게), 구독은 정리해 둡니다.
        sawStale = true;
        staleEndpoints.add(subscription.endpoint);
        failures.push({
          statusCode: result.statusCode,
          host: result.host,
          message: result.error ?? "알 수 없는 오류",
        });
      } else {
        sawFailure = true;
        failures.push({
          statusCode: result.statusCode,
          host: result.host,
          message: result.error ?? "알 수 없는 오류",
        });
      }
    }
    if (delivered) sent += 1;
    else if (sawExpired) expired += 1;
    else if (sawStale) stale += 1;
    else if (sawFailure) failed += 1;
  }

  // 만료된 구독과 다시 연결해야 하는 구독은 정리해 둡니다(다음 발송에서 계속 재시도하지 않게).
  const dropEndpoints = new Set<string>([...expiredEndpoints, ...staleEndpoints]);
  if (dropEndpoints.size) {
    for (const customer of state.customers) {
      customer.pushSubscriptions = (customer.pushSubscriptions ?? []).filter(
        (subscription) => !dropEndpoints.has(subscription.endpoint),
      );
    }
  }

  const unregistered = Math.max(0, phone4Set.length - customers.length);

  const loggedErrors = failures.slice(0, 5);
  const lastError = failures.length ? failures[failures.length - 1] : undefined;

  state.pushLogs = [
    {
      id: newId("l"),
      itemId: item.id,
      itemName: item.name,
      sent,
      noSub,
      unregistered,
      expired,
      stale,
      failed,
      ...(lastError ? { lastError, errors: loggedErrors } : {}),
      at: now,
    },
    ...state.pushLogs,
  ].slice(0, 50);

  await saveState(state);

  const counts = { sent, noSub, unregistered, expired, stale, failed, total: phone4Set.length, waitingSkipped };
  return noStore({
    ok: true,
    item,
    reservations: targets.length,
    waitingSkipped,
    targetCustomers: phone4Set.length,
    registeredCustomers: customers.length,
    unregistered,
    sent,
    noSub,
    expired,
    stale,
    failed,
    errors: loggedErrors,
    lastError: lastError ?? null,
    message: sendMessage(counts),
  });
}

function sendMessage(counts: {
  sent: number;
  noSub: number;
  unregistered: number;
  expired: number;
  stale: number;
  failed: number;
  total: number;
  waitingSkipped: number;
}): string {
  if (!counts.total) {
    if (counts.waitingSkipped) {
      return `예약대기 ${counts.waitingSkipped}명은 알림에서 뺐어요. 품목은 픽업가능으로 바꿔 두었습니다.`;
    }
    return "예약한 손님이 없어요. 품목은 픽업가능으로 바꿔 두었습니다.";
  }
  const parts = [`손님 ${counts.sent}명에게 알림을 보냈어요`];
  if (counts.noSub) parts.push(`알림 안 켠 손님 ${counts.noSub}명`);
  if (counts.unregistered) parts.push(`번호 미등록 ${counts.unregistered}명`);
  if (counts.waitingSkipped) parts.push(`예약대기 ${counts.waitingSkipped}명 제외`);
  if (counts.expired) parts.push(`구독 만료 ${counts.expired}명`);
  if (counts.stale) parts.push(`알림 다시 연결 필요 ${counts.stale}명`);
  if (counts.failed) parts.push(`전송 실패 ${counts.failed}명`);
  return parts.join(" · ");
}
