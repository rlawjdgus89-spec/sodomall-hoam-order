import type { PickupStatus } from "./types";
import { normalizeArrivalDate, normalizeDateTime } from "./dates";

/**
 * 소도몰 지점 관리자(sodomall1.iwinv.net/seller) **주문목록 CSV** 해석기.
 *
 * 관리자 화면의 [CSV 다운로드]가 내려주는 파일 모양 그대로 읽습니다.
 *
 *   ID,전화끝,닉네임,입고일,상품,수량,금액,상태,결제,메모,주문일시,픽업일시
 *   12345,0112,꼼지,2026-12-09,효성어묵,2,11800,예약,미결제,,2026-12-05 10:22,
 *
 * - 머리글 이름이 조금 달라도(전화번호뒷자리·품명·제품명·결제상태 등) 알아서 맞춥니다.
 * - 파일 인코딩은 UTF-8(BOM 포함)과 EUC-KR/CP949 둘 다 지원합니다.
 * - 같은 예약 ID(또는 같은 상품·뒷번호·닉네임·주문일시)는 한 건으로 봅니다.
 */

export type CsvPayment = "paid" | "unpaid" | "refunded" | "";

export interface CsvOrderRow {
  /** 관리자 사이트의 예약 ID — 다시 올려도 중복되지 않게 하는 열쇠 */
  externalId: string;
  phone4: string;
  nickname: string;
  product: string;
  /** `YYYY-MM-DD`, 미정이면 "" */
  arrivalDate: string;
  qty: number;
  /** 금액(원). 비어 있으면 null */
  amount: number | null;
  status: PickupStatus;
  statusText: string;
  prepaid: boolean;
  payment: CsvPayment;
  memo: string;
  /** ISO(+09:00) 또는 "" */
  orderedAt: string;
  pickupAt: string;
}

export interface CsvParseResult {
  rows: CsvOrderRow[];
  warnings: string[];
  /** 파일에서 읽은 데이터 줄 수 */
  totalRows: number;
  /** 빠뜨린 줄 수 (전화끝·상품 없음 등) */
  skipped: number;
  /** 알아본 머리글 (예: 전화끝 → 전화끝) */
  headers: string[];
  /** 꼭 있어야 하는데 없는 머리글 */
  missing: string[];
}

type FieldKey =
  | "externalId"
  | "phone4"
  | "nickname"
  | "product"
  | "arrivalDate"
  | "qty"
  | "amount"
  | "status"
  | "payment"
  | "prepaid"
  | "memo"
  | "orderedAt"
  | "pickupAt";

/** 머리글 이름 → 우리 칸. 띄어쓰기·대소문자는 무시하고 비교합니다. */
const HEADER_ALIASES: Record<string, FieldKey> = {
  id: "externalId",
  예약id: "externalId",
  예약번호: "externalId",
  주문id: "externalId",
  주문번호: "externalId",
  reservationid: "externalId",
  reservation_id: "externalId",
  orderid: "externalId",

  전화끝: "phone4",
  전화끝자리: "phone4",
  전화번호끝: "phone4",
  전화번호뒷자리: "phone4",
  전화뒷자리: "phone4",
  뒷번호: "phone4",
  뒷자리: "phone4",
  핸드폰끝: "phone4",
  휴대폰끝: "phone4",
  member_phone: "phone4",
  phone: "phone4",
  phone4: "phone4",

  닉네임: "nickname",
  이름: "nickname",
  주문자: "nickname",
  주문자명: "nickname",
  member_nickname: "nickname",
  nickname: "nickname",

  입고일: "arrivalDate",
  입고일자: "arrivalDate",
  입고예정일: "arrivalDate",
  매장입고일: "arrivalDate",
  stock_in_date: "arrivalDate",
  arrivaldate: "arrivalDate",

  상품: "product",
  상품명: "product",
  품명: "product",
  제품명: "product",
  product: "product",
  product_name: "product",
  productname: "product",

  수량: "qty",
  개수: "qty",
  quantity: "qty",
  qty: "qty",

  금액: "amount",
  결제금액: "amount",
  합계: "amount",
  총액: "amount",
  amount: "amount",
  total_amount: "amount",

  상태: "status",
  주문상태: "status",
  진행상태: "status",
  status: "status",

  결제: "payment",
  결제상태: "payment",
  결제여부: "payment",
  payment: "payment",
  payment_status: "payment",

  선결제여부: "prepaid",
  선결제: "prepaid",
  prepaid: "prepaid",

  메모: "memo",
  비고: "memo",
  note: "memo",
  memo: "memo",

  주문일시: "orderedAt",
  주문일: "orderedAt",
  주문시간: "orderedAt",
  주문날짜: "orderedAt",
  created_at: "orderedAt",
  created: "orderedAt",
  message_sent_at: "orderedAt",

  픽업일시: "pickupAt",
  픽업일: "pickupAt",
  픽업시간: "pickupAt",
  pickup_at: "pickupAt",
};

