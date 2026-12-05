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

/** VAPID_SUBJECT가 비었거나 형식이 틀렸을 때 쓰는 기본 값 */
export const DEFAULT_VAPID_SUBJECT = "mailto:sodomall-hoam@example.com";

/**
 * VAPID_SUBJECT 방어 처리.
 *
 * web-push의 setVapidDetails는 subject가 `mailto:...` 또는 `https://...` URL이 아니면
 * 그 자리에서 예외를 던집니다. 그러면 알림이 한 건도 나가지 않고, 발송 API도 통째로 실패합니다.
 * Vercel 환경변수에 `sodomall@naver.com` 처럼 mailto: 없이 넣는 실수가 흔해서
 * 아래처럼 자동으로 고쳐 씁니다.
 *   - "sodomall@naver.com"      → "mailto:sodomall@naver.com"
 *   - "mailto:" (주소 없음)      → 기본 값
 *   - "http://..."              → "https://..." 로 바꿈 (web-push는 https만 허용)
 *   - 그 밖의 알아볼 수 없는 값   → 기본 값
 */
export function normalizeVapidSubject(raw?: string | null): string {
  const value = (raw ?? "").trim();
  if (!value) return DEFAULT_VAPID_SUBJECT;

  // 이미 mailto: 로 시작 — 주소가 비어 있으면 기본 값
  if (/^mailto:/i.test(value)) {
    const address = value.slice(7).trim();
    return address ? `mailto:${address}` : DEFAULT_VAPID_SUBJECT;
  }

  // https:// 주소는 그대로 사용
  if (/^https:\/\//i.test(value)) return value;

  // http:// 는 https:// 로 승격
  if (/^http:\/\//i.test(value)) {
    const upgraded = value.replace(/^http:\/\//i, "https://");
    try {
      new URL(upgraded);
      return upgraded;
    } catch {
      return DEFAULT_VAPID_SUBJECT;
    }
  }

  // 메일 주소만 적힌 경우 mailto: 를 붙임
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;

  // 도메인만 적힌 경우(예: "sodomall-hoam.vercel.app") https:// 로
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/.*)?$/i.test(value)) return `https://${value}`;

  return DEFAULT_VAPID_SUBJECT;
}

let configuredFor = "";

async function configure(): Promise<void> {
  const keys = await getVapidKeys();
  const subject = normalizeVapidSubject(process.env.VAPID_SUBJECT);
  const stamp = `${subject}|${keys.publicKey}|${keys.privateKey.slice(0, 16)}`;
  if (configuredFor === stamp) return;

  try {
    webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
    configuredFor = stamp;
  } catch (error) {
    // 그래도 거부되면(예상 못 한 값) 기본 값으로 한 번 더 시도합니다.
    // 여기서 또 실패하면 아래 sendToSubscription의 catch가 원인을 기록합니다.
    console.warn("[push] VAPID_SUBJECT를 그대로 쓸 수 없어 기본 값으로 바꿉니다:", sanitizePushError(error instanceof Error ? error.message : String(error)));
    webpush.setVapidDetails(DEFAULT_VAPID_SUBJECT, keys.publicKey, keys.privateKey);
    configuredFor = `${DEFAULT_VAPID_SUBJECT}|${keys.publicKey}|${keys.privateKey.slice(0, 16)}`;
  }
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
  /** VAPID 공개키가 구독을 만든 키와 달라 계속 실패하는 경우 — 구독을 정리하고 다시 구독해야 함 */
  stale: boolean;
  /** 푸시 서비스가 돌려준 HTTP 상태 코드 (설정 오류면 없음) */
  statusCode?: number;
  /** 구독 endpoint의 호스트만 (경로·토큰 제외) */
  host?: string;
  /** 실패 원인 메시지 — URL·긴 토큰은 가린 상태 */
  error?: string;
}

/** endpoint에서 호스트만 뽑습니다. 전체 URL·토큰은 로그에 남기지 않습니다. */
export function endpointHost(endpoint: string): string | undefined {
  try {
    return new URL(endpoint).host;
  } catch {
    return undefined;
  }
}

/**
 * 에러 메시지에서 개인정보가 될 수 있는 부분을 지웁니다.
 * - 전체 URL → [호스트] 로 치환
 * - 40자 이상의 긴 토큰/base64 문자열 → ***
 * - 300자에서 자름
 */
export function sanitizePushError(message: string): string {
  return message
    .replace(/https?:\/\/[^\s"'<>)]+/g, (url) => {
      try {
        return `[${new URL(url).host}]`;
      } catch {
        return "[링크]";
      }
    })
    .replace(/[A-Za-z0-9_-]{40,}/g, "***")
    .slice(0, 300);
}

/**
 * VAPID 키 불일치(subscription이 다른 키로 만들어짐) 판별.
 *
 * 구글 푸시(FCM)는 서버가 지금 쓰는 공개키와 구독을 만들 때 쓴 키가 다르면
 *   403 · "the VAPID credentials in the authorization header do not correspond to
 *          the credentials used to create the subscriptions."
 * 를 돌려줍니다. 이런 구독은 몇 번을 다시 보내도 같은 오류라서,
 * 만료(410)와 마찬가지로 정리해 두어야 죽은 구독이 계속 재시도되지 않습니다.
 *
 * 반대로 401(서명 오류)은 서버 키 설정 문제일 수 있어 구독을 지우지 않습니다.
 * (키를 바로잡으면 같은 구독으로 다시 보낼 수 있음)
 */
export function isStaleSubscription(statusCode: number | undefined, message: string): boolean {
  if (!message) return false;
  // 애플·모질라 등이 돌려주는 키 해시 불일치 표기
  if (/VapidPkHashMismatch/i.test(message)) return true;
  if (/application[_\s-]?server[_\s-]?key/i.test(message) && /(mismatch|correspond|not match)/i.test(message)) return true;
  if (statusCode !== 403) return false;
  return /vapid/i.test(message);
}

export async function sendToSubscription(subscription: PushSubscriptionRecord, payload: PushPayload): Promise<SendResult> {
  const host = endpointHost(subscription.endpoint);
  try {
    await configure();
    await webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
      },
      JSON.stringify(payload),
      { TTL: 60 * 60 * 24 },
    );
    return { ok: true, expired: false, stale: false, host };
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode;
    const expired = statusCode === 404 || statusCode === 410;

    const rawBody = (error as { body?: unknown }).body;
    const bodyText = typeof rawBody === "string" ? rawBody : rawBody ? JSON.stringify(rawBody) : "";
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = sanitizePushError([rawMessage, bodyText].filter(Boolean).join(" · "));
    const stale = !expired && isStaleSubscription(statusCode, message);

    return {
      ok: false,
      expired,
      stale,
      statusCode,
      host,
      error: message || "알 수 없는 오류",
    };
  }
}
