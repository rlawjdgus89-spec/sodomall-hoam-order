import type { PaymentStatus, PickupStatus, Reservation, StoreState } from "./types";
import type { CsvOrderRow } from "./csvImport";

/**
 * 주문목록 CSV를 앱 데이터에 반영합니다.
 *
 * - 같은 파일을 두 번 올려도 예약이 늘지 않습니다.
 *   ① 관리자 사이트의 예약 ID(externalId)가 같으면 같은 건
 *   ② ID가 없으면 상품·뒷번호·닉네임·주문일시가 같으면 같은 건
 * - 이미 [입고 완료]로 알림을 보낸 건은 CSV가 `예약`이라고 해도 되돌리지 않습니다.
 * - `취소`·`노쇼`는 그대로 기록하고, 알림·합계에서는 빠집니다.
 *
 * 저장소나 시계에 기대지 않는 순수 함수라 테스트에서 그대로 부를 수 있습니다.
 */

export interface ImportOptions {
  now: string;
  nextId: (prefix: string) => string;
  /**
   * 매장에서 직접 손본 값을 지키는 모드 (소도몰 장부 자동연동).
   * - 메모: 앱에 적어 둔 메모가 있으면 장부의 빈 메모·다른 메모로 덮어쓰지 않습니다.
   * - 결제 상태·선결제: 이미 기록된 결제 상태를 장부 값으로 되돌리지 않습니다.
   * - 픽업일시: 앱에서 [픽업]을 눌러 남긴 시각을 그대로 둡니다.
   * CSV 파일을 직접 올릴 때는 이 옵션을 주지 않아 장부 기준으로 맞춥니다.
   */
  preserveLocal?: boolean;
}

export interface ImportCounts {
  createdItems: number;
  updatedItems: number;
  createdReservations: number;
  updatedReservations: number;
  unchangedReservations: number;
  cancelledReservations: number;
  skippedRows: number;
  totalRows: number;
  arrivalDates: string[];
}

export function itemKey(name: string, arrivalDate: string): string {
  return `${name.replace(/\s+/g, "").toLowerCase()}|${arrivalDate}`;
}

const ACTIVE_NOTIFY: PickupStatus[] = ["waiting", "confirmed", "ready"];

/** CSV의 결제 칸(선결제·결제완료/미결제/환불)을 관리자 주문목록의 결제 상태로 */
export function paymentStatusFromCsv(row: CsvOrderRow): PaymentStatus | undefined {
  if (row.payment === "paid") return "결제완료";
  if (row.payment === "unpaid" || row.payment === "refunded") return "미결제";
  if (row.prepaid) return "결제완료";
  return undefined;
}

export function mergeCsvStatus(current: PickupStatus, incoming: PickupStatus): PickupStatus {
  if (incoming === "cancelled") return "cancelled";
  if (current === "cancelled") return incoming;
  if (incoming === "picked") return "picked";
  if (current === "picked") return "picked";
  if (current === "noshow" && incoming !== "ready") return "noshow";
  if (current === "ready" && (incoming === "waiting" || incoming === "confirmed")) return "ready";
  return incoming;
}

function findItem(state: StoreState, name: string, arrivalDate: string) {
  const key = itemKey(name, arrivalDate);
  return state.items.find((item) => itemKey(item.name, item.arrivalDate || "") === key);
}

function findReservation(
  state: StoreState,
  itemId: string,
  row: CsvOrderRow,
): Reservation | undefined {
  if (row.externalId) {
    const byExternal = state.reservations.find((entry) => entry.externalId === row.externalId);
    if (byExternal) return byExternal;
  }
  const sameItem = state.reservations.filter(
    (entry) => entry.itemId === itemId && entry.phone4 === row.phone4,
  );
  const nickname = row.nickname.trim().toLowerCase();
  const withNick = sameItem.filter((entry) => (entry.nickname ?? "").trim().toLowerCase() === nickname);
  if (row.orderedAt) {
    const exact = withNick.find((entry) => entry.orderedAt === row.orderedAt);
    if (exact) return exact;
  }
  if (withNick.length === 1) return withNick[0];
  if (!nickname) {
    const noNick = sameItem.filter((entry) => !(entry.nickname ?? "").trim());
    if (noNick.length === 1) return noNick[0];
  }
  return undefined;
}

