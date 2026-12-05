import type { CsvOrderRow, CsvPayment } from "./csvImport";
import { normalizeArrivalDate, normalizeDateTime } from "./dates";
import type { PickupStatus } from "./types";

/**
 * 소도몰 지점 관리자(`sodomall1.iwinv.net/seller`) **장부 직접 불러오기**.
 *
 * 관리자 사이트는 화면과 데이터를 같은 서버(`/api.php?__path=...`)에서 주고받습니다.
 *   로그인  POST api.php?__path=auth/login   {username, password}  → access_token
 *   주문    GET  api.php?__path=orders&limit=&offset=&status=      → JSON 배열
 *
 * 그래서 [CSV 다운로드 → 업로드] 대신, 서버에서 아이디·비밀번호로 로그인해
 * 주문을 바로 받아 올 수 있습니다. 이 파일은 그 통신과, 받은 줄을 우리
 * 주문목록 CSV와 **똑같은 모양**(`CsvOrderRow`)으로 바꾸는 계산만 담습니다.
 *
 * - 비밀번호는 코드·로그·화면 어디에도 남기지 않습니다. (환경변수 또는 서버 저장소)
 * - 사이트가 CSV로 내려주는 값과 같은 기준으로 맞춥니다.
 *   예) 선결제(결제완료) 예약은 금액 0원 + 선결제 표시, 당근 주문은 결제완료.
 */

export const IWINV_DEFAULT_BASE = "https://sodomall1.iwinv.net/api.php";

/** 실제 주소 — 테스트·점검 때는 IWINV_API_BASE로 바꿀 수 있습니다. */
export function iwinvBase(): string {
  // 폰(브라우저)에서도 이 파일을 함께 쓰므로 process가 없는 곳에서도 터지지 않게 합니다.
  const fromEnv =
    typeof process !== "undefined" ? String(process.env?.IWINV_API_BASE ?? "").trim() : "";
  return fromEnv || IWINV_DEFAULT_BASE;
}

/** 사이트 `orders` 목록이 돌려주는 줄 (필요한 칸만 적었습니다) */
export interface IwinvOrderRow {
  reservation_id?: number | string | null;
  member_phone?: string | null;
  member_nickname?: string | null;
  product_name?: string | null;
  stock_in_date?: string | null;
  quantity?: number | string | null;
  total_amount?: number | string | null;
  status?: string | null;
  payment_status?: string | null;
  note?: string | null;
  created_at?: string | null;
  message_sent_at?: string | null;
  source_send_time?: string | null;
  pickup_at?: string | null;
  order_source?: string | null;
}

export interface IwinvCredentials {
  id: string;
  pw: string;
}

export class IwinvError extends Error {
  code: "auth" | "network" | "http" | "role";
  status?: number;

  constructor(code: IwinvError["code"], message: string, status?: number) {
    super(message);
    this.name = "IwinvError";
    this.code = code;
    this.status = status;
  }
}

/** `sodomall1.iwinv.net` 관리자 화면의 상태값 → 우리 상태 */
export function iwinvStatusToPickup(status: unknown): PickupStatus {
  const value = String(status ?? "").trim().toLowerCase();
  if (value === "picked_up" || value === "pickedup" || value === "picked") return "picked";
  if (value === "no_show" || value === "noshow") return "noshow";
  if (value === "cancelled" || value === "canceled") return "cancelled";
  return "confirmed";
}

/** 당근 예약 주문 — 사이트에서 항상 결제완료로 봅니다. */
export function isDaangnOrder(source: unknown): boolean {
  const value = String(source ?? "").trim().toLowerCase();
  return value === "daangn" || value === "daangn_onsite";
}

