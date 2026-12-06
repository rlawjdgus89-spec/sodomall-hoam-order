import type { PickupStatus } from "./types";

export const STORE = {
  name: "소도몰 충주호암점",
  tagline: "카톡으로 예약하고, 입고되면 알림 받고, 매장에서 픽업",
  address: "충주시 호암수청1로 29",
  hours: "평일 13:00 ~ 20:00",
  closed: "토·일 휴무",
};

export function formatPrice(value: number): string {
  if (!value) return "";
  return `${value.toLocaleString("ko-KR")}원`;
}

/** 사장님 화면에서 쓰는 짧은 상태 이름 */
export const STATUS_LABEL: Record<PickupStatus, string> = {
  waiting: "예약대기",
  confirmed: "입고대기",
  ready: "픽업가능",
  picked: "픽업완료",
  noshow: "노쇼",
  cancelled: "취소",
};

/** 손님 화면에서 쓰는 말 */
export const CUSTOMER_STATUS_LABEL: Record<PickupStatus, string> = {
  waiting: "예약 접수",
  confirmed: "입고 기다리는 중",
  ready: "지금 픽업 가능",
  picked: "픽업 완료",
  noshow: "노쇼",
  cancelled: "취소됨",
};

export const CUSTOMER_STATUS_HINT: Record<PickupStatus, string> = {
  waiting: "카톡 예약이 접수됐어요. 수량이 확정되면 입고대기로 바뀝니다.",
  confirmed: "수량이 확정됐어요. 물건이 들어오면 알림을 보내 드립니다.",
  ready: "입고됐어요! 영업시간 안에 매장에서 찾아가 주세요.",
  picked: "픽업이 끝난 예약이에요.",
  noshow: "픽업하지 않은 예약이에요. 필요하시면 매장에 문의해 주세요.",
  cancelled: "취소된 예약이에요.",
};

export const STATUS_ORDER: Record<PickupStatus, number> = {
  ready: 0,
  confirmed: 1,
  waiting: 2,
  noshow: 3,
  picked: 4,
  cancelled: 5,
};

export function isPickupStatus(value: unknown): value is PickupStatus {
  return (
    value === "waiting" ||
    value === "confirmed" ||
    value === "ready" ||
    value === "picked" ||
    value === "noshow" ||
    value === "cancelled"
  );
}

/** 2026-12-05T... → 12/5 (Asia/Seoul) */
export function shortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });
}

export function shortDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** `2026-12-05 09:30` — 사장님 주문목록 표기 (한국 시간) */
export function compactDateTime(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("sv-SE", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * 픽업 완료를 누른 시각 — `12/6 12:25` (한국 시간)
 *
 * 사장님 화면과 주문목록의 `픽업완료 (12/6 12:25)` 표기에 씁니다.
 */
export function pickupStamp(iso: string | undefined): string {
  const text = compactDateTime(iso); // 2026-12-06 12:25
  if (!text) return "";
  const [day, time] = text.split(" ");
  const parts = (day ?? "").split("-");
  const month = Number(parts[1]);
  const date = Number(parts[2]);
  if (!month || !date || !time) return "";
  return `${month}/${date} ${time}`;
}

/** 표 안에서 쓰는 숫자 금액 (원 표기 없이) */
export function amountText(value: number): string {
  return Math.max(0, Math.round(value || 0)).toLocaleString("ko-KR");
}

/** "12/9" 같은 입고 예정일을 화면용으로 다듬기 */
export function prettyArrival(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${Number(m[2])}/${Number(m[3])}`;
  return raw;
}

export function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  const days = Math.floor(hours / 24);
  return `${days}일 전`;
}