export function applyCsvImport(state: StoreState, rows: CsvOrderRow[], opts: ImportOptions): ImportCounts {
  const counts: ImportCounts = {
    createdItems: 0,
    updatedItems: 0,
    createdReservations: 0,
    updatedReservations: 0,
    unchangedReservations: 0,
    cancelledReservations: 0,
    skippedRows: 0,
    totalRows: rows.length,
    arrivalDates: [],
  };
  const touchedItems = new Set<string>();

  for (const row of rows) {
    const name = row.product.trim().slice(0, 80);
    if (!name || row.phone4.length !== 4) {
      counts.skippedRows += 1;
      continue;
    }

    let item = findItem(state, name, row.arrivalDate);
    if (!item) {
      // 이름이 같고 입고일이 비어 있던 품목이 있으면 그 품목에 날짜를 채워 넣습니다.
      const blank = state.items.find(
        (entry) => !entry.arrivalDate && itemKey(entry.name, "") === itemKey(name, ""),
      );
      if (blank && row.arrivalDate) {
        blank.arrivalDate = row.arrivalDate;
        blank.updatedAt = opts.now;
        item = blank;
        counts.updatedItems += 1;
      }
    }
    if (!item) {
      item = {
        id: opts.nextId("i"),
        name,
        price: 0,
        arrivalDate: row.arrivalDate,
        createdAt: opts.now,
        updatedAt: opts.now,
      };
      state.items = [item, ...state.items];
      counts.createdItems += 1;
    }

    const unitPrice =
      row.amount && row.amount > 0 && row.qty > 0 ? Math.round(row.amount / row.qty) : 0;
    if (unitPrice && !item.price) item.price = unitPrice;
    if (row.arrivalDate && !item.arrivalDate) item.arrivalDate = row.arrivalDate;
    item.updatedAt = opts.now;
    touchedItems.add(item.id);
    if (!counts.arrivalDates.includes(item.arrivalDate)) counts.arrivalDates.push(item.arrivalDate);

    const existing = findReservation(state, item.id, row);
    const incomingStatus = row.status;

    if (existing) {
      const nextStatus = mergeCsvStatus(existing.status, incomingStatus);
      let changed = false;
      if (nextStatus !== existing.status) {
        existing.status = nextStatus;
        changed = true;
      }
      if (row.nickname && existing.nickname !== row.nickname) {
        existing.nickname = row.nickname;
        changed = true;
      }
      if (row.qty > 0 && existing.qty !== row.qty) {
        existing.qty = row.qty;
        changed = true;
      }
      if (row.amount !== null && existing.amount !== row.amount) {
        existing.amount = row.amount;
        changed = true;
      }
      if (row.payment || row.prepaid) {
        const keepPayment = Boolean(opts.preserveLocal) && Boolean(existing.paymentStatus);
        if (!keepPayment) {
          if (existing.prepaid !== row.prepaid) {
            existing.prepaid = row.prepaid;
            changed = true;
          }
          const paymentStatus = paymentStatusFromCsv(row);
          if (paymentStatus && existing.paymentStatus !== paymentStatus) {
            existing.paymentStatus = paymentStatus;
            changed = true;
          }
        }
      }
      if (nextStatus === "picked" && row.pickupAt && existing.pickedUpAt !== row.pickupAt) {
        if (!opts.preserveLocal || !existing.pickedUpAt) {
          existing.pickedUpAt = row.pickupAt;
          changed = true;
        }
      }
      if (row.orderedAt && existing.orderedAt !== row.orderedAt) {
        existing.orderedAt = row.orderedAt;
        changed = true;
      }
      if (row.pickupAt && existing.pickupAt !== row.pickupAt) {
        if (!opts.preserveLocal || !existing.pickupAt) {
          existing.pickupAt = row.pickupAt;
          changed = true;
        }
      }
      if (row.memo && existing.memo !== row.memo) {
        if (!opts.preserveLocal || !existing.memo) {
          existing.memo = row.memo;
          changed = true;
        }
      }
      if (row.externalId && existing.externalId !== row.externalId) {
        existing.externalId = row.externalId;
        changed = true;
      }
      if (changed) {
        existing.updatedAt = opts.now;
        counts.updatedReservations += 1;
      } else {
        counts.unchangedReservations += 1;
      }
      if (existing.status === "cancelled") counts.cancelledReservations += 1;
      continue;
    }

    const reservation: Reservation = {
      id: opts.nextId("r"),
      itemId: item.id,
      phone4: row.phone4,
      qty: row.qty,
      status: incomingStatus,
      createdAt: opts.now,
      updatedAt: opts.now,
    };
    if (row.nickname) reservation.nickname = row.nickname;
    if (row.amount !== null) reservation.amount = row.amount;
    if (row.payment) reservation.prepaid = row.prepaid;
    const paymentStatus = paymentStatusFromCsv(row);
    if (paymentStatus) reservation.paymentStatus = paymentStatus;
    if (row.orderedAt) reservation.orderedAt = row.orderedAt;
    if (row.pickupAt) {
      reservation.pickupAt = row.pickupAt;
      if (incomingStatus === "picked") reservation.pickedUpAt = row.pickupAt;
    }
    if (row.externalId) reservation.externalId = row.externalId;
    if (row.memo) reservation.memo = row.memo;
    state.reservations.push(reservation);
    counts.createdReservations += 1;
    if (reservation.status === "cancelled") counts.cancelledReservations += 1;
  }

  return counts;
}

/** 품목 하나를 알림 대상으로 볼 때 빠지는 예약(취소·픽업완료·노쇼)인지 */
export function isNotifiable(status: PickupStatus): boolean {
  return ACTIVE_NOTIFY.includes(status);
}
