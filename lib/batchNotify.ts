import type { Customer, PickupItem, Reservation, StoreState } from "./types";

/**
 * 여러 품목을 한 번에 [입고 완료]할 때, 손님(번호)별로 알림을 **한 통으로 묶는** 계산.
 *
 * 손님 한 명이 같은 날 들어온 상품을 세 개 예약했으면 알림도 세 통이 아니라
 * `효성어묵 외 2건이 입고됐어요! (총 15,800원)` 한 통만 갑니다.
 *
 * 실제 발송·저장과 분리된 순수 함수라 테스트에서 그대로 부를 수 있습니다.
 */

export interface BatchLine {
  itemId: string;
  itemName: string;
  qty: number;
  amount: number;
  prepaid: boolean;
}

export interface BatchGroup {
  phone4: string;
  nickname: string;
  lines: BatchLine[];
  /** 손님이 매장에서 낼 금액 합계(선결제 0원 포함) */
  amount: number;
  /** 예약 줄 수 */
  count: number;
  /** 품목 수 */
  itemCount: number;
  qty: number;
}

export interface BatchPlan {
  /** 선택한 품목 중 실제로 있는 것 */
  itemIds: string[];
  missingItemIds: string[];
  groups: BatchGroup[];
  targetReservationIds: string[];
  /** 알림에서 뺀 수 */
  skippedPicked: number;
  skippedCancelled: number;
  skippedNoShow: number;
  skippedWaiting: number;
  /** 번호 등록이 안 된 예약자 수 */
  unregistered: number;
  /** 번호는 등록했는데 알림을 안 켠 손님 수 */
  noSub: number;
  /** 알림을 받을 수 있는 손님 수 */
  registered: number;
}

export interface PhoneSets {
  /** 번호를 등록한 손님(알림 여부 무관) */
  registered?: Set<string>;
  /** 알림을 켠 손님 */
  subscribed?: Set<string>;
}

function amountOf(reservation: Reservation, item?: PickupItem): number {
  if (typeof reservation.amount === "number") return reservation.amount;
  if (!item) return 0;
  return Math.max(0, item.price) * Math.max(0, reservation.qty);
}

export function planBatchNotify(
  state: Pick<StoreState, "items" | "reservations">,
  itemIds: string[],
  includeWaiting: boolean,
  phones: PhoneSets = {},
): BatchPlan {
  const wanted = [...new Set(itemIds.filter(Boolean))];
  const items = state.items.filter((item) => wanted.includes(item.id));
  const found = items.map((item) => item.id);
  const missingItemIds = wanted.filter((id) => !found.includes(id));

  const groups = new Map<string, BatchGroup>();
  const targetReservationIds: string[] = [];
  let skippedPicked = 0;
  let skippedCancelled = 0;
  let skippedNoShow = 0;
  let skippedWaiting = 0;

  for (const reservation of state.reservations) {
    if (!found.includes(reservation.itemId)) continue;
    if (reservation.status === "picked") {
      skippedPicked += 1;
      continue;
    }
    if (reservation.status === "cancelled") {
      skippedCancelled += 1;
      continue;
    }
    if (reservation.status === "noshow") {
      skippedNoShow += 1;
      continue;
    }
    if (reservation.status === "waiting" && !includeWaiting) {
      skippedWaiting += 1;
      continue;
    }

    const item = items.find((entry) => entry.id === reservation.itemId);
    const group =
      groups.get(reservation.phone4) ??
      ({
        phone4: reservation.phone4,
        nickname: "",
        lines: [],
        amount: 0,
        count: 0,
        itemCount: 0,
        qty: 0,
      } satisfies BatchGroup);

    if (!group.nickname && reservation.nickname) group.nickname = reservation.nickname;
    let line = group.lines.find((entry) => entry.itemId === reservation.itemId);
    if (!line) {
      line = {
        itemId: reservation.itemId,
        itemName: item?.name ?? "상품",
        qty: 0,
        amount: 0,
        prepaid: false,
      };
      group.lines.push(line);
    }
    line.qty += reservation.qty;
    line.amount += amountOf(reservation, item);
    line.prepaid = line.prepaid || Boolean(reservation.prepaid);

    group.amount += amountOf(reservation, item);
    group.qty += reservation.qty;
    group.count += 1;
    group.itemCount = group.lines.length;
    groups.set(reservation.phone4, group);
    targetReservationIds.push(reservation.id);
  }

  const list = [...groups.values()].sort((a, b) => a.phone4.localeCompare(b.phone4));
  const registeredSet = phones.registered ?? null;
  const subscribedSet = phones.subscribed ?? null;

  const unregistered = registeredSet
    ? list.filter((group) => !registeredSet.has(group.phone4)).length
    : 0;
  const noSub =
    registeredSet && subscribedSet
      ? list.filter((group) => registeredSet.has(group.phone4) && !subscribedSet.has(group.phone4)).length
      : 0;
  const registered =
    subscribedSet !== null
      ? list.filter((group) => subscribedSet.has(group.phone4)).length
      : list.length - unregistered - noSub;

  return {
    itemIds: found,
    missingItemIds,
    groups: list,
    targetReservationIds,
    skippedPicked,
    skippedCancelled,
    skippedNoShow,
    skippedWaiting,
    unregistered,
    noSub,
    registered,
  };
}

export function formatWon(value: number): string {
  return `${Math.max(0, Math.round(value)).toLocaleString("ko-KR")}원`;
}

/** 손님 한 명에게 보낼 알림 한 통 */
export function buildBatchMessage(
  group: BatchGroup,
  storeName: string,
): { title: string; body: string; tag: string } {
  const first = group.lines[0]?.itemName ?? "상품";
  const extraItems = Math.max(0, group.lines.length - 1);
  const summary = extraItems ? `${first} 외 ${extraItems}건` : first;
  const notes: string[] = [];
  if (group.amount > 0) notes.push(`총 ${formatWon(group.amount)}`);
  else if (group.lines.length && group.lines.every((line) => line.prepaid)) notes.push("선결제 완료");
  if (group.count > 1) notes.push(`${group.count}건`);

  return {
    title: `🧺 ${storeName} · 픽업 가능`,
    body: `${summary}이 입고됐어요!${notes.length ? ` (${notes.join(" · ")})` : ""}`,
    tag: `hoam-batch-${group.lines[0]?.itemId ?? "ready"}`,
  };
}

/** 사장님 화면에 보여 줄 미리보기 문구 */
export function describeBatch(plan: BatchPlan): string {
  if (!plan.groups.length) return "알림을 받을 예약이 없어요.";
  return `품목 ${plan.itemIds.length}개 → 손님 ${plan.groups.length}명에게 알림 ${plan.groups.length}통`;
}

/** 알림을 켠 손님의 구독 목록 */
export function subscriptionsOf(customers: Customer[], phone4: string) {
  return customers
    .filter((customer) => customer.phone4 === phone4)
    .flatMap((customer) => customer.pushSubscriptions ?? []);
}