/** 사이트의 `orderPaymentDisplayLabel`과 같은 기준 */
export function iwinvPayment(row: IwinvOrderRow): { payment: CsvPayment; prepaid: boolean } {
  if (isDaangnOrder(row.order_source)) return { payment: "paid", prepaid: true };
  const payment = String(row.payment_status ?? "").trim().toLowerCase();
  const status = String(row.status ?? "").trim().toLowerCase();
  if (status === "picked_up" || payment === "paid" || payment === "done" || payment === "complete") {
    return { payment: "paid", prepaid: true };
  }
  if (payment === "refunded") return { payment: "refunded", prepaid: false };
  return { payment: "unpaid", prepaid: false };
}

/** 사이트 표·CSV와 같은 '주문일시' — 카톡 공지 시각이 있으면 그것을 씁니다. */
function orderedAtOf(row: IwinvOrderRow): string {
  const raw = row.message_sent_at || row.source_send_time || row.created_at || "";
  return normalizeDateTime(raw);
}

/** 사이트 표의 금액 칸 — 선결제 예약은 0원으로 보여 줍니다. */
function amountOf(row: IwinvOrderRow, payment: CsvPayment): number | null {
  const total = Number(String(row.total_amount ?? "").replace(/[^\d-]/g, ""));
  const amount = Number.isFinite(total) ? Math.max(0, Math.round(total)) : null;
  const status = String(row.status ?? "").trim().toLowerCase();
  const unpaidReservation = payment === "paid" && (status === "reserved" || status === "confirmed" || status === "pending");
  if (unpaidReservation) return 0;
  return amount;
}

/**
 * 사이트 주문 한 줄 → 우리 `CsvOrderRow`.
 * 전화끝(뒷 4자리)이나 상품명이 없으면 `null` (가져오지 않습니다).
 */
