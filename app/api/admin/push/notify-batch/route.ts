import { isAdmin, unauthorized } from "@/lib/auth";
import { STORE, formatPrice } from "@/lib/catalog";
import {
  buildBatchMessage,
  describeBatch,
  planBatchNotify,
  resolveBatchRecipients,
  subscriptionsOfCustomers,
} from "@/lib/batchNotify";
import { sendToSubscription } from "@/lib/push";
import { getState, newId, saveState } from "@/lib/store";
import type { PushLogError } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * [선택 품목 입고 완료 · 알림 보내기]
 *
 * 품목을 여러 개 골라 한 번에 보낼 수 있습니다.
 * - 고른 품목의 예약을 모두 `픽업가능`으로 바꾸고
 * - 손님(뒷번호) 한 명당 **알림 한 통**만 보냅니다.
 *   예) `효성어묵 외 2건이 입고됐어요! (총 15,800원)`
 * - 취소·픽업완료·노쇼 예약은 알림에서 빠집니다.
 * - `dryRun: true`이면 아무것도 바꾸지 않고 몇 명에게 어떤 문구가 갈지만 돌려줍니다.
 */
export async function POST(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: { itemIds?: string[]; includeWaiting?: boolean; dryRun?: boolean; message?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }

  const itemIds = Array.isArray(body.itemIds) ? body.itemIds.map(String).filter(Boolean) : [];
  if (!itemIds.length) return noStore({ error: "입고 완료할 품목을 골라 주세요." }, 400);
  if (itemIds.length > 200) return noStore({ error: "한 번에 200개 품목까지만 고를 수 있어요." }, 400);
  const includeWaiting = body.includeWaiting !== false;
  const dryRun = body.dryRun === true;

  const state = await getState();
  const registered = new Set(state.customers.map((customer) => customer.phone4));
  const subscribed = new Set(
    state.customers
      .filter((customer) => (customer.pushSubscriptions?.length ?? 0) > 0)
      .map((customer) => customer.phone4),
  );
  const plan = planBatchNotify(state, itemIds, includeWaiting, { registered, subscribed });
  // 같은 뒷번호를 쓰는 손님이 여럿이면 닉네임이 같은 손님에게만 보냅니다.
  const recipients = resolveBatchRecipients(state.customers, plan.groups);

  const preview = recipients.targets.slice(0, 5).map(({ group, generic }) => ({
    phone4: group.phone4,
    nickname: group.nickname,
    ...buildBatchMessage(group, STORE.name),
    amount: group.amount,
    count: group.count,
    generic: Boolean(generic),
  }));

  if (dryRun) {
    return noStore({
      ok: true,
      dryRun: true,
      items: plan.itemIds.length,
      targetCustomers: recipients.targets.length,
      targetReservations: plan.targetReservationIds.length,
      registered: plan.registered,
      unregistered: plan.unregistered,
      noSub: plan.noSub,
      sharedPhones: recipients.sharedPhones,
      genericRecipients: recipients.genericRecipients,
      skippedPicked: plan.skippedPicked,
      skippedCancelled: plan.skippedCancelled,
      skippedNoShow: plan.skippedNoShow,
      skippedWaiting: plan.skippedWaiting,
      preview,
      message: describeBatch(plan, recipients.targets.length),
    });
  }

  const now = new Date().toISOString();
  const itemById = new Map(state.items.map((item) => [item.id, item]));

  // 1) 품목·예약을 픽업가능으로
  for (const id of plan.itemIds) {
    const item = itemById.get(id);
    if (!item) continue;
    item.readyAt = now;
    item.updatedAt = now;
  }
  const targetIds = new Set(plan.targetReservationIds);
  for (const reservation of state.reservations) {
    if (!targetIds.has(reservation.id)) continue;
    reservation.status = "ready";
    reservation.updatedAt = now;
  }

  // 2) 손님 한 명당 한 통
  let sent = 0;
  let expired = 0;
  let stale = 0;
  let failed = 0;
  let noSub = 0;
  let unregistered = 0;
  const expiredEndpoints = new Set<string>();
  const staleEndpoints = new Set<string>();
  const failures: PushLogError[] = [];
  const custom = String(body.message ?? "").trim().slice(0, 80);

  for (const target of recipients.targets) {
    const group = target.group;
    const subscriptions = subscriptionsOfCustomers(target.customers);
    if (!target.customers.length) {
      unregistered += 1;
      continue;
    }
    if (!subscriptions.length) {
      noSub += 1;
      continue;
    }

    const message = buildBatchMessage(group, STORE.name);
    const payload = {
      title: message.title,
      body:
        custom ||
        (target.generic
          ? "입고된 상품이 있어요. 앱에서 내 내역을 확인해 주세요."
          : message.body),
      url: `/?p=${group.phone4}`,
      tag: message.tag,
      icon: "/icon-192.png",
    };

    let delivered = false;
    let sawExpired = false;
    let sawStale = false;
    let sawFailure = false;
    for (const subscription of subscriptions) {
      const result = await sendToSubscription(subscription, payload);
      if (result.ok) {
        delivered = true;
      } else if (result.expired) {
        sawExpired = true;
        expiredEndpoints.add(subscription.endpoint);
      } else if (result.stale) {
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

  const dropEndpoints = new Set<string>([...expiredEndpoints, ...staleEndpoints]);
  if (dropEndpoints.size) {
    for (const customer of state.customers) {
      customer.pushSubscriptions = (customer.pushSubscriptions ?? []).filter(
        (subscription) => !dropEndpoints.has(subscription.endpoint),
      );
    }
  }

  const itemNames = plan.itemIds
    .map((id) => itemById.get(id)?.name)
    .filter((name): name is string => Boolean(name));
  const itemName = itemNames.length
    ? `${itemNames[0]}${itemNames.length > 1 ? ` 외 ${itemNames.length - 1}건` : ""}`
    : "선택 품목";
  const totalAmount = plan.groups.reduce((sum, group) => sum + group.amount, 0);
  const lastError = failures.length ? failures[failures.length - 1] : undefined;

  state.pushLogs = [
    {
      id: newId("l"),
      itemId: plan.itemIds[0] ?? "",
      itemIds: plan.itemIds,
      itemName,
      customers: recipients.targets.length,
      sent,
      noSub,
      unregistered,
      expired,
      stale,
      failed,
      ...(lastError ? { lastError, errors: failures.slice(0, 5) } : {}),
      at: now,
    },
    ...state.pushLogs,
  ].slice(0, 50);

  await saveState(state);

  const parts = [`손님 ${sent}명에게 알림을 보냈어요`];
  if (noSub) parts.push(`알림 안 켠 손님 ${noSub}명`);
  if (unregistered) parts.push(`번호 미등록 ${unregistered}명`);
  if (recipients.genericRecipients) {
    parts.push(`닉네임 미등록 ${recipients.genericRecipients}명(상품명 없이 안내)`);
  }
  if (plan.skippedWaiting) parts.push(`예약대기 ${plan.skippedWaiting}명 제외`);
  if (plan.skippedPicked) parts.push(`이미 픽업완료 ${plan.skippedPicked}건`);
  if (plan.skippedCancelled) parts.push(`취소 ${plan.skippedCancelled}건`);
  if (plan.skippedNoShow) parts.push(`노쇼 ${plan.skippedNoShow}건`);
  if (expired) parts.push(`구독 만료 ${expired}명`);
  if (stale) parts.push(`알림 다시 연결 필요 ${stale}명`);
  if (failed) parts.push(`전송 실패 ${failed}명`);

  return noStore({
    ok: true,
    items: plan.itemIds.length,
    itemIds: plan.itemIds,
    itemName,
    totalAmount,
    totalAmountText: formatPrice(totalAmount),
    targetCustomers: recipients.targets.length,
    targetReservations: plan.targetReservationIds.length,
    sent,
    noSub,
    unregistered,
    sharedPhones: recipients.sharedPhones,
    genericRecipients: recipients.genericRecipients,
    expired,
    stale,
    failed,
    skippedPicked: plan.skippedPicked,
    skippedCancelled: plan.skippedCancelled,
    skippedNoShow: plan.skippedNoShow,
    skippedWaiting: plan.skippedWaiting,
    errors: failures.slice(0, 5),
    lastError: lastError ?? null,
    notifiedAt: now,
    message: recipients.targets.length ? parts.join(" · ") : "알림을 받을 예약이 없어요. 품목은 픽업가능으로 바꿔 두었습니다.",
  });
}
