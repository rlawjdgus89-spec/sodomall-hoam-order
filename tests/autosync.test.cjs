const test = require("node:test");
const assert = require("node:assert/strict");

const {
  AUTO_SYNC_COOLDOWN_MS,
  acquireSyncLock,
  autoSyncDue,
  autoSyncDueInSeconds,
  autoSyncStatus,
  releaseSyncLock,
  runAutoSync,
} = require("../.test-build/lib/iwinvSync.js");

function emptyState(over = {}) {
  return { version: 2, customers: [], items: [], reservations: [], pushLogs: [], seq: 1, ...over };
}

function idMaker() {
  let n = 0;
  return (prefix) => `${prefix}${++n}`;
}

function raw(over = {}) {
  return {
    reservation_id: 700001,
    member_phone: "1103",
    member_nickname: "꼬물이",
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

/** 장부 사이트 흉내 — 로그인 + 상태별 주문 목록 */
function fakeLedger(rowsByStatus, calls = []) {
  return async (url, init) => {
    calls.push({ url: String(url), init });
    const parsed = new URL(String(url));
    const path = parsed.searchParams.get("__path");
    if (path === "auth/login") {
      return new Response(JSON.stringify({ access_token: "tok", role: "seller", username: "0011" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    const status = parsed.searchParams.get("status");
    const body = rowsByStatus[status] ?? [];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json", "X-Total-Count": String(body.length) },
    });
  };
}

test("자동 연동 쿨타임: 마지막 동기화로부터 10분이 지나야 다시 받아 온다", () => {
  const now = new Date("2026-12-06T04:00:00.000Z");
  assert.equal(autoSyncDue(null, null, now), true, "한 번도 안 했으면 바로");
  assert.equal(autoSyncDue("2026-12-06T03:55:00.000Z", null, now), false, "5분 전이면 아직");
  assert.equal(autoSyncDue("2026-12-06T03:50:00.000Z", null, now), true, "10분 전이면 도래");
  assert.equal(autoSyncDue("2026-12-06T03:40:00.000Z", null, now, 30 * 60 * 1000), false, "쿨타임은 바꿀 수 있다");
  assert.equal(autoSyncDue("엉뚱한 값", null, now), true, "값이 깨졌으면 다시 시도");
  assert.equal(AUTO_SYNC_COOLDOWN_MS, 600000);
});

test("자동 연동 쿨타임: 방금 실패했으면 성공 시각이 오래됐어도 10분은 쉰다", () => {
  const now = new Date("2026-12-06T04:00:00.000Z");
  assert.equal(autoSyncDue("2026-12-06T03:00:00.000Z", "2026-12-06T03:59:00.000Z", now), false);
  assert.equal(autoSyncDue("2026-12-06T03:00:00.000Z", "2026-12-06T03:49:00.000Z", now), true);
});

test("다음 자동 연동까지 남은 초 — 화면 안내용", () => {
  const now = new Date("2026-12-06T04:00:00.000Z");
  const state = emptyState({ iwinvLast: { at: "2026-12-06T03:55:00.000Z", message: "이전" } });
  assert.equal(autoSyncDueInSeconds(state, now), 300);
  assert.equal(autoSyncDueInSeconds(emptyState(), now), 0);
});

test("락: 한 번에 하나만 잡히고, 풀면 다시 잡힌다", async () => {
  const first = await acquireSyncLock({ token: "a" });
  assert.ok(first, "첫 번째는 잡혀야 합니다");
  const second = await acquireSyncLock({ token: "b" });
  assert.equal(second, null, "동시에 두 번째는 잡히면 안 됩니다");
  await releaseSyncLock(first);
  const third = await acquireSyncLock({ token: "c" });
  assert.ok(third, "풀고 나면 다시 잡힙니다");
  await releaseSyncLock(third);
});

test("락: 남의 락은 지우지 않는다", async () => {
  const held = await acquireSyncLock({ token: "owner" });
  assert.ok(held);
  // 다른 토큰으로 풀기를 시도해도 살아 있어야 합니다.
  await releaseSyncLock({ ...held, token: "other" });
  const blocked = await acquireSyncLock({ token: "late" });
  assert.equal(blocked, null);
  await releaseSyncLock(held);
});

test("락: Upstash가 있으면 SET … EX … NX로 서버 간에도 하나만 잡힌다", async () => {
  const saved = { url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN };
  process.env.KV_REST_API_URL = "https://redis.example.com";
  process.env.KV_REST_API_TOKEN = "redis-token";
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : [];
    calls.push({ url: String(url), init, body });
    if (body[0] === "SET") return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
    return new Response(JSON.stringify({ result: 1 }), { status: 200 });
  };
  try {
    const lock = await acquireSyncLock({ fetchImpl, token: "tok-1", ttlSeconds: 45 });
    assert.ok(lock);
    assert.equal(lock.mode, "upstash");
    const setCall = calls.find((call) => call.body[0] === "SET");
    assert.equal(setCall.url, "https://redis.example.com");
    assert.deepEqual(setCall.body, ["SET", setCall.body[1], "tok-1", "EX", "45", "NX"]);
    assert.equal(setCall.init.method, "POST");

    await releaseSyncLock(lock, fetchImpl);
    const evalCall = calls.find((call) => call.body[0] === "EVAL");
    assert.ok(evalCall, "내가 잡은 락일 때만 지우도록 EVAL을 씁니다");
    assert.equal(evalCall.body[2], "1");
    assert.equal(evalCall.body[4], "tok-1");
    assert.ok(evalCall.body[1].includes("DEL"));
  } finally {
    if (saved.url === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = saved.url;
    if (saved.token === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = saved.token;
  }
});

test("락: 다른 요청이 잡고 있으면(result null) 비켜 주고, 락 서버가 이상하면 메모리 락으로 잡는다", async () => {
  const saved = { url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN };
  process.env.KV_REST_API_URL = "https://redis.example.com";
  process.env.KV_REST_API_TOKEN = "redis-token";
  try {
    const busy = await acquireSyncLock({
      token: "x",
      fetchImpl: async () => new Response(JSON.stringify({ result: null }), { status: 200 }),
    });
    assert.equal(busy, null, "이미 잡혀 있으면 기다리지 않고 비켜 줍니다");

    const broken = await acquireSyncLock({
      token: "fallback",
      fetchImpl: async () => new Response(JSON.stringify({ error: "ERR syntax error" }), { status: 400 }),
    });
    assert.ok(broken, "락 서버가 오류면 메모리 락으로라도 겹치지 않게 합니다");
    assert.equal(broken.mode, "memory");
    await releaseSyncLock(broken);
  } finally {
    if (saved.url === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = saved.url;
    if (saved.token === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = saved.token;
  }
});

test("자동 연동: 계정이 없으면 아무것도 하지 않는다", async () => {
  const outcome = await runAutoSync({ state: emptyState() });
  assert.equal(outcome.ran, false);
  assert.equal(outcome.reason, "not_configured");
});

test("자동 연동: 쿨타임 안이면 장부를 부르지 않는다", async () => {
  let called = 0;
  const state = emptyState({
    iwinv: { id: "0011", pw: "pw", savedAt: "2026-12-05T00:00:00.000Z" },
    iwinvLast: { at: "2026-12-06T03:55:00.000Z", message: "방금" },
  });
  const outcome = await runAutoSync({
    state,
    now: new Date("2026-12-06T04:00:00.000Z"),
    fetchImpl: async () => {
      called += 1;
      return new Response("{}");
    },
  });
  assert.equal(outcome.ran, false);
  assert.equal(outcome.reason, "cooldown");
  assert.equal(called, 0);
});

test("자동 연동: 장부가 잠겨 있으면 이번 요청은 건너뛴다", async () => {
  const held = await acquireSyncLock({ token: "other-request" });
  assert.ok(held);
  const outcome = await runAutoSync({
    state: emptyState({ iwinv: { id: "0011", pw: "pw", savedAt: "2026-12-05T00:00:00.000Z" } }),
    now: new Date("2026-12-06T04:00:00.000Z"),
  });
  assert.equal(outcome.ran, false);
  assert.equal(outcome.reason, "locked");
  await releaseSyncLock(held);
});

/** 저장소(임시 모드)에 상태를 미리 넣어 두고 자동 연동을 돌립니다. */
function seed(state) {
  globalThis.__hoamStateV2 = state;
  return state;
}

test("자동 연동: 신규·취소·픽업완료를 장부대로 반영하고, 매장에서 누른 픽업·알림·발송기록은 지킨다", async () => {
  const seeded = seed(
    emptyState({
      iwinv: { id: "0011", pw: "pw", savedAt: "2026-12-05T00:00:00.000Z" },
      iwinvLast: { at: "2026-12-06T03:00:00.000Z", message: "이전 동기화" },
      customers: [
        {
          id: "c1",
          phone: "010-1234-1103",
          phone4: "1103",
          consentAt: "2026-12-01T00:00:00.000Z",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          pushSubscriptions: [
            { endpoint: "https://fcm.googleapis.com/send/abc", keys: { p256dh: "k", auth: "a" }, createdAt: "2026-12-01T00:00:00.000Z" },
          ],
        },
      ],
      items: [
        { id: "i1", name: "크리스피 표고버섯트러플", price: 1990, arrivalDate: "2026-12-10", createdAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z" },
        { id: "i2", name: "오뎅모둠", price: 4500, arrivalDate: "2026-12-09", createdAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z" },
      ],
      reservations: [
        {
          id: "r1",
          itemId: "i1",
          phone4: "1103",
          qty: 2,
          status: "picked",
          externalId: "111",
          pickedUpAt: "2026-12-05T05:00:00.000Z",
          paymentStatus: "결제완료",
          createdAt: "2026-12-05T00:00:00.000Z",
          updatedAt: "2026-12-05T05:00:00.000Z",
        },
        {
          id: "r2",
          itemId: "i2",
          phone4: "1103",
          qty: 1,
          status: "confirmed",
          externalId: "222",
          memo: "매장 메모",
          createdAt: "2026-12-05T00:00:00.000Z",
          updatedAt: "2026-12-05T00:00:00.000Z",
        },
        {
          id: "r4",
          itemId: "i2",
          phone4: "4871",
          qty: 1,
          status: "confirmed",
          externalId: "444",
          createdAt: "2026-12-05T00:00:00.000Z",
          updatedAt: "2026-12-05T00:00:00.000Z",
        },
      ],
      pushLogs: [
        { id: "p1", itemId: "i1", itemName: "크리스피 표고버섯트러플", sent: 1, noSub: 0, unregistered: 0, expired: 0, failed: 0, at: "2026-12-05T05:00:00.000Z" },
      ],
    }),
  );

  const fetchImpl = fakeLedger({
    // 이미 픽업한 r1은 장부에 늦게 'reserved'로 남아 있어도 되돌리지 않아야 합니다.
    reserved: [raw({ reservation_id: 111 }), raw({ reservation_id: 700003, member_phone: "9999", product_name: "새로 들어온 과일" })],
    picked_up: [],
    cancelled: [raw({ reservation_id: 444, member_phone: "4871", product_name: "오뎅모둠", status: "cancelled" })],
    no_show: [],
  });

  const outcome = await runAutoSync({
    base: "https://ledger.example/api.php",
    fetchImpl,
    now: new Date("2026-12-06T04:00:00.000Z"),
    deadlineMs: 5000,
  });

  assert.equal(outcome.ran, true);
  assert.equal(outcome.reason, "ran");
  assert.equal(outcome.lastSyncAt, "2026-12-06T04:00:00.000Z");
  assert.match(outcome.message, /^자동 연동 — /);

  const state = globalThis.__hoamStateV2;
  const r1 = state.reservations.find((entry) => entry.id === "r1");
  assert.equal(r1.status, "picked", "이미 픽업한 줄은 장부가 예약이라고 해도 되돌리지 않습니다");
  assert.equal(r1.pickedUpAt, "2026-12-05T05:00:00.000Z", "앱에서 누른 픽업 시각이 남아 있어야 합니다");

  const r2 = state.reservations.find((entry) => entry.id === "r2");
  assert.equal(r2.memo, "매장 메모", "매장 메모는 유지");
  assert.equal(r2.status, "confirmed");

  const r4 = state.reservations.find((entry) => entry.id === "r4");
  assert.equal(r4.status, "cancelled", "장부에서 취소된 주문은 취소로 반영");

  assert.ok(
    state.reservations.some((entry) => entry.phone4 === "9999" && entry.status === "confirmed"),
    "장부의 신규 주문이 들어와야 합니다",
  );

  const customer = state.customers[0];
  assert.equal(customer.pushSubscriptions.length, 1, "알림 구독은 그대로");
  assert.equal(state.pushLogs.length, 1, "발송 기록은 그대로");

  assert.equal(state.iwinvLast.at, "2026-12-06T04:00:00.000Z");
  assert.equal(state.iwinvSync.lastAutoSyncAt, "2026-12-06T04:00:00.000Z");
  assert.equal(state.iwinvSync.lastError, undefined);

  // 방금 성공했으니 바로 다음 요청은 쿨타임에 걸립니다.
  const again = await runAutoSync({
    base: "https://ledger.example/api.php",
    fetchImpl,
    now: new Date("2026-12-06T04:05:00.000Z"),
    deadlineMs: 5000,
  });
  assert.equal(again.ran, false);
  assert.equal(again.reason, "cooldown");
});

test("자동 연동: 로그인이 틀리면 실패를 남기고 10분은 다시 시도하지 않는다", async () => {
  const state = seed(emptyState({ iwinv: { id: "0011", pw: "wrong", savedAt: "2026-12-05T00:00:00.000Z" } }));
  const fetchImpl = async () =>
    new Response(JSON.stringify({ detail: "아이디 또는 비밀번호가 올바르지 않습니다" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });

  const outcome = await runAutoSync({
    base: "https://ledger.example/api.php",
    fetchImpl,
    now: new Date("2026-12-06T04:00:00.000Z"),
  });

  assert.equal(outcome.ran, false);
  assert.equal(outcome.reason, "error");
  assert.match(outcome.error, /비밀번호/);

  const saved = globalThis.__hoamStateV2;
  assert.equal(saved.iwinvSync.lastErrorAt, "2026-12-06T04:00:00.000Z");
  assert.ok(saved.iwinvSync.lastError);

  let called = 0;
  const skipped = await runAutoSync({
    base: "https://ledger.example/api.php",
    fetchImpl: async () => {
      called += 1;
      return new Response("{}");
    },
    now: new Date("2026-12-06T04:03:00.000Z"),
  });
  assert.equal(skipped.reason, "cooldown");
  assert.equal(called, 0, "실패 뒤 10분은 장부에 로그인하지 않습니다");

  // 상태 요약에도 실패가 보입니다.
  const status = autoSyncStatus(globalThis.__hoamStateV2, new Date("2026-12-06T04:03:00.000Z"));
  assert.equal(status.enabled, true);
  assert.ok(status.lastError);
  assert.ok(status.dueInSeconds > 0);
  assert.equal(state.iwinv.id, "0011");
});
