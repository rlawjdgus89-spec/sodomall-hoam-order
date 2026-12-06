const test = require("node:test");
const assert = require("node:assert/strict");

const { pickupStamp } = require("../.test-build/lib/catalog.js");
const { applyReservationEdit } = require("../.test-build/lib/orders.js");

function reservation(extra = {}) {
  return {
    id: "r1",
    itemId: "i1",
    phone4: "0112",
    qty: 2,
    status: "ready",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  };
}

test("픽업 완료 시각은 한국 시간 12/6 12:25 모양으로 보여 준다", () => {
  // UTC 03:25 = 한국 12:25
  assert.equal(pickupStamp("2026-12-06T03:25:00.000Z"), "12/6 12:25");
});

test("픽업 완료 시각 — 자정 넘김·한 자리 월/일도 한국 날짜로 맞춘다", () => {
  assert.equal(pickupStamp("2026-12-05T15:05:00.000Z"), "12/6 00:05"); // 한국 12/6 00:05
  assert.equal(pickupStamp("2027-01-09T01:07:00+09:00"), "1/9 01:07");
});

test("픽업 완료 시각이 없거나 이상하면 빈 값", () => {
  assert.equal(pickupStamp(undefined), "");
  assert.equal(pickupStamp(""), "");
  assert.equal(pickupStamp("픽업 안 함"), "");
});

test("픽업 완료를 누른 지금 시각이 pickedUpAt에 남는다 (선택 픽업과 같은 길)", () => {
  const one = reservation({ id: "a" });
  applyReservationEdit(one, { status: "picked" }, "2026-12-06T03:25:00.000Z");
  assert.equal(one.status, "picked");
  assert.equal(one.pickedUpAt, "2026-12-06T03:25:00.000Z");
  assert.equal(pickupStamp(one.pickedUpAt), "12/6 12:25");

  const two = reservation({ id: "b", status: "confirmed" });
  applyReservationEdit(two, { status: "picked" }, "2026-12-06T03:25:00.000Z");
  assert.equal(two.pickedUpAt, "2026-12-06T03:25:00.000Z");
});

test("픽업을 되돌리면 pickedUpAt을 지운다", () => {
  const picked = reservation({ status: "picked", pickedUpAt: "2026-12-06T03:25:00.000Z" });
  applyReservationEdit(picked, { status: "ready" }, "2026-12-06T04:00:00.000Z");
  assert.equal(picked.pickedUpAt, undefined);
});

const { buildLookupLines } = require("../.test-build/lib/lookup.js");

test("픽업조회 줄에도 픽업 완료 시각이 함께 온다", () => {
  const items = [
    {
      id: "i1",
      name: "효성어묵",
      price: 3000,
      arrivalDate: "2026-12-09",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ];
  const lines = buildLookupLines(
    [
      reservation({ id: "a", itemId: "i1", status: "picked", pickedUpAt: "2026-12-06T03:25:00.000Z" }),
      // 옛 장부에서 온 줄: pickupAt만 있는 경우
      reservation({ id: "b", itemId: "i1", status: "picked", pickupAt: "2026-12-05T01:10:00.000Z" }),
      reservation({ id: "c", itemId: "i1", status: "ready" }),
    ],
    items,
    "0112",
  );
  const byId = new Map(lines.map((line) => [line.id, line]));
  assert.equal(pickupStamp(byId.get("a").pickedUpAt), "12/6 12:25");
  assert.equal(pickupStamp(byId.get("b").pickedUpAt), "12/5 10:10");
  assert.equal(byId.get("c").pickedUpAt, undefined);
});
