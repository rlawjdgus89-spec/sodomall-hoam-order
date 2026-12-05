const test = require("node:test");
const assert = require("node:assert/strict");

const { planBatchNotify, buildBatchMessage } = require("../.test-build/lib/batchNotify.js");

function item(id, name, arrivalDate) {
  return { id, name, price: 0, arrivalDate, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" };
}

function reservation(id, itemId, phone4, qty, status, extra) {
  return {
    id,
    itemId,
    phone4,
    qty,
    status,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  };
}

function state() {
  const items = [item("i1", "효성어묵", "2026-12-09"), item("i2", "오드퍼퓸", "2026-12-09"), item("i3", "수미감자", "2026-12-11")];
  const reservations = [
    reservation("r1", "i1", "0112", 2, "confirmed", { nickname: "꼼지", amount: 11800 }),
    reservation("r2", "i2", "0112", 1, "confirmed", { nickname: "꼼지", amount: 5900 }),
    reservation("r3", "i3", "0112", 1, "waiting", { nickname: "꼼지", amount: 3000 }),
    reservation("r4", "i1", "4871", 3, "confirmed", { nickname: "나동이맘", amount: 17700 }),
    reservation("r5", "i1", "9396", 1, "picked", { nickname: "하늘", amount: 5900 }),
  ];
  return { items, reservations };
}

test("손님 한 명이 여러 품목을 샀어도 알림은 한 통으로 묶는다", () => {
  const plan = planBatchNotify(state(), ["i1", "i2"], true);
  assert.equal(plan.itemIds.length, 2);
  assert.equal(plan.groups.length, 2); // 0112, 4871 (9396은 픽업완료)
  assert.equal(plan.targetReservationIds.length, 3);
  assert.equal(plan.skippedPicked, 1);

  const group = plan.groups.find((entry) => entry.phone4 === "0112");
  assert.equal(group.lines.length, 2);
  assert.equal(group.count, 2);
  assert.equal(group.itemCount, 2);
  assert.equal(group.qty, 3);
  assert.equal(group.amount, 17700);
  assert.equal(group.nickname, "꼼지");
});

test("알림 문구는 대표 상품 + 외 N건 + 합계", () => {
  const plan = planBatchNotify(state(), ["i1", "i2"], true);
  const group = plan.groups.find((entry) => entry.phone4 === "0112");
  const message = buildBatchMessage(group, "소도몰 충주호암점");
  assert.equal(message.body, "효성어묵 외 1건이 입고됐어요! (총 17,700원 · 2건)");
  assert.match(message.title, /픽업 가능/);
});

test("예약대기를 빼고 보낼 수 있다", () => {
  const plan = planBatchNotify(state(), ["i1", "i3"], false);
  assert.equal(plan.skippedWaiting, 1);
  assert.equal(plan.groups.some((entry) => entry.phone4 === "0112" && entry.lines.length === 2), false);
  assert.equal(plan.targetReservationIds.length, 2); // r1, r4
});

test("취소·노쇼는 알림에서 빠진다", () => {
  const base = state();
  base.reservations.push(reservation("r6", "i3", "1111", 1, "cancelled", { amount: 1000 }));
  base.reservations.push(reservation("r7", "i3", "2222", 1, "noshow", { amount: 2000 }));
  const plan = planBatchNotify(base, ["i3"], true);
  assert.equal(plan.skippedCancelled, 1);
  assert.equal(plan.skippedNoShow, 1);
  assert.equal(plan.groups.length, 1);
  assert.equal(plan.groups[0].phone4, "0112");
});

test("알림을 켠 손님·번호만 등록한 손님·미등록을 구분한다", () => {
  const plan = planBatchNotify(state(), ["i1", "i2"], true, {
    registered: new Set(["0112", "4871"]),
    subscribed: new Set(["0112"]),
  });
  assert.equal(plan.registered, 1);
  assert.equal(plan.noSub, 1);
  assert.equal(plan.unregistered, 0);

  const plan2 = planBatchNotify(state(), ["i1", "i2"], true, {
    registered: new Set(["0112"]),
    subscribed: new Set(["0112"]),
  });
  assert.equal(plan2.registered, 1);
  assert.equal(plan2.unregistered, 1);
});

test("전부 선결제면 합계 대신 '선결제 완료'로 알린다", () => {
  const base = {
    items: [item("i1", "효성어묵", "2026-12-09")],
    reservations: [reservation("r1", "i1", "0112", 1, "confirmed", { amount: 0, prepaid: true })],
  };
  const message = buildBatchMessage(planBatchNotify(base, ["i1"], true).groups[0], "소도몰 충주호암점");
  assert.equal(message.body, "효성어묵이 입고됐어요! (선결제 완료)");
});

test("없는 품목 ID는 조용히 빼고 알려 준다", () => {
  const plan = planBatchNotify(state(), ["i1", "없음"], true);
  assert.deepEqual(plan.itemIds, ["i1"]);
  assert.deepEqual(plan.missingItemIds, ["없음"]);
});

const { resolveBatchRecipients } = require("../.test-build/lib/batchNotify.js");

function customer(id, phone4, nickname, endpoints) {
  return {
    id,
    phone: `010-0000-${phone4}`,
    phone4,
    nickname,
    consentAt: "2026-12-01T00:00:00.000Z",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    pushSubscriptions: (endpoints ?? []).map((endpoint) => ({
      endpoint,
      keys: { p256dh: "p", auth: "a" },
      createdAt: "2026-12-01T00:00:00.000Z",
    })),
  };
}

test("같은 뒷번호라도 닉네임이 다르면 알림을 따로 만든다", () => {
  const base = {
    items: [item("i1", "효성어묵", "2026-12-09"), item("i2", "오드퍼퓸", "2026-12-09")],
    reservations: [
      reservation("r1", "i1", "0112", 1, "confirmed", { nickname: "꼼지", amount: 1000 }),
      reservation("r2", "i2", "0112", 1, "confirmed", { nickname: "나동이맘", amount: 2000 }),
    ],
  };
  const plan = planBatchNotify(base, ["i1", "i2"], true);
  assert.equal(plan.groups.length, 2);
  assert.deepEqual(
    plan.groups.map((group) => group.nickname).sort((a, b) => a.localeCompare(b, "ko")),
    ["꼼지", "나동이맘"],
  );
});

test("알림은 뒷번호 + 닉네임이 모두 같은 손님에게만 간다", () => {
  const customers = [
    customer("c1", "0112", "꼼지", ["e1"]),
    customer("c2", "0112", "나동이맘", ["e2"]),
  ];
  const base = {
    items: [item("i1", "효성어묵", "2026-12-09"), item("i2", "오드퍼퓸", "2026-12-09")],
    reservations: [
      reservation("r1", "i1", "0112", 1, "confirmed", { nickname: "꼼지", amount: 1000 }),
      reservation("r2", "i2", "0112", 1, "confirmed", { nickname: "나동이맘", amount: 2000 }),
    ],
  };
  const plan = planBatchNotify(base, ["i1", "i2"], true);
  const recipients = resolveBatchRecipients(customers, plan.groups);

  assert.equal(recipients.targets.length, 2);
  assert.equal(recipients.genericRecipients, 0);
  const forGgomsi = recipients.targets.find((target) => target.group.nickname === "꼼지");
  assert.deepEqual(forGgomsi.customers.map((entry) => entry.id), ["c1"]);
  const forNadongi = recipients.targets.find((target) => target.group.nickname === "나동이맘");
  assert.deepEqual(forNadongi.customers.map((entry) => entry.id), ["c2"]);
});

test("닉네임을 저장하지 않은 손님은 예전처럼 뒷번호로 안내만 받는다", () => {
  const customers = [
    customer("c1", "0112", "꼼지", ["e1"]),
    customer("c2", "0112", "", ["e2"]),
    customer("c3", "0112", "나동이맘", ["e3"]),
  ];
  const base = {
    items: [item("i1", "효성어묵", "2026-12-09"), item("i2", "오드퍼퓸", "2026-12-09")],
    reservations: [
      reservation("r1", "i1", "0112", 1, "confirmed", { nickname: "꼼지", amount: 1000 }),
      reservation("r2", "i2", "0112", 1, "confirmed", { nickname: "나동이맘", amount: 2000 }),
    ],
  };
  const recipients = resolveBatchRecipients(customers, planBatchNotify(base, ["i1", "i2"], true).groups);
  const generic = recipients.targets.find((target) => target.generic);
  assert.ok(generic);
  assert.deepEqual(generic.customers.map((entry) => entry.id), ["c2"]);
  assert.equal(recipients.genericRecipients, 1);
});

test("뒷번호가 겹치지 않으면 닉네임이 없어도 그대로 보낸다", () => {
  const customers = [customer("c1", "4871", "", ["e1"])];
  const base = {
    items: [item("i1", "효성어묵", "2026-12-09")],
    reservations: [reservation("r1", "i1", "4871", 2, "confirmed", { nickname: "나동이맘", amount: 11800 })],
  };
  const recipients = resolveBatchRecipients(customers, planBatchNotify(base, ["i1"], true).groups);
  assert.equal(recipients.targets.length, 1);
  assert.equal(recipients.targets[0].generic, undefined);
  assert.equal(recipients.targets[0].customers[0].id, "c1");
});
