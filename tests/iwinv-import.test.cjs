const test = require("node:test");
const assert = require("node:assert/strict");

const { importIwinvRows } = require("../.test-build/lib/iwinvImport.js");
const { fetchIwinvOrdersClient } = require("../.test-build/lib/iwinvClient.js");

function emptyState() {
  return { version: 2, customers: [], items: [], reservations: [], pushLogs: [], seq: 1 };
}

function idMaker() {
  let n = 0;
  return (prefix) => `${prefix}${++n}`;
}

function raw(over = {}) {
  return {
    reservation_id: 933445,
    member_phone: "1103",
    member_nickname: "유민 준우",
    product_name: "크리스피 표고버섯트러플",
    stock_in_date: "2026-12-10",
    quantity: 2,
    total_amount: 3980,
    status: "reserved",
    payment_status: "unpaid",
    note: null,
    created_at: "2026-12-05 13:06:03",
    message_sent_at: "2026-12-05 09:30:00",
    pickup_at: null,
    order_source: "sodomall",
    ...over,
  };
}

test("폰이 받아 온 장부 줄을 주문으로 반영하고 결과 문구를 만든다", () => {
  const state = emptyState();
  const result = importIwinvRows(
    state,
    [
      raw({ reservation_id: 11 }),
      raw({ reservation_id: 12, product_name: "오뎅모둠", member_phone: "4871", status: "picked_up", payment_status: "paid" }),
    ],
    { now: "2026-12-05T12:00:00.000Z", nextId: idMaker(), today: "2026-12-05", fetched: 2, pages: 4 },
  );

  assert.equal(result.mapped, 2);
  assert.equal(result.dropped, 0);
  assert.equal(result.counts.createdItems, 2);
  assert.equal(result.counts.createdReservations, 2);
  assert.equal(state.items.length, 2);
  assert.equal(state.reservations.length, 2);
  assert.match(result.message, /주문 2건 새로/);
  assert.equal(state.iwinvLast.at, "2026-12-05T12:00:00.000Z");
  assert.equal(state.iwinvLast.message, result.message);
  assert.equal(result.lastSyncAt, "2026-12-05T12:00:00.000Z");
});

test("같은 장부를 두 번 저장해도 주문이 늘지 않는다", () => {
  const state = emptyState();
  const nextId = idMaker();
  const rows = [raw({ reservation_id: 21 }), raw({ reservation_id: 22, member_phone: "4871" })];
  importIwinvRows(state, rows, { now: "2026-12-05T12:00:00.000Z", nextId, today: "2026-12-05" });
  const second = importIwinvRows(state, rows, { now: "2026-12-05T12:05:00.000Z", nextId, today: "2026-12-05" });

  assert.equal(state.reservations.length, 2);
  assert.equal(second.counts.createdReservations, 0);
  assert.equal(second.counts.unchangedReservations, 2);
  assert.match(second.message, /0건 새로/);
});

test("매장에서 손본 메모·결제 상태는 장부 값으로 되돌리지 않는다", () => {
  const state = emptyState();
  const nextId = idMaker();
  const rows = [raw({ reservation_id: 31, note: "장부 메모" })];
  importIwinvRows(state, rows, { now: "2026-12-05T12:00:00.000Z", nextId, today: "2026-12-05" });

  const saved = state.reservations[0];
  saved.memo = "매장에서 적음";
  saved.paymentStatus = "결제완료";

  importIwinvRows(state, [raw({ reservation_id: 31, note: "장부 메모2", payment_status: "unpaid" })], {
    now: "2026-12-05T12:05:00.000Z",
    nextId,
    today: "2026-12-05",
  });

  assert.equal(state.reservations[0].memo, "매장에서 적음");
  assert.equal(state.reservations[0].paymentStatus, "결제완료");
});

test("전화끝·상품명이 없는 줄은 건너뛰고 몇 건인지 알려 준다", () => {
  const state = emptyState();
  const result = importIwinvRows(
    state,
    [raw({ reservation_id: 41 }), raw({ reservation_id: 42, member_phone: "" })],
    { now: "2026-12-05T12:00:00.000Z", nextId: idMaker(), today: "2026-12-05" },
  );

  assert.equal(result.mapped, 1);
  assert.equal(result.dropped, 1);
  assert.equal(state.reservations.length, 1);
});

test("오래된 건을 뺐다거나 일부만 받았다는 폰의 안내를 메시지에 담는다", () => {
  const state = emptyState();
  const result = importIwinvRows(state, [raw({ reservation_id: 51 })], {
    now: "2026-12-05T12:00:00.000Z",
    nextId: idMaker(),
    today: "2026-12-05",
    skippedOld: 7,
    truncated: true,
  });

  assert.match(result.message, /오래된 7건은 뺐어요/);
  assert.match(result.message, /일부만 받았어요/);
});

test("폰 클라이언트는 장부에 직접 붙고, 주문은 필요한 칸만 남겨 돌려준다", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const parsed = new URL(String(url));
    if (parsed.searchParams.get("__path") === "auth/login") {
      return new Response(JSON.stringify({ access_token: "tok", role: "seller", username: "0011" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    const status = parsed.searchParams.get("status");
    const body = status === "reserved" ? [raw({ reservation_id: 61, secret_field: "do-not-send" })] : [];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json", "X-Total-Count": String(body.length) },
    });
  };

  try {
    const stages = [];
    const result = await fetchIwinvOrdersClient(
      { id: "0011", pw: "secret" },
      { onProgress: (event) => stages.push(event.stage) },
    );

    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].reservation_id, 61);
    assert.equal(result.rows[0].secret_field, undefined); // 필요한 칸만 남김
    assert.ok(calls.every((call) => call.url.startsWith("https://sodomall1.iwinv.net/api.php")));
    assert.ok(stages.includes("login"));
    assert.ok(stages.includes("page"));
    assert.deepEqual(JSON.parse(calls[0].init.body), { username: "0011", password: "secret" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
