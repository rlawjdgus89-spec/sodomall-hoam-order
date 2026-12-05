const test = require("node:test");
const assert = require("node:assert/strict");

const { compareArrivalDesc, isStaleArrival, STALE_DAYS } = require("../.test-build/lib/dates.js");

test("입고일은 최신이 먼저, 날짜 없는 건 맨 뒤", () => {
  const dates = ["2026-06-19", "2026-12-11", "", "2026-12-14", "2026-09-06", "-"];
  const sorted = [...dates].sort(compareArrivalDesc);
  assert.deepEqual(sorted, ["2026-12-14", "2026-12-11", "2026-09-06", "2026-06-19", "", "-"]);
});

test("오래된 주문 기준(기본 90일) — 딱 90일 전까지는 그대로 보여 준다", () => {
  assert.equal(STALE_DAYS, 90);
  const today = "2026-12-05";
  assert.equal(isStaleArrival("2026-09-06", today), false); // 딱 90일 전
  assert.equal(isStaleArrival("2026-09-05", today), true);
  assert.equal(isStaleArrival("2026-06-19", today), true);
  assert.equal(isStaleArrival("2026-12-14", today), false);
  // 입고일이 없으면(=미정) 오래된 주문으로 몰지 않습니다.
  assert.equal(isStaleArrival("", today), false);
  assert.equal(isStaleArrival("-", today), false);
});
