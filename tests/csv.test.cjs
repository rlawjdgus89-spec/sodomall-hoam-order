const test = require("node:test");
const assert = require("node:assert/strict");

const { parseOrderCsv, decodeCsvBytes, splitCsvRecords, statusFromLabel, paymentFromLabel } = require("../.test-build/lib/csvImport.js");
const { normalizeArrivalDate, arrivalLabel } = require("../.test-build/lib/dates.js");

const HEADER = "ID,전화끝,닉네임,입고일,상품,수량,금액,상태,결제,메모,주문일시,픽업일시";

const SAMPLE = [
  HEADER,
  '1001,0112,꼼지,2026-12-09,"효성어묵, 대짜",2,11800,예약,미결제,,2026-12-05 10:22,',
  "1002,0112,꼼지,2026-12-09,오드퍼퓸 블랑쉬,1,0,예약,선결제,생일선물,2026-12-05 10:24,",
  "1003,4871,나동이맘,2026-12-11,진주햄,3,8970,픽업완료,결제완료,,2026-12-04 18:01,2026-12-05 13:20",
  "1004,9396,하늘,2026-12-11,진주햄,1,2990,취소,환불,품절,2026-12-04 19:00,",
  "1005,6815,별이,2026-12-15,수미감자,4,12000,노쇼,미결제,,2026-12-03 09:00,",
].join("\r\n");

test("주문목록 CSV를 그대로 읽는다", () => {
  const result = parseOrderCsv(SAMPLE, "2026-12-05");
  assert.equal(result.rows.length, 5);
  assert.equal(result.missing.length, 0);
  assert.equal(result.skipped, 0);

  const first = result.rows[0];
  assert.equal(first.externalId, "1001");
  assert.equal(first.phone4, "0112");
  assert.equal(first.nickname, "꼼지");
  assert.equal(first.product, "효성어묵, 대짜");
  assert.equal(first.arrivalDate, "2026-12-09");
  assert.equal(first.qty, 2);
  assert.equal(first.amount, 11800);
  assert.equal(first.status, "confirmed");
  assert.equal(first.prepaid, false);
  assert.equal(first.payment, "unpaid");
  assert.equal(first.orderedAt, "2026-12-05T10:22:00+09:00");

  const prepaid = result.rows[1];
  assert.equal(prepaid.prepaid, true);
  assert.equal(prepaid.payment, "paid");
  assert.equal(prepaid.amount, 0);
  assert.equal(prepaid.memo, "생일선물");

  const picked = result.rows[2];
  assert.equal(picked.status, "picked");
  assert.equal(picked.pickupAt, "2026-12-05T13:20:00+09:00");

  assert.equal(result.rows[3].status, "cancelled");
  assert.equal(result.rows[3].payment, "refunded");
  assert.equal(result.rows[4].status, "noshow");
});

test("머리글 이름이 달라도 알아본다 (전화번호뒷자리·품명·결제상태)", () => {
  const text = [
    "예약번호,전화번호뒷자리,닉네임,입고일,품명,수량,결제금액,주문상태,결제상태",
    "77,0995,정현,12/09,효성어묵,1,5900,예약,결제완료",
  ].join("\n");
  const result = parseOrderCsv(text, "2026-12-05");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].phone4, "0995");
  assert.equal(result.rows[0].arrivalDate, "2026-12-09");
  assert.equal(result.rows[0].product, "효성어묵");
  assert.equal(result.rows[0].prepaid, true);
});

test("전화끝 열이 없으면 주문목록 CSV가 아니라고 알려 준다", () => {
  const text = "공구일,품명,금액,입고일,발주,예약\n2026-12-01,수미감자,12000,2026-12-05,10,8";
  const result = parseOrderCsv(text, "2026-12-05");
  assert.equal(result.rows.length, 0);
  assert.match(result.warnings[0], /전화끝/);
});

test("입고일이 - 이거나 비어 있으면 미정으로 둔다", () => {
  const text = [HEADER, "-,0112,닉, -,상품A,1,1000,예약,미결제,0,,"].join("\n");
  const result = parseOrderCsv(text, "2026-12-05");
  assert.equal(result.rows[0].arrivalDate, "");
});

test("따옴표 안의 쉼표·줄바꿈을 칸으로 나누지 않는다", () => {
  const rows = splitCsvRecords('a,"b,c","d\ne"\r\n1,2,3');
  assert.deepEqual(rows[0], ["a", "b,c", "d\ne"]);
  assert.deepEqual(rows[1], ["1", "2", "3"]);
});

test("EUC-KR(CP949) 파일도 읽는다", () => {
  const base64 =
    "SUQswPzIrbOhLLTQs9fA0yzA1LDtwM8su/PHsCy89reuLLHdvtcsu/PFwiyw4cGmLLjeuPAswda5rsDPvcMsx8i+98DPvcMKMSwwMTEyLLLEwfYsMjAyNi0xMi0wOSzIv7y6vu65rCwyLDExODAwLL+5vuAsucyw4cGmLCwyMDI2LTEyLTA1IDEwOjIyLAo=";
  const bytes = Buffer.from(base64, "base64");
  const text = decodeCsvBytes(new Uint8Array(bytes));
  const result = parseOrderCsv(text, "2026-12-05");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].nickname, "꼼지");
  assert.equal(result.rows[0].product, "효성어묵");
});

test("UTF-8 BOM을 지운다", () => {
  const text = "\uFEFF" + [HEADER, "1,0112,꼼지,2026-12-09,효성어묵,1,5900,예약,미결제,,"].join("\n");
  const result = parseOrderCsv(text, "2026-12-05");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].externalId, "1");
});

test("같은 예약 ID가 두 번 있으면 마지막 줄로 합친다", () => {
  const text = [
    HEADER,
    "9,0112,꼼지,2026-12-09,효성어묵,1,5900,예약,미결제,,",
    "9,0112,꼼지,2026-12-09,효성어묵,2,11800,예약,미결제,,",
  ].join("\n");
  const result = parseOrderCsv(text, "2026-12-05");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].qty, 2);
  assert.ok(result.warnings.some((line) => line.includes("두 번")));
});

test("상태·결제 낱말을 앱 상태로 옮긴다", () => {
  assert.equal(statusFromLabel("예약"), "confirmed");
  assert.equal(statusFromLabel("예약대기"), "waiting");
  assert.equal(statusFromLabel("입고완료"), "ready");
  assert.equal(statusFromLabel("픽업완료"), "picked");
  assert.equal(statusFromLabel("노쇼"), "noshow");
  assert.equal(statusFromLabel("취소"), "cancelled");
  assert.deepEqual(paymentFromLabel("결제완료"), { payment: "paid", prepaid: true });
  assert.deepEqual(paymentFromLabel("미결제"), { payment: "unpaid", prepaid: false });
  assert.deepEqual(paymentFromLabel("환불"), { payment: "refunded", prepaid: false });
});

test("입고일 표기를 한 모양으로 맞춘다", () => {
  assert.equal(normalizeArrivalDate("2026-12-09", "2026-12-05"), "2026-12-09");
  assert.equal(normalizeArrivalDate("12/9", "2026-12-05"), "2026-12-09");
  assert.equal(normalizeArrivalDate("1/5", "2026-12-05"), "2027-01-05");
  assert.equal(normalizeArrivalDate("-", "2026-12-05"), "");
  assert.equal(arrivalLabel("2026-12-05"), "12/5(토)");
});