export function mapIwinvOrder(row: IwinvOrderRow, today?: string): CsvOrderRow | null {
  const phone4 = String(row.member_phone ?? "").replace(/\D/g, "").slice(-4);
  const product = String(row.product_name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (phone4.length !== 4 || !product) return null;

  const externalId = String(row.reservation_id ?? "").trim().slice(0, 60);
  const status = iwinvStatusToPickup(row.status);
  const { payment, prepaid } = iwinvPayment(row);

  const qtyRaw = Math.floor(Number(String(row.quantity ?? 1).replace(/[^\d]/g, "")));
  const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 && qtyRaw <= 9999 ? qtyRaw : 1;

  return {
    externalId,
    phone4,
    nickname: String(row.member_nickname ?? "").replace(/\s+/g, " ").trim().slice(0, 30),
    product,
    arrivalDate: normalizeArrivalDate(String(row.stock_in_date ?? "").slice(0, 10), today),
    qty,
    amount: amountOf(row, payment),
    status,
    statusText: String(row.status ?? "").slice(0, 20),
    prepaid,
    payment,
    memo: String(row.note ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
    orderedAt: orderedAtOf(row),
    pickupAt: normalizeDateTime(String(row.pickup_at ?? "")),
  };
}

/** 로그인해서 받은 토큰 (화면·로그에 남기지 않습니다) */
export interface IwinvSession {
  token: string;
  username: string;
  branchName: string;
}

function apiUrl(base: string, path: string, query: Record<string, string | number> = {}): string {
  const root = base.replace(/\/$/, "");
  const params = new URLSearchParams({ __path: path });
  for (const [key, value] of Object.entries(query)) params.set(key, String(value));
  return `${root}?${params.toString()}`;
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * 한 요청이 끝없이 매달리지 않게 15초 신호를 만듭니다.
 * 폰 브라우저에는 `AbortSignal.timeout`이 없는 경우도 있어 `AbortController`로 대신합니다.
 */
function timeoutSignal(ms: number): AbortSignal | undefined {
  const globals = globalThis as unknown as {
    AbortSignal?: { timeout?: (ms: number) => AbortSignal };
    AbortController?: new () => AbortController;
  };
  try {
    if (globals.AbortSignal && typeof globals.AbortSignal.timeout === "function") {
      return globals.AbortSignal.timeout(ms);
    }
  } catch {
    /* 아래 AbortController로 */
  }
  if (!globals.AbortController) return undefined;
  const controller = new globals.AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

/** 지점 계정으로 로그인 → access_token */
export async function iwinvLogin(
  base: string,
  creds: IwinvCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<IwinvSession> {
  let res: Response;
  try {
    res = await fetchImpl(apiUrl(base, "auth/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: creds.id, password: creds.pw }),
      cache: "no-store",
      signal: timeoutSignal(15000),
    });
  } catch {
    throw new IwinvError("network", "소도몰 장부에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
  }

  const body = (await readJson(res)) as {
    access_token?: string;
    role?: string;
    username?: string;
    branch_name?: string;
    detail?: string;
  } | null;

  if (res.status === 401 || res.status === 400) {
    throw new IwinvError("auth", "소도몰 지점 아이디·비밀번호가 맞지 않아요.", res.status);
  }
  if (!res.ok) {
    throw new IwinvError("http", body?.detail || `소도몰 장부가 응답하지 않아요 (HTTP ${res.status})`, res.status);
  }
  if (!body?.access_token) {
    throw new IwinvError("auth", "소도몰 장부 로그인 응답에 토큰이 없어요.");
  }
  if (body.role && body.role !== "seller") {
    throw new IwinvError("role", "지점 계정만 장부를 불러올 수 있어요. 지점 아이디로 저장해 주세요.");
  }

  return {
    token: body.access_token,
    username: body.username || creds.id,
    branchName: body.branch_name || "",
  };
}

interface OrdersPage {
  rows: IwinvOrderRow[];
  total: number | null;
}

/** 주문 한 페이지 (최신 순) */
async function fetchOrdersPage(
  base: string,
  session: IwinvSession,
  status: string,
  offset: number,
  limit: number,
  fetchImpl: typeof fetch,
): Promise<OrdersPage> {
  let res: Response;
  try {
    res = await fetchImpl(
      // 사이트는 주문 조회에서 토큰을 쿼리(access_token)로 받습니다.
      // (Authorization 헤더만 보내면 401 "인증이 필요합니다" 가 돌아옵니다)
      apiUrl(base, "orders", {
        limit,
        offset,
        status,
        sort: "created_at",
        sort_dir: "desc",
        access_token: session.token,
      }),
      {
        headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" },
        cache: "no-store",
        signal: timeoutSignal(15000),
      },
    );
  } catch {
    throw new IwinvError("network", "소도몰 장부의 주문을 받지 못했어요. 잠시 후 다시 시도해 주세요.");
  }

  if (res.status === 401) throw new IwinvError("auth", "소도몰 장부 로그인이 만료됐어요. 다시 시도해 주세요.", 401);
  if (!res.ok) throw new IwinvError("http", `소도몰 장부 주문 조회가 실패했어요 (HTTP ${res.status})`, res.status);

  const body = await readJson(res);
  const rows = Array.isArray(body) ? (body as IwinvOrderRow[]) : [];
  const totalHeader = res.headers.get("X-Total-Count");
  const total = totalHeader && /^\d+$/.test(totalHeader) ? Number(totalHeader) : null;
  return { rows, total };
}

export interface CollectOptions {
  creds: IwinvCredentials;
  base?: string;
  fetchImpl?: typeof fetch;
  now?: Date;
  /** 최근 며칠 안에 만들어진 픽업완료·취소·노쇼까지 가져올지 (기본 30일) */
  closedDays?: number;
  /** 한 번에 요청할 건수 (기본 200) */
  pageSize?: number;
  /** 상태 하나당 최대 페이지 수 (기본 40) */
  maxPages?: number;
  /** 한 번에 받을 최대 줄 수 (기본 6,000) */
  maxRows?: number;
  /** 서버리스 시간 제한 안에서 끝내기 위한 전체 제한 시간(ms, 기본 45초) */
  deadlineMs?: number;
  /** 진행 상황 알림 (선택) */
  onProgress?: (event: IwinvProgress) => void;
}

/** 화면에 진행 상황을 보여 주기 위한 알림 (폰에서 직접 불러올 때) */
export interface IwinvProgress {
  stage: "login" | "page";
  /** page 단계에서 어느 상태를 받는 중인지 (reserved·picked_up·no_show·cancelled) */
  status?: string;
  /** 지금까지 받은 페이지 수 */
  page?: number;
  /** 지금까지 모은 주문 수 */
  rows?: number;
}

export interface CollectResult {
  rows: CsvOrderRow[];
  /** 사이트에서 받은 줄 수 (중복 포함) */
  fetched: number;
  /** 실제로 반영할 줄 수 */
  mapped: number;
  /** 오래돼서 뺀 줄 수 (픽업완료·취소·노쇼) */
  skippedOld: number;
  /** 같은 예약이 두 번 와서 한 번만 남긴 수 */
  duplicateRows: number;
  /** 45초·6,000줄 제한에 걸려 일부만 받았는지 */
  truncated: boolean;
  pages: number;
  branchName: string;
  username: string;
}

const CLOSED_STATUSES = ["picked_up", "no_show", "cancelled"] as const;

/** 사이트에서 받은 **원본 줄**까지 함께 돌려주는 결과 (폰에서 받아 서버로 넘길 때 씁니다) */
export interface CollectRawResult {
  rows: IwinvOrderRow[];
  fetched: number;
  mapped: number;
  skippedOld: number;
  duplicateRows: number;
  truncated: boolean;
  pages: number;
  branchName: string;
  username: string;
}

interface CollectedEntry {
  raw: IwinvOrderRow;
  mapped: CsvOrderRow;
}

interface CollectAll {
  entries: CollectedEntry[];
  fetched: number;
  skippedOld: number;
  duplicateRows: number;
  truncated: boolean;
  pages: number;
  branchName: string;
  username: string;
}

/**
 * 장부에서 주문을 모으는 본체 — 원본 줄과 우리 모양(`CsvOrderRow`)을 짝지어 둡니다.
 * 서버(기존 경로)와 폰(직접 연결)이 같은 규칙을 쓰도록 한 곳에 모았습니다.
 *
 * - **예약(미픽업)** 은 전부 받습니다. (지금 손님이 찾아갈 물건)
 * - **픽업완료·노쇼·취소** 는 최근 `closedDays`일 안에 만들어진 것만 받습니다.
 *   (과거 몇 년치 13,000여 건까지 받아 오면 앱이 무거워집니다)
 * - 같은 예약 ID는 한 번만 남깁니다.
 */
async function collectEntries(opts: CollectOptions): Promise<CollectAll> {
  const base = opts.base || IWINV_DEFAULT_BASE;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? new Date();
  const closedDays = opts.closedDays ?? 30;
  const pageSize = Math.min(200, Math.max(20, opts.pageSize ?? 200));
  const maxPages = Math.max(1, opts.maxPages ?? 40);
  const maxRows = Math.max(1, opts.maxRows ?? 6000);
  const deadline = Date.now() + Math.max(5000, opts.deadlineMs ?? 45000);
  const cutoff = now.getTime() - closedDays * 24 * 60 * 60 * 1000;
  const today = new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

  opts.onProgress?.({ stage: "login" });
  const session = await iwinvLogin(base, opts.creds, fetchImpl);
  const wanted: { status: string; recentOnly: boolean }[] = [
    { status: "reserved", recentOnly: false },
    ...CLOSED_STATUSES.map((status) => ({ status, recentOnly: true })),
  ];

  const seen = new Map<string, CollectedEntry>();
  let fetched = 0;
  let pages = 0;
  let skippedOld = 0;
  let duplicateRows = 0;
  let truncated = false;

  for (const { status, recentOnly } of wanted) {
    let offset = 0;
    let pageCount = 0;
    let statusTotal: number | null = null;
    let reachedEnd = false;
    while (pageCount < maxPages && seen.size < maxRows && Date.now() < deadline) {
      opts.onProgress?.({ stage: "page", status, page: pages + 1, rows: seen.size });
      const page = await fetchOrdersPage(base, session, status, offset, pageSize, fetchImpl);
      pages += 1;
      pageCount += 1;
      fetched += page.rows.length;
      if (statusTotal === null && page.total !== null) statusTotal = page.total;
      if (!page.rows.length) {
        reachedEnd = true;
        break;
      }

      let sawOldRow = false;
      for (const raw of page.rows) {
        if (recentOnly) {
          const createdRaw = String(raw.created_at ?? "").trim();
          const created = createdRaw ? Date.parse(createdRaw.replace(" ", "T") + "+09:00") : NaN;
          if (Number.isFinite(created) && created < cutoff) {
            sawOldRow = true;
            skippedOld += 1;
            continue;
          }
        }
        const mapped = mapIwinvOrder(raw, today);
        if (!mapped) continue;
        const key = mapped.externalId || `${mapped.phone4}|${mapped.product}|${mapped.nickname}|${mapped.arrivalDate}`;
        if (seen.has(key)) {
          duplicateRows += 1;
          continue;
        }
        seen.set(key, { raw, mapped });
      }

      offset += page.rows.length;
      if (sawOldRow) {
        // 최신 순이라 이 뒤는 더 오래된 주문뿐입니다
        reachedEnd = true;
        break;
      }
      if (statusTotal !== null && offset >= statusTotal) {
        reachedEnd = true;
        break;
      }
      if (page.rows.length < pageSize) {
        // 서버가 limit을 무시하고 기본 건수만 줄 때도 있으니, 빈 페이지 전까지는 계속 받습니다.
        if (statusTotal === null) reachedEnd = true;
        continue;
      }
    }
    if (!reachedEnd) truncated = true;
  }

  return {
    entries: [...seen.values()],
    fetched,
    skippedOld,
    duplicateRows,
    truncated,
    pages,
    branchName: session.branchName,
    username: session.username,
  };
}

/** 장부 주문을 우리 주문 모양으로 바꿔 돌려줍니다. (서버에서 바로 반영할 때) */
export async function collectIwinvOrders(opts: CollectOptions): Promise<CollectResult> {
  const all = await collectEntries(opts);
  return {
    rows: all.entries.map((entry) => entry.mapped),
    fetched: all.fetched,
    mapped: all.entries.length,
    skippedOld: all.skippedOld,
    duplicateRows: all.duplicateRows,
    truncated: all.truncated,
    pages: all.pages,
    branchName: all.branchName,
    username: all.username,
  };
}

/**
 * 사이트에서 받은 **원본 줄**을 그대로 돌려줍니다. (폰에서 직접 받아 서버로 넘길 때)
 * 원본을 넘기면 서버가 `mapIwinvOrder`로 한 번만 바꾸므로, 규칙이 두 벌이 되지 않습니다.
 */
export async function collectIwinvRawRows(opts: CollectOptions): Promise<CollectRawResult> {
  const all = await collectEntries(opts);
  return {
    rows: all.entries.map((entry) => entry.raw),
    fetched: all.fetched,
    mapped: all.entries.length,
    skippedOld: all.skippedOld,
    duplicateRows: all.duplicateRows,
    truncated: all.truncated,
    pages: all.pages,
    branchName: all.branchName,
    username: all.username,
  };
}

/** 화면에 보여 줄 짧은 계정 이름 — 비밀번호는 절대 포함하지 않습니다. */
export function maskIwinvId(id: string): string {
  const text = String(id ?? "").trim();
  if (text.length <= 2) return text ? `${text}**` : "";
  return `${text.slice(0, 2)}${"*".repeat(Math.min(4, text.length - 2))}`;
}
