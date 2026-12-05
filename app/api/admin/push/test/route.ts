import { isAdmin, unauthorized } from "@/lib/auth";
import { STORE } from "@/lib/catalog";
import { sendToSubscription } from "@/lib/push";
import { getState, saveState } from "@/lib/store";
import type { PushLogError } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/** 사장님이 알림이 제대로 오는지 확인하는 테스트 발송 (뒷 4자리 손님에게) */
export async function POST(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: { phone4?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }

  const phone4 = String(body.phone4 ?? "").replace(/\D/g, "").slice(-4);
  if (phone4.length !== 4) return noStore({ error: "뒷 4자리를 확인해 주세요." }, 400);

  const state = await getState();
  const customers = state.customers.filter((customer) => customer.phone4 === phone4);
  if (!customers.length) return noStore({ error: "그 뒷번호로 등록된 손님이 없어요." }, 404);

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = new Set<string>();
  const staleEndpoints = new Set<string>();
  const failures: PushLogError[] = [];

  for (const customer of customers) {
    for (const subscription of customer.pushSubscriptions ?? []) {
      const result = await sendToSubscription(subscription, {
        title: `🔔 ${STORE.name} 알림 테스트`,
        body: "알림이 잘 도착해요! 입고되면 이렇게 알려 드릴게요.",
        url: "/",
        tag: "hoam-test",
        icon: "/icon-192.png",
      });
      if (result.ok) sent += 1;
      else if (result.expired) expiredEndpoints.add(subscription.endpoint);
      else if (result.stale) {
        // 키가 바뀌어 계속 403이 나는 구독 — 원인은 남기고 구독은 정리합니다.
        staleEndpoints.add(subscription.endpoint);
        failures.push({
          statusCode: result.statusCode,
          host: result.host,
          message: result.error ?? "알 수 없는 오류",
        });
      } else {
        failed += 1;
        failures.push({
          statusCode: result.statusCode,
          host: result.host,
          message: result.error ?? "알 수 없는 오류",
        });
      }
    }
  }

  const dropEndpoints = new Set<string>([...expiredEndpoints, ...staleEndpoints]);
  if (dropEndpoints.size) {
    for (const customer of state.customers) {
      customer.pushSubscriptions = (customer.pushSubscriptions ?? []).filter(
        (subscription) => !dropEndpoints.has(subscription.endpoint),
      );
    }
    await saveState(state);
  }

  const devices = customers.reduce((sum, customer) => sum + (customer.pushSubscriptions?.length ?? 0), 0);
  if (!devices) {
    return noStore(
      {
        error: staleEndpoints.size
          ? "알림 연결이 끊겼어요. 손님 폰에서 알림을 한 번 더 켜 주셔야 해요."
          : "이 손님은 아직 알림을 켜지 않았어요.",
        sent,
        failed,
        expired: expiredEndpoints.size,
        stale: staleEndpoints.size,
      },
      409,
    );
  }

  return noStore({
    ok: true,
    sent,
    failed,
    expired: expiredEndpoints.size,
    stale: staleEndpoints.size,
    devices,
    errors: failures.slice(0, 5),
    lastError: failures.length ? failures[failures.length - 1] : null,
  });
}
