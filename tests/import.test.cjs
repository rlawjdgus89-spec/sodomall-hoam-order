const test = require("node:test");
const assert = require("node:assert/strict");

const { applyCsvImport } = require("../.test-build/lib/importOrders.js");

function emptyState() {
  return { version: 2, customers: [], items: [], reservations: [], pushLogs: [], seq: 1 };
}

function makeRows() {
  const base = {
    statusText: "예약",
    payment: "unpaid",
    prepaid: false,
    memo: "",
    orderedAt: "2026-12-05T10:22:00+09:00",
    pickupAt: "",
  };
  return [
    { ...base, externalId: "1001", phone4: "0112", nickname: "꼼지", product: "효성어묵", arrivalDate: "2026-12-09", qty: 2, amount: 11800, status: "confirmed" },
    { ...base, externalId: "1002", phone4: "0112", nickname: "꼼지", product: "오드퍼퓸", arrivalDate: "2026-12-09", qty: 1, amount: 5900, status: "confirmed" },
    { ...base, externalId: "1003", phone4: "4871", nickname: "나동이맘", product: "효성어묵", arrivalDate: "2026-12-09", qty: 3, amount: 17700, status: "confirmed" },
  ];
}

let counter = 0;
const nextId = (prefix) => `${prefix}${++counter}`;
const now = "2026-12-05T12:00:00.000Z";

test("CSV를 처음 올리면 품목·예약이 생긴다", () => {
  const state = emptyState();
  const counts = applyCsvImport(state, makeRows(), { now, nextId });
  assert.equal(counts.createdItems, 2);
  assert.equal(counts.createdReservations, 3);
  assert.equal(state.items.length, 2);
  assert.equal(state.reservations.length, 3);
  assert.deepEqual(counts.arrivalDates.sort(), ["2026-12-09"]);
});

test("같은 CSV를 다시 올려도 중복되지 않는다", () => {
  const state = emptyState();
  applyCsvImport(state, makeRows(), { now, nextId });
  const counts = applyCsvImport(state, makeRows(), { now, nextId });
  assert.equal(counts.createdItems, 0);
  assert.equal(counts.createdReservations, 0);
  assert.equal(counts.unchangedReservations, 3);
  assert.equal(state.items.length, 2);
  assert.equal(state.reservations.length, 3);
});

test("예약 ID가 없어도 상품·뒷번호·닉네임·주문일시로 같은 건을 찾는다", () => {
  const state = emptyState();
  applyCsvImport(state, makeRows(), { now, nextId });
  const rows = makeRows().map((row) => ({ ...row, externalId: "" }));
  const counts = applyCsvImport(state, rows, { now, nextId });
  assert.equal(counts.createdReservations, 0);
  assert.equal(state.reservations.length, 3);
});

test("수량·금액이 바뀌면 그 줄만 갱신한다", () => {
  const state = emptyState();
  applyCsvImport(state, makeRows(), { now, nextId });
  const rows = makeRows();
  rows[0].qty = 5;
  rows[0].amount = 29500;
  const counts = applyCsvImport(state, rows, { now, nextId });
  assert.equal(counts.updatedReservations, 1);
  assert.equal(counts.unchangedReservations, 2);
  const line = state.reservations.find((entry) => entry.externalId === "1001");
  assert.equal(line.qty, 5);
  assert.equal(line.amount, 29500);
});

test("이미 알림을 보낸 건은 CSV가 '예약'이어도 되돌리지 않는다", () => {
  const state = emptyState();
  applyCsvImport(state, makeRows(), { now, nextId });
  const line = state.reservations.find((entry) => entry.externalId === "1001");
  line.status = "ready";

  const rows = makeRows();
  applyCsvImport(state, rows, { now, nextId });
  assert.equal(line.status, "ready");
});