const REQUIRED: FieldKey[] = ["phone4", "product"];

function compactHeader(value: string): string {
  return String(value ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\s+/g, "")
    .replace(/[()]/g, "")
    .toLowerCase();
}

function resolveHeader(raw: string): FieldKey | null {
  const key = compactHeader(raw);
  if (!key) return null;
  if (HEADER_ALIASES[key]) return HEADER_ALIASES[key];
  return null;
}

/** 줄바꿈·따옴표가 들어간 칸까지 제대로 나눕니다. */
export function splitCsvRecords(text: string): string[][] {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((value) => value.trim() !== "")) rows.push(row);
  return rows;
}

/** 파일 바이트를 글자로 — UTF-8이 깨지면 EUC-KR(CP949)로 다시 읽습니다. */
export function decodeCsvBytes(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!bytes.length) return "";
  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return utf8.replace(/^\uFEFF/, "");
  } catch {
    try {
      return new TextDecoder("euc-kr").decode(bytes).replace(/^\uFEFF/, "");
    } catch {
      return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
    }
  }
}

function parseAmount(value: string): number | null {
  const text = String(value ?? "").trim();
  if (!text || text === "-") return null;
  const digits = text.replace(/[^\d-]/g, "");
  if (!digits || digits === "-") return null;
  const amount = Number(digits);
  return Number.isFinite(amount) ? amount : null;
}

function parseQty(value: string): number {
  const text = String(value ?? "").replace(/[^\d]/g, "");
  if (!text) return 1;
  const qty = Number(text);
  return Number.isFinite(qty) && qty > 0 && qty <= 9999 ? qty : 1;
}

export function statusFromLabel(raw: string): PickupStatus {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return "confirmed";
  if (/취소|환불|cancel/.test(text)) return "cancelled";
  if (/노쇼|미수령|no.?show/.test(text)) return "noshow";
  if (/픽업\s*완료|수령\s*완료|picked|picked_up/.test(text)) return "picked";
  if (/입고\s*완료|입고|ready/.test(text)) return "ready";
  if (/대기|waiting|pending/.test(text)) return "waiting";
  return "confirmed";
}

export function paymentFromLabel(raw: string): { payment: CsvPayment; prepaid: boolean } {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return { payment: "", prepaid: false };
  if (/환불|refund/.test(text)) return { payment: "refunded", prepaid: false };
  if (/미결제|현장\s*결제|unpaid|^n$|^x$|^아니/.test(text)) return { payment: "unpaid", prepaid: false };
  if (/선결제|결제\s*완료|결제완료|결제|paid|done|complete|^y$|^o$|^예$/.test(text)) {
    return { payment: "paid", prepaid: true };
  }
  return { payment: "", prepaid: false };
}

