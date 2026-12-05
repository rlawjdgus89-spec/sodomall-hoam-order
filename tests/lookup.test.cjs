const test = require("node:test");
const assert = require("node:assert/strict");

const { buildLookupLines, chooseNickname, groupNicknames, summarizeLines } = require("../.test-build/lib/lookup.js");

function item(id, name, arrivalDate, readyAt) {
  return { id, name, price: 1000, arrivalDate, readyAt, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" };
}

function reservation(id, itemId, phone4, nickname, extra = {}) {
  return {
    id,
    itemId,
    phone4,
    qty: 1,
    status: "confirmed",
    nickname,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  };
}

const items = [item("i1", "효성어묵", "2026-12-09"), item("i2", "오드퍼퓸", "2026-12-09", "2026-12-05T00:00:00.000Z")];

test("뒷번호 한 명이면 바로 그 사람 주문을 보여 준다", () => {
  const lines = buildLookupLines([reservation("r1", "i1", "0112", "꼼지")], items, "0112");
  const choice = chooseNickname(lines);
  assert.equal(choice.needsNickname, false);
  assert.equal(choice.lines.length, 1);
  assert.equal(choice.selectedNickname, "꼼지");
});

test("같은 뒷번호에 닉네임이 둘 이상이면 닉네임을 먼저 고르게 한다", () => {
  const lines = buildLookupLines(
    [
      reservation("r1", "i1", "0112", "꼼지"),
      reservation("r2", "i2", "0112", "나동이맘"),
      reservation("r3", "i1", "0112", "꼼지"),
    ],
    items,
    "0112",
  );

  const groups = groupNicknames(lines);
  assert.deepEqual(
    groups.map((group) => group.nickname),
    ["꼼지", "나동이맘"],
  );
  assert.equal(groups[0].count, 2);

  const none = chooseNickname(lines);
  assert.equal(none.needsNickname, true);
  assert.equal(none.lines.length, 0); // 다른 사람 물건을 먼저 보여 주지 않는다
  assert.equal(none.selectedNickname, null);

  const mine = chooseNickname(lines, "나동이맘");
  assert.equal(mine.needsNickname, false);
  assert.equal(mine.lines.length, 1);
  assert.equal(mine.lines[0].id, "r2");

  // 목록에 없는 닉네임을 보내면 다시 고르게 한다
  assert.equal(chooseNickname(lines, "없는이름").needsNickname, true);
});

test("이름 없이 주문한 건도 하나의 묶음으로 본다", () => {
  const lines = buildLookupLines(
    [reservation("r1", "i1", "0112", undefined), reservation("r2", "i2", "0112", "꼼지")],
    items,
    "0112",
  );
  const groups = groupNicknames(lines);
  assert.equal(groups.length, 2);
  assert.equal(groups[groups.length - 1].nickname, "");
  assert.equal(chooseNickname(lines).needsNickname, true);
  assert.equal(chooseNickname(lines, "").lines.length, 1);
});

test("금액 합계·픽업가능 수는 고른 사람 것만 센다", () => {
  const lines = buildLookupLines(
    [
      reservation("r1", "i1", "0112", "꼼지", { amount: 3000 }),
      reservation("r2", "i2", "0112", "나동이맘", { amount: 5000 }),
    ],
    items,
    "0112",
  );
  const mine = chooseNickname(lines, "꼼지");
  const summary = summarizeLines(mine.lines);
  assert.equal(summary.total, 1);
  assert.equal(summary.pickableAmount, 3000);
  assert.equal(summary.ready, 0);
});

test("입고 완료된 품목은 픽업가능으로 보여 준다", () => {
  const lines = buildLookupLines([reservation("r1", "i2", "0112", "꼼지")], items, "0112");
  assert.equal(lines[0].status, "ready");
  assert.equal(summarizeLines(lines).ready, 1);
});

test("다른 뒷번호의 주문은 섞이지 않는다", () => {
  const lines = buildLookupLines(
    [reservation("r1", "i1", "0112", "꼼지"), reservation("r2", "i1", "0113", "다른이")],
    items,
    "0112",
  );
  assert.equal(lines.length, 1);
  assert.equal(lines[0].id, "r1");
});

test("같은 상태면 최신 입고일이 먼저 온다", () => {
  const later = item("i3", "12월 14일 어묵", "2026-12-14");
  const lines = buildLookupLines(
    [
      reservation("r1", "i1", "0112", "꼼지"),
      reservation("r2", "i3", "0112", "꼼지"),
      reservation("r3", "i2", "0112", "꼼지"),
    ],
    [...items, later],
    "0112",
  );
  // i2는 입고 완료(픽업가능)라 맨 앞, 그 뒤는 최신 입고일 순서
  assert.deepEqual(
    lines.map((line) => line.itemId),
    ["i2", "i3", "i1"],
  );
});
