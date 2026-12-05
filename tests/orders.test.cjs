const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeReservation,
  applyReservationEdit,
  paymentOf,
  statusMatchesFilter,
  isHighQty,
  ADMIN_STATUS_SHORT,
  CUSTOMER_STATUS_SHORT,
} = require("../.test-build/lib/orders.js");
const { parseOrderCsv, paymentFromLabel } = require("../.test-build/lib/csvImport.js");
const { applyCsvImport, paymentStatusFromCsv } = require("../.test-build/lib/importOrders.js");

const HEADER = "ID,전화끝,닉네임,입고일,상품,수량,금액,상태,결제,메모,주문일시,픽업일시";

function emptyState() {
  return { version: 2, customers: [], items: [], reservations: [], pushLogs: [], seq: 1 };
}

test("예전 기록(결제 칸이 없던 줄)도 결제 상태·픽업일시를 채워 읽는다", () => {
  const old = { id: "r1", itemId: "i1", phone4: "0995", qty: 2, status: "confirmed", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" };
  const parsed = normalizeReservation(old);
  assert.equal(parsed.paymentStatus, "미결제");
  assert.equal(parsed.prepaid, false);
  assert.equal(paymentOf(parsed), "미결제");

  const prepaid = normalizeReservation({ ...old, prepaid: true });
  assert.equal(prepaid.paymentStatus, "결제완료");
  assert.equal(paymentOf(prepaid), "결제완료");

  const picked = normalizeReservation({ ...old, status: "picked", pickupAt: "2026-12-05T13:20:00+09:00" });
  assert.equal(picked.pickedUpAt, "2026-12-05T13:20:00+09:00");

  // 메모·주문일시·닉네임이 없어도 undefined로 조용히 비워 둔다
  assert.equal(parsed.memo, undefined);
  assert.equal(parsed.orderedAt, undefined);
  assert.equal(parsed.nickname, undefined);
});

test("id·품목이 없는 줄은 버리고, 뒷번호가 짧은 기록은 살린다", () => {
  assert.equal(normalizeReservation(null), null);
  assert.equal(normalizeReservation({ id: "", itemId: "i1", phone4: "0995" }), null);
  assert.equal(normalizeReservation({ id: "r1", itemId: "", phone4: "0995" }), null);
  assert.equal(normalizeReservation({ id: "r1", itemId: "i1", phone4: "95" }).phone4, "95");
});

test("상태·결제·메모를 한 줄에서 바꾼다 (픽업일시 기록·되돌리기 포함)", () => {
  const reservation = normalizeReservation({
    id: "r1",
    itemId: "i1",
    phone4: "0995",
    qty: 1,
    status: "confirmed",
    createdAt: "2026-12-05T01:00:00.000Z",
  });

  assert.equal(applyReservationEdit(reservation, { status: "picked" }, "2026-12-05T04:30:00.000Z"), true);
  assert.equal(reservation.status, "picked");
  assert.equal(reservation.pickedUpAt, "2026-12-05T04:30:00.000Z");
  assert.equal(reservation.updatedAt, "2026-12-05T04:30:00.000Z");

  // 이미 픽업완료면 두 번 눌러도 픽업일시가 바뀌지 않는다
  applyReservationEdit(reservation, { status: "picked" }, "2026-12-05T05:00:00.000Z");
  assert.equal(reservation.pickedUpAt, "2026-12-05T04:30:00.000Z");

  applyReservationEdit(reservation, { status: "confirmed" }, "2026-12-05T06:00:00.000Z");
  assert.equal(reservation.pickedUpAt, undefined);

  applyReservationEdit(reservation, { paymentStatus: "결제완료" }, "2026-12-05T06:10:00.000Z");
  assert.equal(reservation.paymentStatus, "결제완료");
  assert.equal(reservation.prepaid, true);

  applyReservationEdit(reservation, { memo: "  생일 선물   포장  " }, "2026-12-05T06:20:00.000Z");
  assert.equal(reservation.memo, "생일 선물 포장");

  applyReservationEdit(reservation, { memo: "" }, "2026-12-05T06:30:00.000Z");
  assert.equal(reservation.memo, undefined);
});

test("바뀐 게 없으면 false (화면에서 저장 횟수를 줄이려고)", () => {
  const reservation = normalizeReservation({
    id: "r1",
    itemId: "i1",
    phone4: "0995",
    qty: 1,
    status: "confirmed",
    memo: "그대로",
    createdAt: "2026-12-05T01:00:00.000Z",
  });
  assert.equal(applyReservationEdit(reservation, { memo: "그대로" }, "2026-12-05T07:00:00.000Z"), false);
});

test("상태 체크 필터 — 예약은 픽업 전 줄을 모두 본다", () => {
  assert.equal(statusMatchesFilter("waiting", []), true);
  assert.equal(statusMatchesFilter("confirmed", ["reserved"]), true);
  assert.equal(statusMatchesFilter("ready", ["reserved"]), true);
  assert.equal(statusMatchesFilter("picked", ["reserved"]), false);
  assert.equal(statusMatchesFilter("picked", ["picked"]), true);
  assert.equal(statusMatchesFilter("noshow", ["noshow"]), true);
  assert.equal(statusMatchesFilter("cancelled", ["cancelled"]), true);
  assert.equal(statusMatchesFilter("cancelled", ["reserved", "picked"]), false);
});

test("수량 10개 이상이면 확인 필요로 본다", () => {
  assert.equal(isHighQty(9), false);
  assert.equal(isHighQty(10), true);
  assert.equal(isHighQty(40), true);
  assert.equal(isHighQty(Number.NaN), false);
});

test("표에 쓰는 짧은 상태 이름", () => {
  assert.equal(ADMIN_STATUS_SHORT.confirmed, "예약");
  assert.equal(ADMIN_STATUS_SHORT.ready, "입고완료");
  assert.equal(ADMIN_STATUS_SHORT.picked, "픽업완료");
  assert.equal(CUSTOMER_STATUS_SHORT.ready, "픽업가능");
  assert.equal(CUSTOMER_STATUS_SHORT.cancelled, "취소");
});

test("CSV의 결제 칸이 결제완료/미결제/픽업일시까지 들어온다", () => {
  const text = [
    HEADER,
    "1001,0112,꼼지,2026-12-09,효성어묵,2,11800,예약,결제완료,,2026-12-05 10:22,",
    "1002,4871,나동이맘,2026-12-11,진주햄,3,8970,픽업완료,미결제,,2026-12-04 18:01,2026-12-05 13:20",
    "1003,9396,하늘,2026-12-11,진주햄,1,2990,취소,환불,품절,2026-12-04 19:00,",
  ].join("\n");
  const parsed = parseOrderCsv(text, "2026-12-05");
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].memo, "");
  assert.equal(parsed.rows[0].orderedAt, "2026-12-05T10:22:00+09:00");
  assert.equal(parsed.rows[1].pickupAt, "2026-12-05T13:20:00+09:00");
  assert.equal(paymentStatusFromCsv(parsed.rows[0]), "결제완료");
  assert.equal(paymentStatusFromCsv(parsed.rows[1]), "미결제");
  assert.equal(paymentStatusFromCsv(parsed.rows[2]), "미결제");

  // 선결제 열만 있는 파일도 결제완료로 본다
  assert.deepEqual(paymentFromLabel("선결제"), { payment: "paid", prepaid: true });

  let n = 0;
  const state = emptyState();
  applyCsvImport(state, parsed.rows, {
    now: "2026-12-05T09:00:00+09:00",
    nextId: (prefix) => `${prefix}${(n += 1)}`,
  });

  const paid = state.reservations.find((entry) => entry.phone4 === "0112");
  assert.equal(paid.paymentStatus, "결제완료");
  assert.equal(paid.orderedAt, "2026-12-05T10:22:00+09:00");

  const picked = state.reservations.find((entry) => entry.phone4 === "4871");
  assert.equal(picked.status, "picked");
  assert.equal(picked.paymentStatus, "미결제");
  assert.equal(picked.pickedUpAt, "2026-12-05T13:20:00+09:00");

  // 같은 파일을 다시 올려도 결제 상태가 흔들리지 않는다
  const again = applyCsvImport(state, parsed.rows, {
    now: "2026-12-05T09:10:00+09:00",
    nextId: (prefix) => `${prefix}${(n += 1)}`,
  });
  assert.equal(again.createdReservations, 0);
  assert.equal(state.reservations.length, 3);
  assert.equal(state.reservations.find((entry) => entry.phone4 === "0112").paymentStatus, "결제완료");
});
