const test = require("node:test");
const assert = require("node:assert/strict");

const {
  mapIwinvOrder,
  iwinvStatusToPickup,
  iwinvPayment,
  iwinvLogin,
  collectIwinvOrders,
  maskIwinvId,
} = require("../.test-build/lib/iwinv.js");

function row(over = {}) {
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

test("장부 상태값을 우리 상태로 옮긴다", () => {
  assert.equal(iwinvStatusToPickup("reserved"), "confirmed");
  assert.equal(iwinvStatusToPickup("pending"), "confirmed");
  assert.equal(iwinvStatusToPickup("picked_up"), "picked");
  assert.equal(iwinvStatusToPickup("no_show"), "noshow");
  assert.equal(iwinvStatusToPickup("cancelled"), "cancelled");
});

test("장부 주문 한 줄을 주문목록 CSV와 같은 모양으로 바꾼다", () => {
  const mapped = mapIwinvOrder(row());
  assert.equal(mapped.externalId, "933445");
  assert.equal(mapped.phone4, "1103");
  assert.equal(mapped.nickname, "유민 준우");
  assert.equal(mapped.product, "크리스피 표고버섯트러플");
  assert.equal(mapped.arrivalDate, "2026-12-10");
  assert.equal(mapped.qty, 2);
  assert.equal(mapped.amount, 3980);
  assert.equal(mapped.status, "confirmed");
  assert.equal(mapped.payment, "unpaid");
  assert.equal(mapped.prepaid, false);
  assert.equal(mapped.orderedAt, "2026-12-05T09:30:00+09:00");
});

test("선결제 예약은 금액 0원 + 결제완료로 (관리자 사이트 표와 같게)", () => {
  const mapped = mapIwinvOrder(row({ payment_status: "paid", total_amount: 15900 }));
  assert.equal(mapped.amount, 0);
  assert.equal(mapped.payment, "paid");
  assert.equal(mapped.prepaid, true);
});

test("당근 주문은 항상 결제완료", () => {
  const payment = iwinvPayment(row({ order_source: "daangn", payment_status: "unpaid" }));
  assert.deepEqual(payment, { payment: "paid", prepaid: true });
  assert.equal(mapIwinvOrder(row({ order_source: "daangn" })).amount, 0);
});

test("픽업완료·취소·노쇼와 픽업 시각", () => {
  const picked = mapIwinvOrder(
    row({ status: "picked_up", pickup_at: "2026-12-05T13:20:00", payment_status: "paid" }),
  );
  assert.equal(picked.status, "picked");
  assert.equal(picked.pickupAt, "2026-12-05T13:20:00+09:00");
  assert.equal(picked.amount, 3980); // 픽업완료는 금액 그대로
  assert.equal(mapIwinvOrder(row({ status: "no_show" })).status, "noshow");
  assert.equal(mapIwinvOrder(row({ status: "cancelled" })).status, "cancelled");
});

test("전화끝·상품명이 없는 줄은 가져오지 않는다", () => {
  assert.equal(mapIwinvOrder(row({ member_phone: "" })), null);
  assert.equal(mapIwinvOrder(row({ product_name: "  " })), null);
});

test("계정 이름은 가려서 보여 준다", () => {
  assert.equal(maskIwinvId("0011"), "00**");
  assert.equal(maskIwinvId("a"), "a**");
});

function response(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
}

test("장부 로그인은 아이디·비밀번호를 JSON으로 보내고 토큰을 받는다", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return response({ access_token: "tok-1", role: "seller", username: "0011", branch_name: "충주호암점" });
  };
  const session = await iwinvLogin("https://example.test/api.php", { id: "0011", pw: "secret" }, fakeFetch);
  assert.equal(session.token, "tok-1");
  assert.equal(session.branchName, "충주호암점");
  assert.match(calls[0].url, /__path=auth%2Flogin/);
  assert.deepEqual(JSON.parse(calls[0].init.body), { username: "0011", password: "secret" });
});

test("비밀번호가 틀리면 auth 오류로 알려 준다 (비밀번호는 메시지에 남기지 않는다)", async () => {
  const fakeFetch = async () => response({ detail: "로그인 실패" }, { status: 401 });
  await assert.rejects(
    () => iwinvLogin("https://example.test/api.php", { id: "0011", pw: "wrong" }, fakeFetch),
    (error) => {
      assert.equal(error.code, "auth");
      assert.doesNotMatch(error.message, /wrong/);
      return true;
    },
  );
});

test("예약은 전부, 픽업·취소·노쇼는 최근 것만 받아 온다", async () => {
  const pages = {
    reserved: [row({ reservation_id: 1 }), row({ reservation_id: 2, payment_status: "paid", total_amount: 5900 })],
    picked_up: [
      row({ reservation_id: 3, status: "picked_up", payment_status: "paid", created_at: "2026-12-04 10:00:00" }),
      row({ reservation_id: 4, status: "picked_up", payment_status: "paid", created_at: "2026-09-01 10:00:00" }),
    ],
    no_show: [row({ reservation_id: 5, status: "no_show", created_at: "2026-11-30 10:00:00" })],
    cancelled: [row({ reservation_id: 6, status: "cancelled", created_at: "2026-11-20 10:00:00" })],
  };
  const calls = [];
  const fakeFetch = async (url) => {
    const parsed = new URL(String(url));
    const path = parsed.searchParams.get("__path");
    calls.push(url);
    if (path === "auth/login") return response({ access_token: "tok", role: "seller" });
    const status = parsed.searchParams.get("status");
    const limit = Number(parsed.searchParams.get("limit"));
    const offset = Number(parsed.searchParams.get("offset"));
    const list = pages[status] ?? [];
    return response(list.slice(offset, offset + limit), { headers: { "X-Total-Count": String(list.length) } });
  };

  const result = await collectIwinvOrders({
    creds: { id: "0011", pw: "secret" },
    base: "https://example.test/api.php",
    fetchImpl: fakeFetch,
    now: new Date("2026-12-05T10:00:00+09:00"),
    closedDays: 30,
    pageSize: 20,
  });

  const ids = result.rows.map((entry) => entry.externalId).sort();
  assert.deepEqual(ids, ["1", "2", "3", "5", "6"]); // 9월에 픽업한 4번은 빠짐
  assert.equal(result.skippedOld, 1);
  assert.equal(result.mapped, 5);
  assert.equal(result.pages, 4); // 상태 4가지 × 1페이지
  assert.ok(calls.every((url) => url.startsWith("https://example.test/api.php")));
});

test("같은 예약이 두 번 와도 한 번만 남긴다", async () => {
  const fakeFetch = async (url) => {
    const parsed = new URL(String(url));
    if (parsed.searchParams.get("__path") === "auth/login") return response({ access_token: "tok", role: "seller" });
    const status = parsed.searchParams.get("status");
    if (status === "reserved") {
      const offset = Number(parsed.searchParams.get("offset"));
      return response(offset === 0 ? [row({ reservation_id: 7 })] : [row({ reservation_id: 7 })], {
        headers: { "X-Total-Count": "2" },
      });
    }
    return response([], { headers: { "X-Total-Count": "0" } });
  };

  const result = await collectIwinvOrders({
    creds: { id: "0011", pw: "secret" },
    base: "https://example.test/api.php",
    fetchImpl: fakeFetch,
    now: new Date("2026-12-05T10:00:00+09:00"),
    pageSize: 20,
  });
  assert.equal(result.rows.length, 1);
  assert.equal(result.duplicateRows, 1);
});