export function parseOrderCsv(input: string, today?: string): CsvParseResult {
  const text = String(input ?? "").replace(/^\uFEFF/, "").trim();
  const warnings: string[] = [];
  const empty: CsvParseResult = {
    rows: [],
    warnings,
    totalRows: 0,
    skipped: 0,
    headers: [],
    missing: [],
  };
  if (!text) {
    warnings.push("CSV 내용이 비어 있어요.");
    return empty;
  }

  const records = splitCsvRecords(text);
  if (!records.length) {
    warnings.push("CSV 내용이 비어 있어요.");
    return empty;
  }

  const headerRow = records[0];
  const mapping = headerRow.map((header) => resolveHeader(header));
  const recognized = headerRow.filter((header, index) => mapping[index]);
  const missing = REQUIRED.filter((key) => !mapping.includes(key)).map((key) =>
    key === "phone4" ? "전화끝" : "상품",
  );

  if (missing.length) {
    warnings.push(
      `주문목록 CSV가 아닌 것 같아요 — [${missing.join(", ")}] 열을 찾지 못했어요. 관리자 화면의 [CSV 다운로드] 파일을 올려 주세요.`,
    );
    return { ...empty, totalRows: records.length - 1, headers: recognized };
  }

  const seen = new Map<string, CsvOrderRow>();
  let skipped = 0;

  for (let r = 1; r < records.length; r += 1) {
    const cells = records[r];
    const pick = (key: FieldKey): string => {
      const index = mapping.indexOf(key);
      return index >= 0 ? String(cells[index] ?? "").trim() : "";
    };

    const phoneDigits = pick("phone4").replace(/\D/g, "");
    const phone4 = phoneDigits.slice(-4);
    const product = pick("product").replace(/\s+/g, " ").trim().slice(0, 80);
    if (phone4.length !== 4 || !product) {
      skipped += 1;
      if (warnings.length < 8) {
        const why = phone4.length !== 4 ? "전화끝 4자리" : "상품명";
        warnings.push(`행 ${r + 1}: ${why}이 없어 건너뛰었어요.`);
      }
      continue;
    }

    const statusText = pick("status");
    const paymentText = pick("payment") || pick("prepaid");
    const { payment, prepaid } = paymentFromLabel(paymentText);
    const prepaidFlag = pick("prepaid");

    const row: CsvOrderRow = {
      externalId: pick("externalId").slice(0, 60),
      phone4,
      nickname: pick("nickname").replace(/\s+/g, " ").trim().slice(0, 30),
      product,
      arrivalDate: normalizeArrivalDate(pick("arrivalDate"), today),
      qty: parseQty(pick("qty")),
      amount: parseAmount(pick("amount")),
      status: statusFromLabel(statusText),
      statusText: statusText || "",
      prepaid: prepaid || /선결제|^y$|^o$|^예$/i.test(prepaidFlag),
      payment,
      memo: pick("memo").slice(0, 200),
      orderedAt: normalizeDateTime(pick("orderedAt")),
      pickupAt: normalizeDateTime(pick("pickupAt")),
    };

    const dedupeKey = row.externalId
      ? `id:${row.externalId}`
      : `${row.phone4}|${row.product}|${row.nickname}|${row.arrivalDate}|${row.orderedAt}`;
    if (seen.has(dedupeKey)) {
      warnings.push(`같은 주문이 두 번 있어 마지막 줄로 합쳤어요: ${row.product} / ${row.phone4}`);
    }
    seen.set(dedupeKey, row);
  }

  const rows = [...seen.values()];

  return {
    rows,
    warnings,
    totalRows: records.length - 1,
    skipped,
    headers: recognized,
    missing: [],
  };
}

function pickArrivalMissing(_row: CsvOrderRow): boolean {
  return false;
}

/** 미리보기 요약 */
export function describeCsvParse(result: CsvParseResult): string {
  if (!result.rows.length) return "읽은 주문이 없어요.";
  const people = new Set(result.rows.map((row) => row.phone4)).size;
  const items = new Set(result.rows.map((row) => `${row.product}|${row.arrivalDate}`)).size;
  const cancelled = result.rows.filter((row) => row.status === "cancelled").length;
  return `주문 ${result.rows.length}건 · 손님 ${people}명 · 품목 ${items}개${cancelled ? ` · 취소 ${cancelled}건` : ""}`;
}