test("CSV가 픽업완료·취소·노쇼를 알려 오면 그대로 반영한다", () => {
  const state = emptyState();
  applyCsvImport(state, makeRows(), { now, nextId });
  const rows = makeRows();
  rows[0].status = "picked";
  rows[1].status = "cancelled";
  rows[2].status = "noshow";
  applyCsvImport(state, rows, { now, nextId });
  assert.equal(state.reservations.find((entry) => entry.externalId === "1001").status, "picked");
  assert.equal(state.reservations.find((entry) => entry.externalId === "1002").status, "cancelled");
  assert.equal(state.reservations.find((entry) => entry.externalId === "1003").status, "noshow");
});

test("같은 이름·입고일이면 품목을 하나로 모은다", () => {
  const state = emptyState();
  applyCsvImport(state, makeRows(), { now, nextId });
  const rows = [
    {
      externalId: "2001",
      phone4: "1111",
      nickname: "별이",
      product: "효성어묵",
      arrivalDate: "2026-12-09",
      qty: 1,
      amount: 5900,
      status: "confirmed",
      statusText: "예약",
      prepaid: false,
      payment: "unpaid",
      memo: "",
      orderedAt: "2026-12-05T11:00:00+09:00",
      pickupAt: "",
    },
  ];
  const counts = applyCsvImport(state, rows, { now, nextId });
  assert.equal(counts.createdItems, 0);
  assert.equal(state.items.length, 2);
  assert.equal(state.reservations.length, 4);
});

test("입고일이 다르면 다른 품목으로 둔다", () => {
  const state = { version: 2, customers: [], items: [], reservations: [], pushLogs: [], seq: 1 };
  const row = {
    externalId: "1",
    phone4: "0112",
    nickname: "",
    product: "수미감자",
    arrivalDate: "2026-12-11",
    qty: 1,
    amount: 3000,
    status: "confirmed",
    statusText: "",
    prepaid: false,
    payment: "",
    memo: "",
    orderedAt: "",
    pickupAt: "",
  };
  applyCsvImport(state, [row], { now, nextId });
  applyCsvImport(state, [{ ...row, externalId: "2", arrivalDate: "2026-12-15" }], { now, nextId });
  assert.equal(state.items.length, 2);
});

test("장부 자동연동은 앱에서 적은 메모·결제 상태·픽업 시각을 되돌리지 않는다", () => {
  const state = emptyState();
  applyCsvImport(state, makeRows(), { now, nextId });
  const target = state.reservations.find((entry) => entry.externalId === "1001");
  target.memo = "봉투 2장";
  target.paymentStatus = "결제완료";
  target.prepaid = true;
  target.status = "picked";
  target.pickedUpAt = "2026-12-05T13:20:00+09:00";

  const incoming = [
    {
      ...makeRows()[0],
      qty: 3,
      amount: 17700,
      memo: "장부 메모",
      payment: "unpaid",
      prepaid: false,
      status: "confirmed",
      pickupAt: "2026-12-05T13:40:00+09:00",
    },
  ];
  const counts = applyCsvImport(state, incoming, { now, nextId, preserveLocal: true });
  const after = state.reservations.find((entry) => entry.externalId === "1001");
  assert.equal(counts.updatedReservations, 1);
  assert.equal(after.qty, 3); // 수량·금액은 장부 기준으로 맞춤
  assert.equal(after.amount, 17700);
  assert.equal(after.memo, "봉투 2장"); // 앱 메모 유지
  assert.equal(after.paymentStatus, "결제완료"); // 앱 결제 상태 유지
  assert.equal(after.prepaid, true);
  assert.equal(after.status, "picked"); // 픽업완료 유지 (mergeCsvStatus)
  assert.equal(after.pickedUpAt, "2026-12-05T13:20:00+09:00"); // 앱에서 누른 시각 유지
});

test("CSV 파일을 직접 올릴 때는 지금처럼 장부 값으로 맞춘다", () => {
  const state = emptyState();
  applyCsvImport(state, makeRows(), { now, nextId });
  const target = state.reservations.find((entry) => entry.externalId === "1001");
  target.memo = "봉투 2장";

  applyCsvImport(
    state,
    [{ ...makeRows()[0], memo: "장부 메모" }],
    { now, nextId },
  );
  const after = state.reservations.find((entry) => entry.externalId === "1001");
  assert.equal(after.memo, "장부 메모");
});
