import type { PickupStatus } from "./types";

/**
 * 카톡 주문표 붙여넣기 해석기
 *
 * 아래 세 가지 모양을 모두 받습니다.
 *
 * 1) 사부작이 정리해 준 카드 모양 (가장 많이 씀)
 *    - **효성어묵 (12/9) · 확정 (66개)** 0112(10) · 4871(5) · 9396(2)
 *    - **효성어묵 (12/9) · 대기 (23개)** 6815(2) · 4841(6)
 *    - **오드퍼퓸 블랑쉬 (3개 완판)** 0897(1) · 8917(1)
 *
 * 2) 한 줄에 품목 하나 (간단 입력)
 *    효성어묵 | 5900 | 12/9 | 0112(10), 4871(5)
 *    효성어묵 (12/9) 0112(10) · 4871(5)
 *    효성어묵: 0112 10개, 4871 5개
 *
 * 3) JSON
 *    {"items":[{"name":"효성어묵","price":5900,"arrivalDate":"12/9",
 *               "orders":[{"phone4":"0112","qty":10,"status":"confirmed"}]}]}
 */

export interface ParsedLine {
  phone4: string;
  qty: number;
  status: Extract<PickupStatus, "waiting" | "confirmed">;
}

export interface ParsedItem {
  name: string;
  price: number;
  arrivalDate: string;
  lines: ParsedLine[];
}

export interface ParseResult {
  items: ParsedItem[];
  /** 해석하지 못해 건너뛴 줄 */
  warnings: string[];
  totalLines: number;
  totalQty: number;
}

const IGNORE_NAMES = new Set([
  "품목",
  "상품",
  "품목명",
  "상품명",
  "수량",
  "합계",
  "총계",
  "날짜",
  "번호",
  "뒷번호",
  "뒷자리",
  "연락처",
  "입고일",
  "비고",
  "주문",
  "품목 입고일",
]);

const STATUS_WORDS = /확정|대기|완판|마감|입고|픽업|예약|단품|추가|취소|합계|총/g;
/** 뒷번호처럼 보이는 토큰 (4자리 + 수량 표시) */
const PHONE_TOKEN = /\d{4}\s*(?:[([]\s*\d+\s*[)\]]|[:：]\s*\d+|\s*\d+\s*개)/;

