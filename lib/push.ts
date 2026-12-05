import webpush from "web-push";
import { getState, saveState } from "./store";
import type { PushSubscriptionRecord } from "./types";

/**
 * Web Push (VAPID)
 * - 환경변수 NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY 가 있으면 그 키를 씁니다.
 * - 없으면 첫 요청 때 자동으로 만들어 저장소에 보관합니다(로컬 체험·테스트용).
 *   자동 생성 키는 서버 저장소가 비워지면 바뀌므로, 실제 운영에서는 환경변수로 고정해 주세요.
 */

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export async function getVapidKeys(): Promise<VapidKeys> {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (publicKey && privateKey) return { publicKey, privateKey };

  const state = await getState();
  if (state.vapid?.publicKey && state.vapid?.privateKey) return state.vapid;

  const generated = webpush.generateVAPIDKeys();
  state.vapid = generated;
  await saveState(state);
  return generated;
}

export async function vapidSource(): Promise<"env" | "generated"> {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY ? "env" : "generated";
}

let configuredFor = "";

async function configure(): Promise<void> {
  const keys = await getVapidKeys();
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:sodomall-hoam@example.com";
  const stamp = `${subject}|${keys.publicKey}|${keys.privateKey.slice(0, 16)}`;
  if (configuredFor === stamp) return;
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
  configuredFor = stamp;
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  icon?: string;
}

export interface SendResult {
  ok: boolean;
  /** 구독이 만료·삭제된 경우 (404/410) */
  expired: boolean;
  statusCode?: number;
  error?: string;
}

export async function sendToSubscription(subscription: PushSubscriptionRecord, payload: PushPayload): Promise<SendResult> {
  await configure();
  try {
    await webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
      },
      JSON.stringify(payload),
      { TTL: 60 * 60 * 24 },
    );
    return { ok: true, expired: false };
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode;
    const expired = statusCode === 404 || statusCode === 410;
    return {
      ok: false,
      expired,
      statusCode,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
