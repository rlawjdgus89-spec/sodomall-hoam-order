import { STATUS_ORDER } from "./catalog";
import { compareArrivalDesc } from "./dates";
import type { PickupItem, PickupStatus, Reservation } from "./types";

/**
 * 손님 화면 "내 픽업 내역" 계산 — 뒷 4자리 하나로 찾은 줄들에서
 *
 *  - 같은 뒷번호를 쓰는 사람이 여럿이면 **닉네임을 먼저 고르게** 하고
 *  - 고른 닉네임의 주문만 돌려주는 규칙을 담습니다.
 *
 * 저장소에 기대지 않는 순수 함수라 테스트에서 그대로 부를 수 있습니다.
 */

export interface LookupLine {
  id: string;
  itemId: string;
  name: string;
  price: number;
  qty: number;
  amount: number;
  arrivalDate: string;
  nickname: string;
  prepaid: boolean;
  status: PickupStatus;
  itemReady: boolean;
  orderedAt: string;
  /** 픽업 완료를 누른 시각 (없으면 빈 값) — 사장님 화면 `픽업완료 (12/6 12:25)` 표기용 */
  pickedUpAt?: string;
}

export interface NicknameGroup {
  /** 예약자 닉네임 (빈 값이면 '이름 없이 주문한 건') */
  nickname: string;
  /** 그 닉네임의 예약 줄 수 */
  count: number;
  /** 아직 픽업 전인 건수 */
  active: number;
}

function statusOf(reservation: Reservation, item: PickupItem): PickupStatus {
  if (
    reservation.status === "picked" ||
    reservation.status === "ready" ||
    reservation.status === "cancelled" ||
    reservation.status === "noshow"
  ) {
    return reservation.status;
  }
  if (reservation.status === "confirmed" && item.readyAt) return "ready";
  return reservation.status;
}

/** 뒷 4자리로 찾은 예약 줄들 (입고일·상품명 순) */
export function buildLookupLines(
  reservations: Reservation[],
  items: PickupItem[],
  phone4: string,
): LookupLine[] {
  const lines: LookupLine[] = [];
  for (const reservation of reservations) {
    if (reservation.phone4 !== phone4) continue;
    const item = items.find((entry) => entry.id === reservation.itemId);
    if (!item) continue;
    lines.push({
      id: reservation.id,
      itemId: item.id,
      name: item.name,
      price: item.price,
      qty: reservation.qty,
      amount:
        typeof reservation.amount === "number" ? reservation.amount : Math.max(0, item.price) * reservation.qty,
      arrivalDate: item.arrivalDate,
      nickname: reservation.nickname ?? "",
      prepaid: Boolean(reservation.prepaid),
      status: statusOf(reservation, item),
      itemReady: Boolean(item.readyAt),
      orderedAt: reservation.orderedAt ?? reservation.createdAt,
      pickedUpAt: reservation.pickedUpAt ?? (reservation.status === "picked" ? reservation.pickupAt : undefined),
    });
  }

  // 픽업할 게 먼저, 그 다음은 **최신 입고일이 먼저**(12/14 → 12/9 → 11/26 …).
  lines.sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      compareArrivalDesc(a.arrivalDate, b.arrivalDate) ||
      a.name.localeCompare(b.name, "ko"),
  );
  return lines;
}

/** 닉네임별 묶음 — 픽업 전 건수가 많은 순, 이름 없는 묶음은 맨 뒤 */
export function groupNicknames(lines: LookupLine[]): NicknameGroup[] {
  const map = new Map<string, NicknameGroup>();
  for (const line of lines) {
    const group = map.get(line.nickname) ?? { nickname: line.nickname, count: 0, active: 0 };
    group.count += 1;
    if (line.status === "waiting" || line.status === "confirmed" || line.status === "ready") group.active += 1;
    map.set(line.nickname, group);
  }
  return [...map.values()].sort((a, b) => {
    if (!a.nickname) return 1;
    if (!b.nickname) return -1;
    return b.active - a.active || b.count - a.count || a.nickname.localeCompare(b.nickname, "ko");
  });
}

export interface LookupSummary {
  total: number;
  ready: number;
  upcoming: number;
  picked: number;
  readyAmount: number;
  pickableAmount: number;
  nicknames: string[];
  checkedAt: string;
}

export function summarizeLines(lines: LookupLine[], now: Date = new Date()): LookupSummary {
  const payable = lines.filter(
    (line) => line.status !== "picked" && line.status !== "cancelled" && line.status !== "noshow",
  );
  return {
    total: lines.length,
    ready: lines.filter((line) => line.status === "ready").length,
    upcoming: lines.filter((line) => line.status === "waiting" || line.status === "confirmed").length,
    picked: lines.filter((line) => line.status === "picked").length,
    readyAmount: lines.filter((line) => line.status === "ready").reduce((sum, line) => sum + line.amount, 0),
    pickableAmount: payable.reduce((sum, line) => sum + line.amount, 0),
    nicknames: [...new Set(lines.map((line) => line.nickname).filter(Boolean))],
    checkedAt: now.toISOString(),
  };
}

export interface NicknameChoice {
  /** 닉네임을 골라야 하는지 */
  needsNickname: boolean;
  /** 실제로 돌려줄 줄 (골라야 하면 빈 배열) */
  lines: LookupLine[];
  /** 고른 닉네임 (골라야 하면 null) */
  selectedNickname: string | null;
}

/**
 * 같은 뒷번호를 쓰는 사람이 둘 이상이면 닉네임을 고르게 합니다.
 * - `nickname`을 안 보냈거나 목록에 없는 값이면 `needsNickname: true` + 빈 줄
 * - 한 명뿐이면 보낸 값과 상관없이 그 사람 줄 전부
 */
export function chooseNickname(lines: LookupLine[], nickname?: string | null): NicknameChoice {
  const groups = groupNicknames(lines);
  if (groups.length <= 1) {
    return { needsNickname: false, lines, selectedNickname: groups[0]?.nickname ?? "" };
  }
  if (nickname === undefined || nickname === null) {
    return { needsNickname: true, lines: [], selectedNickname: null };
  }
  const wanted = String(nickname).replace(/\s+/g, " ").trim().slice(0, 30);
  const picked = lines.filter((line) => line.nickname === wanted);
  if (!picked.length) return { needsNickname: true, lines: [], selectedNickname: null };
  return { needsNickname: false, lines: picked, selectedNickname: wanted };
}