function cleanName(text: string): string {
  return text
    .replace(/\*\*/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[·•|,/\\–—:]+/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\d{1,2}\s*\/\s*\d{1,2}/g, " ")
    .replace(/\d[\d,]*\s*원/g, " ")
    .replace(/\d+\s*(개|곽|봉|팩|박스|세트)/g, " ")
    .replace(STATUS_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function statusFromText(text: string): ParsedLine["status"] {
  if (/대기/.test(text)) return "waiting";
  if (/확정|완판|마감|입고|픽업/.test(text)) return "confirmed";
  return "waiting";
}

function arrivalFromText(text: string): string {
  const m =
    text.match(/\((\d{1,2})\s*\/\s*(\d{1,2})\)/) ??
    text.match(/(?:입고|도착)\s*:?\s*(\d{1,2})\s*\/\s*(\d{1,2})/) ??
    text.match(/(?:^|[^\d])(\d{1,2})\s*\/\s*(\d{1,2})(?!\d)/);
  if (!m) return "";
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (!(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) return "";
  return `${month}/${day}`;
}

function priceFromText(text: string): number {
  const m = text.match(/(\d[\d,]*)\s*원/);
  if (!m) return 0;
  const value = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/** "0112(10) · 4871(5) · 9396" → [{0112,10},{4871,5},{9396,1}] */
function extractLines(text: string): ParsedLine[] {
  const lines: ParsedLine[] = [];
  const re = /(^|[^\d])(\d{4})(?!\d)\s*(?:[([]\s*(\d+)\s*[)\]]|[:：]\s*(\d+)|(\d+)\s*개)?(?!\s*원)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const phone4 = match[2];
    const qty = Number(match[3] ?? match[4] ?? match[5] ?? 1);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 9999) continue;
    lines.push({ phone4, qty, status: "waiting" });
  }
  return lines;
}

interface DraftItem {
  name: string;
  price: number;
  arrivalDate: string;
  lines: ParsedLine[];
}

function addItem(target: DraftItem[], draft: DraftItem, warnings?: string[]): void {
  const name = draft.name.trim();
  if (!name || IGNORE_NAMES.has(name)) return;
  // 같은 품목이 여러 줄(확정/대기 등)로 나뉘면 하나로 합칩니다.
  const found = findSameItem(target, name);
  if (!found) {
    target.push({ ...draft, name });
    return;
  }
  // '오드퍼퓸 블랑쉬' / '오 드 퍼퓸 블랑쉬', '표고버섯 스낵' / '크리스피 표고버섯 스낵'처럼
  // 표와 댓글이 조금 다르게 적혀 있으면 더 자세한 이름으로 합칩니다.
  if (normalizedName(name).length > normalizedName(found.name).length) {
    warnings?.push(`이름이 비슷해 하나로 합쳤어요: ${found.name} → ${name}`);
    found.name = name;
  } else if (normalizedName(name) !== normalizedName(found.name)) {
    warnings?.push(`이름이 비슷해 하나로 합쳤어요: ${name} → ${found.name}`);
  }
  if (!found.arrivalDate && draft.arrivalDate) found.arrivalDate = draft.arrivalDate;
  if (!found.price && draft.price) found.price = draft.price;
  for (const line of draft.lines) {
    const same = found.lines.find((l) => l.phone4 === line.phone4 && l.status === line.status);
    if (same) same.qty += line.qty;
    else found.lines.push({ ...line });
  }
}

function normalizedName(name: string): string {
  return name.replace(/\s+/g, "").toLowerCase();
}

/** 띄어쓰기만 다른 이름, 단어가 겹쳐 한쪽이 다른 쪽을 품는 이름은 같은 품목으로 봅니다. */
function findSameItem(target: DraftItem[], name: string): DraftItem | undefined {
  const key = normalizedName(name);
  const exact = target.find((item) => normalizedName(item.name) === key);
  if (exact) return exact;
  if (key.length < 3) return undefined;

  const tokens = (value: string) =>
    value
      .split(/\s+/)
      .map((token) => token.toLowerCase())
      .filter(Boolean);

  return target.find((item) => {
    const other = normalizedName(item.name);
    if (other.length < 3) return false;
    if (other.includes(key) || key.includes(other)) return Math.abs(other.length - key.length) <= 12;

    const mine = tokens(item.name);
    const theirs = tokens(name);
    if (!mine.length || !theirs.length) return false;
    const subset =
      mine.every((token) => theirs.includes(token)) || theirs.every((token) => mine.includes(token));
    return subset && Math.abs(other.length - key.length) <= 12;
  });
}

function prettyArrivalDate(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${Number(iso[2])}/${Number(iso[3])}`;
  const slash = raw.match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/);
  if (slash) return `${Number(slash[1])}/${Number(slash[2])}`;
  return raw.slice(0, 12);
}

function parseJson(text: string): DraftItem[] | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }

  const rows: unknown[] = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { items?: unknown[] }).items)
      ? (data as { items: unknown[] }).items
      : [];

  const out: DraftItem[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, unknown>;
    const name = String(value.name ?? value.item ?? value.product ?? "").trim();
    if (!name) continue;
    const price = Number(value.price ?? 0) || 0;
    const arrivalDate = prettyArrivalDate(String(value.arrivalDate ?? value.arrival ?? value.date ?? ""));
    const rawLines = Array.isArray(value.orders)
      ? value.orders
      : Array.isArray(value.lines)
        ? value.lines
        : [value];
    const lines: ParsedLine[] = [];
    for (const entry of rawLines) {
      if (!entry || typeof entry !== "object") continue;
      const line = entry as Record<string, unknown>;
      const phone4 = String(line.phone4 ?? line.phone ?? line.back4 ?? "")
        .replace(/\D/g, "")
        .slice(-4);
      if (phone4.length !== 4) continue;
      const qty = Math.floor(Number(line.qty ?? line.quantity ?? 1));
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const status = line.status === "confirmed" || line.status === "확정" ? "confirmed" : "waiting";
      lines.push({ phone4, qty, status });
    }
    out.push({ name, price, arrivalDate, lines });
  }
  return out.length ? out : null;
}

function parsePipeLine(line: string): DraftItem | null {
  const parts = line.split("|").map((part) => part.trim());
  while (parts.length && parts[0] === "") parts.shift();
  while (parts.length && parts[parts.length - 1] === "") parts.pop();
  if (parts.length < 2) return null;

  const head = parts[0];
  const name = cleanName(head);
  if (!name) return null;

  let arrivalDate = arrivalFromText(head);
  let price = priceFromText(head);
  const lines: ParsedLine[] = [];
  const status = statusFromText(head);

  for (const part of parts.slice(1)) {
    if (!part) continue;
    if (/^\d{1,2}\s*\/\s*\d{1,2}$/.test(part)) {
      arrivalDate = prettyArrivalDate(part);
      continue;
    }
    if (/^[\d,]+\s*원?$/.test(part)) {
      if (!price) price = Number(part.replace(/[^\d]/g, ""));
      continue;
    }
    const found = extractLines(part);
    if (found.length) {
      const lineStatus = /대기/.test(part) ? "waiting" : /확정|완판|마감/.test(part) ? "confirmed" : status;
      for (const entry of found) lines.push({ ...entry, status: lineStatus });
    } else if (!arrivalDate) {
      arrivalDate = arrivalFromText(part);
    }
  }

  return { name, price, arrivalDate, lines };
}

export function parseOrdersText(input: string): ParseResult {
  const text = String(input ?? "").replace(/\r\n?/g, "\n").trim();
  const warnings: string[] = [];
  if (!text) return { items: [], warnings: ["붙여넣은 내용이 비어 있어요."], totalLines: 0, totalQty: 0 };

  if (text.startsWith("{") || text.startsWith("[")) {
    const jsonItems = parseJson(text);
    if (!jsonItems) {
      return { items: [], warnings: ["JSON을 읽지 못했어요. 형식을 확인해 주세요."], totalLines: 0, totalQty: 0 };
    }
    const merged: DraftItem[] = [];
    for (const item of jsonItems) addItem(merged, item, warnings);
    return finalize(merged, warnings);
  }

  const merged: DraftItem[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^[|:\-\s]+$/.test(line)) continue; // 표 구분선
    if (/^\|?\s*:?-{2,}/.test(line)) continue;
    if (/^#{1,6}\s/.test(line)) continue; // 제목 줄

    const boldMatches = [...line.matchAll(/\*\*(.+?)\*\*/g)];
    if (boldMatches.length) {
      // 굵은 제목마다 그 뒤에 붙은 뒷번호 묶음을 담당합니다.
      for (let i = 0; i < boldMatches.length; i += 1) {
        const header = boldMatches[i][1];
        const start = (boldMatches[i].index ?? 0) + boldMatches[i][0].length;
        const end = i + 1 < boldMatches.length ? (boldMatches[i + 1].index ?? line.length) : line.length;
        const segment = line.slice(start, end);
        const name = cleanName(header);
        if (!name) continue;
        const found = extractLines(segment);
        const status = statusFromText(header);
        merged.push({
          name,
          price: priceFromText(header),
          arrivalDate: arrivalFromText(header),
          lines: found.map((entry) => ({ ...entry, status })),
        });
        if (!found.length && PHONE_TOKEN.test(segment)) {
          warnings.push(`뒷번호를 읽지 못했어요: ${line.slice(0, 40)}`);
        }
      }
      continue;
    }

    if (line.includes("|")) {
      const item = parsePipeLine(line);
      if (item) {
        merged.push(item);
        continue;
      }
    }

    const found = extractLines(line);
    if (found.length) {
      // 뒷번호 앞부분을 품목 이름으로 씁니다.
      const firstIndex = line.search(/\d{4}\s*(?:[([]\s*\d+\s*[)\]]|[:：]|\s*\d+\s*개)/);
      const header = firstIndex > 0 ? line.slice(0, firstIndex) : line;
      const name = cleanName(header);
      if (!name) {
        warnings.push(`품목 이름을 찾지 못했어요: ${line.slice(0, 40)}`);
        continue;
      }
      const status = statusFromText(header);
      merged.push({
        name,
        price: priceFromText(header),
        arrivalDate: arrivalFromText(header),
        lines: found.map((entry) => ({ ...entry, status })),
      });
      continue;
    }

    if (PHONE_TOKEN.test(line)) warnings.push(`해석하지 못했어요: ${line.slice(0, 40)}`);
  }

  return finalize(merged, warnings);
}

function finalize(merged: DraftItem[], warnings: string[]): ParseResult {
  const items: DraftItem[] = [];
  for (const item of merged) addItem(items, item, warnings);
  const totalLines = items.reduce((sum, item) => sum + item.lines.length, 0);
  const totalQty = items.reduce(
    (sum, item) => sum + item.lines.reduce((lineSum, line) => lineSum + line.qty, 0),
    0,
  );
  return { items, warnings, totalLines, totalQty };
}

/** 미리보기용 요약 문구 */
export function describeParse(result: ParseResult): string {
  if (!result.items.length) return "읽은 품목이 없어요.";
  return `품목 ${result.items.length}개 · 예약 ${result.totalLines}건 · 모두 ${result.totalQty}개`;
}
