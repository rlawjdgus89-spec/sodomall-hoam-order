/**
 * 날짜 표기 도우미 — 모두 한국 시간(Asia/Seoul) 기준으로 다룹니다.
 *
 * 입고일은 화면·저장소 모두 `YYYY-MM-DD` 한 가지 모양으로 맞춥니다.
 * (예약 CSV의 `2026-12-09`, 카톡 주문표의 `12/9`, `-`(미정)을 모두 받습니다.)
 */

const KST_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];

/** 오늘 날짜(한국) `YYYY-MM-DD` */
export function todayISO(now: Date = new Date()): string {
  const kst = new Date(now.getTime() + KST_MS);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** `YYYY-MM-DD` → 그날 0시(한국)의 UTC 밀리초 */
function isoDayMs(iso: string): number {
  return Date.parse(`${iso}T00:00:00+09:00`);
}

function buildISO(year: number, month: number, day: number): string {
  if (!(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) return "";
  const stamp = Date.parse(
    `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T00:00:00+09:00`,
  );
  if (Number.isNaN(stamp)) return "";
  return new Date(stamp + KST_MS).toISOString().slice(0, 10);
}

/**
 * 입고일 표기를 `YYYY-MM-DD`로 맞춥니다.
 * - `2026-12-09`, `2026.12.9`, `2026/12/9` → 그대로 정리
 * - `12/9`, `12.9`, `12-9` → 오늘과 가장 가까운 해로 (12월에 본 `1/5`는 다음 해)
 * - `-`, `미정`, 빈 값 → `""`
 */
export function normalizeArrivalDate(raw: string | null | undefined, today: string = todayISO()): string {
  const text = String(raw ?? "").trim();
  if (!text || text === "-" || /미정|없음|TBD/i.test(text)) return "";

  const full = text.match(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (full) return buildISO(Number(full[1]), Number(full[2]), Number(full[3]));

  const short = text.match(/(?:^|[^\d])(\d{1,2})\s*[./\-월]\s*(\d{1,2})(?!\d)/);
  if (!short) return "";
  const month = Number(short[1]);
  const day = Number(short[2]);

  const base = today.slice(0, 4);
  const thisYear = Number(base);
  if (!Number.isFinite(thisYear)) return "";
  const todayMs = isoDayMs(today);
  let best = "";
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
    const candidate = buildISO(year, month, day);
    if (!candidate) continue;
    const diff = Math.abs(isoDayMs(candidate) - todayMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

/** 화면용 짧은 입고일 — `12/4(금)` *//**
 * 카드 머리글 — `12월 4일 금요일` (사장님 관리자 사이트와 같은 모양)
 * 입고일이 비어 있으면 `입고일 미정`
 */
export function dateHeadLabel(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "입고일 미정";
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!iso) return raw;
  const stamp = Date.parse(`${raw}T00:00:00+09:00`);
  if (Number.isNaN(stamp)) return `${Number(iso[2])}월 ${Number(iso[3])}일`;
  const weekday = WEEKDAY[new Date(stamp + KST_MS).getUTCDay()];
  return `${Number(iso[2])}월 ${Number(iso[3])}일 ${weekday}요일`;
}

/** 화면용 짧은 입고일 — `12/4(금)` */
export function arrivalLabel(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!iso) return raw;
  const stamp = Date.parse(`${raw}T00:00:00+09:00`);
  if (Number.isNaN(stamp)) return `${Number(iso[2])}/${Number(iso[3])}`;
  const weekday = WEEKDAY[new Date(stamp + KST_MS).getUTCDay()];
  return `${Number(iso[2])}/${Number(iso[3])}(${weekday})`;
}

/** `12/4` 처럼 요일 없이 짧게 */
export function shortArrival(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!iso) return raw;
  return `${Number(iso[2])}/${Number(iso[3])}`;
}

/** 입고일 정렬용 — 미정은 맨 뒤로 */
export function arrivalSortKey(value: string): string {
  const raw = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "9999-12-31";
}

/**
 * 화면 정렬용 — **최신 입고일이 먼저**(내림차순), 입고일이 없는 건 맨 뒤.
 *
 * 소도몰 장부를 불러오면 5월~9월에 예약만 하고 픽업하지 않은 옛 주문까지 들어와서,
 * 예전에는 그 옛날 주문이 맨 위에 먼저 보였습니다. 이제는 12/14, 12/11, 12/10 … 처럼
 * 최근 것부터 보이게 합니다.
 */
export function compareArrivalDesc(a: string, b: string): number {
  const hasA = /^\d{4}-\d{2}-\d{2}$/.test(String(a ?? "").trim());
  const hasB = /^\d{4}-\d{2}-\d{2}$/.test(String(b ?? "").trim());
  if (!hasA && !hasB) return 0;
  if (!hasA) return 1;
  if (!hasB) return -1;
  return String(b).localeCompare(String(a));
}

/** 오래된 주문으로 접어 두는 기준 일수 (이보다 지난 입고일은 기본으로 숨김) */
export const STALE_DAYS = 90;

/** 입고일이 오늘보다 `days`일 넘게 지난 날인지 — 오래된 장부 주문을 접어 둘 때 씁니다. */
export function isStaleArrival(
  value: string,
  today: string = todayISO(),
  days: number = STALE_DAYS,
): boolean {
  const raw = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const stamp = isoDayMs(raw);
  const base = isoDayMs(today);
  if (Number.isNaN(stamp) || Number.isNaN(base)) return false;
  return base - stamp > days * DAY_MS;
}

/** 입고일이 오늘보다 뒤인지 (알림 문구·색 구분에 사용) */
export function isFutureArrival(value: string, today: string = todayISO()): boolean {
  const raw = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && raw > today;
}

/** CSV의 `2026-12-05 10:22` 같은 시각을 ISO(+09:00)로 */
export function normalizeDateTime(raw: string | null | undefined): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  const full = text.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (full) {
    const [, y, mo, d, hh, mm, ss] = full;
    const hour = hh ? String(Number(hh)).padStart(2, "0") : "00";
    const minute = mm ? String(Number(mm)).padStart(2, "0") : "00";
    const second = ss ? String(Number(ss)).padStart(2, "0") : "00";
    const iso = `${y}-${String(Number(mo)).padStart(2, "0")}-${String(Number(d)).padStart(2, "0")}T${hour}:${minute}:${second}+09:00`;
    return Number.isNaN(Date.parse(iso)) ? "" : iso;
  }
  const stamp = Date.parse(text);
  return Number.isNaN(stamp) ? "" : new Date(stamp).toISOString();
}
