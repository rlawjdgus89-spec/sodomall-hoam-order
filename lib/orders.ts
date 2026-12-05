import { isPickupStatus } from "./catalog";
import type { PaymentStatus, PickupStatus, Reservation } from "./types";

/**
 * 주문(예약) 한 줄을 다루는 순수 함수 모음.
 *
 * 소도몰 지점 관리자(`sodomall1.iwinv.net/seller`)의 주문목록처럼
 *   상태(예약·취소·픽업완료·노쇼) · 선결제(결제완료/미결제) · 메모
 * 를 한 줄에서 바로 바꾸기 위한 계산만 담습니다. 저장소에 기대지 않아 테스트에서 그대로 부를 수 있습니다.
 */

export const PAYMENT_OPTIONS: PaymentStatus[] = ["미결제", "결제완료"];

/** 관리자 주문목록 필터 — `예약`은 아직 픽업 전인 줄(예약대기·입고대기·픽업가능)을 모두 봅니다. */
export type StatusFilterKey = "reserved" | "cancelled" | "picked" | "noshow";

export const STATUS_FILTERS: { key: StatusFilterKey; label: string }[] = [
  { key: "reserved", label: "예약" },
  { key: "cancelled", label: "취소" },
  { key: "picked", label: "픽업완료" },
  { key: "noshow", label: "노쇼" },
];

/** 한 줄 수량이 이만큼이면 화면에서 붉게 짚어 줍니다 (매장 한도 확인용) */
export const HIGH_QTY = 10;

export function isHighQty(qty: number): boolean {
  return Number.isFinite(qty) && qty >= HIGH_QTY;
}

/**
 * 예전(결제 칸이 없던) 기록까지 안전하게 읽습니다.
 * - `paymentStatus`가 없으면 `prepaid`로 채웁니다.
 * - `pickedUpAt`이 없고 픽업완료면 CSV의 `pickupAt`을 씁니다.
 */
export function normalizeReservation(raw: unknown): Reservation | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;

  const id = typeof value.id === "string" ? value.id : "";
  const itemId = typeof value.itemId === "string" ? value.itemId : "";
  const phone4 = String(value.phone4 ?? "").replace(/\D/g, "").slice(-4);
  // id·품목이 없는 줄만 버립니다. 뒷번호가 짧은 기록도 지우지 않고 그대로 살립니다.
  if (!id || !itemId) return null;

  const qtyRaw = Math.floor(Number(value.qty ?? 1));
  const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 && qtyRaw <= 9999 ? qtyRaw : 1;
  const status: PickupStatus = isPickupStatus(value.status) ? value.status : "confirmed";
  const prepaid = value.prepaid === true;

  const paymentStatus: PaymentStatus =
    value.paymentStatus === "결제완료" || value.paymentStatus === "미결제"
      ? value.paymentStatus
      : prepaid
        ? "결제완료"
        : "미결제";

  const text = (key: string): string | undefined => {
    const raw = value[key];
    return typeof raw === "string" && raw.trim() ? raw : undefined;
  };

  const createdAt = text("createdAt") ?? new Date().toISOString();
  const pickupAt = text("pickupAt");
  const pickedUpAt = text("pickedUpAt") ?? (status === "picked" ? pickupAt : undefined);

  const reservation: Reservation = {
    id,
    itemId,
    phone4,
    qty,
    status,
    prepaid: prepaid || paymentStatus === "결제완료",
    paymentStatus,
    createdAt,
    updatedAt: text("updatedAt") ?? createdAt,
  };

  const nickname = text("nickname");
  if (nickname) reservation.nickname = nickname;
  if (typeof value.amount === "number" && Number.isFinite(value.amount)) {
    reservation.amount = Math.max(0, Math.round(value.amount));
  }
  const orderedAt = text("orderedAt");
  if (orderedAt) reservation.orderedAt = orderedAt;
  if (pickupAt) reservation.pickupAt = pickupAt;
  if (pickedUpAt) reservation.pickedUpAt = pickedUpAt;
  const memo = text("memo");
  if (memo) reservation.memo = memo;
  const externalId = text("externalId");
  if (externalId) reservation.externalId = externalId;

  return reservation;
}

export function paymentOf(reservation: Pick<Reservation, "paymentStatus" | "prepaid">): PaymentStatus {
  if (reservation.paymentStatus === "결제완료" || reservation.paymentStatus === "미결제") {
    return reservation.paymentStatus;
  }
  return reservation.prepaid ? "결제완료" : "미결제";
}

export function statusMatchesFilter(status: PickupStatus, filters: StatusFilterKey[]): boolean {
  if (!filters.length) return true;
  if (filters.includes("reserved")) {
    if (status === "waiting" || status === "confirmed" || status === "ready") return true;
  }
  if (filters.includes("picked") && status === "picked") return true;
  if (filters.includes("noshow") && status === "noshow") return true;
  if (filters.includes("cancelled") && status === "cancelled") return true;
  return false;
}

export interface ReservationPatch {
  status?: PickupStatus;
  paymentStatus?: PaymentStatus;
  /** `""`을 보내면 메모를 지웁니다 */
  memo?: string;
}

/**
 * 한 줄에 바꿀 값을 적용합니다. 바뀐 게 있으면 `true`.
 * - 픽업완료로 바꾸면 `pickedUpAt`을 남기고, 되돌리면 지웁니다.
 * - 결제 상태를 바꾸면 `선결제` 표시도 같이 맞춥니다.
 */
export function applyReservationEdit(
  reservation: Reservation,
  patch: ReservationPatch,
  now: string,
): boolean {
  let changed = false;

  if (patch.status && patch.status !== reservation.status) {
    reservation.status = patch.status;
    if (patch.status === "picked") {
      if (!reservation.pickedUpAt) reservation.pickedUpAt = now;
    } else if (reservation.pickedUpAt) {
      delete reservation.pickedUpAt;
    }
    changed = true;
  }

  if (patch.paymentStatus && patch.paymentStatus !== paymentOf(reservation)) {
    reservation.paymentStatus = patch.paymentStatus;
    reservation.prepaid = patch.paymentStatus === "결제완료";
    changed = true;
  }

  if (patch.memo !== undefined) {
    const memo = String(patch.memo).replace(/\s+/g, " ").trim().slice(0, 200);
    if ((reservation.memo ?? "") !== memo) {
      if (memo) reservation.memo = memo;
      else delete reservation.memo;
      changed = true;
    }
  }

  if (changed) reservation.updatedAt = now;
  return changed;
}

/** 화면에 보여 줄 짧은 상태 이름 — 관리자 주문목록 기준 */
export const ADMIN_STATUS_SHORT: Record<PickupStatus, string> = {
  waiting: "예약",
  confirmed: "예약",
  ready: "입고완료",
  picked: "픽업완료",
  noshow: "노쇼",
  cancelled: "취소",
};

/** 손님 화면 표의 상태 칸 */
export const CUSTOMER_STATUS_SHORT: Record<PickupStatus, string> = {
  waiting: "예약",
  confirmed: "예약",
  ready: "픽업가능",
  picked: "픽업완료",
  noshow: "노쇼",
  cancelled: "취소",
};
