import {
  IWINV_DEFAULT_BASE,
  collectIwinvRawRows,
  type CollectRawResult,
  type IwinvCredentials,
  type IwinvOrderRow,
  type IwinvProgress,
} from "./iwinv";

/**
 * 사장님 **폰 브라우저**에서 소도몰 지점 관리자 장부(`sodomall1.iwinv.net`)에 직접 붙는 쪽.
 *
 * 왜 서버가 아니라 폰인가: 장부가 미국(Vercel) 서버에서 오는 로그인을 401로 막습니다.
 * 장부는 `Access-Control-Allow-Origin: *`로 브라우저 직접 호출을 허용하므로,
 * 사장님 폰(한국 인터넷)이 직접 로그인해 주문을 받아 오고,
 * 받은 주문만 우리 서버(`/api/admin/sync-iwinv/import`)로 보내 저장합니다.
 *
 * 여기서는 비밀번호를 서버로 보내지 않습니다. (주문 줄만 보냅니다)
 */

/** 폰에서 받아 온 결과 — 원본 줄은 필요한 칸만 남겨 보냅니다 */
export type ClientCollectResult = CollectRawResult;

/** 서버로 보낼 때 필요한 칸만 (그 밖의 값은 폰 밖으로 나가지 않게) */
const ROW_KEYS: (keyof IwinvOrderRow)[] = [
  "reservation_id",
  "member_phone",
  "member_nickname",
  "product_name",
  "stock_in_date",
  "quantity",
  "total_amount",
  "status",
  "payment_status",
  "note",
  "created_at",
  "message_sent_at",
  "source_send_time",
  "pickup_at",
  "order_source",
];

function pickRow(raw: IwinvOrderRow): IwinvOrderRow {
  const picked: IwinvOrderRow = {};
  const target = picked as unknown as Record<string, unknown>;
  for (const key of ROW_KEYS) {
    if (raw[key] !== undefined) target[key] = raw[key];
  }
  return picked;
}

export interface ClientFetchOptions {
  /** 픽업완료·취소·노쇼를 최근 며칠까지 (기본 30일) */
  closedDays?: number;
  /** 화면 진행 표시 */
  onProgress?: (event: IwinvProgress) => void;
  /** 폰이 받는 전체 제한 시간 (기본 90초) */
  deadlineMs?: number;
}

/**
 * 폰에서 장부에 로그인해 예약·최근 픽업/취소/노쇼를 받아 옵니다.
 * 실패하면 `IwinvError`(auth·network·http·role)로 알려 줍니다.
 */
export async function fetchIwinvOrdersClient(
  creds: IwinvCredentials,
  opts: ClientFetchOptions = {},
): Promise<ClientCollectResult> {
  const result = await collectIwinvRawRows({
    creds: { id: String(creds.id ?? "").trim(), pw: String(creds.pw ?? "") },
    base: IWINV_DEFAULT_BASE,
    closedDays: opts.closedDays ?? 30,
    pageSize: 200,
    maxPages: 60,
    // 서버 저장 상한(8,000줄)과 맞춥니다.
    maxRows: 8000,
    deadlineMs: opts.deadlineMs ?? 90000,
    onProgress: opts.onProgress,
  });
  return { ...result, rows: result.rows.map(pickRow) };
}

/* ------------------------------------------------------------------ */
/* 이 기기에 계정 기억 (localStorage) — 사장님 폰 브라우저에만 남습니다 */
/* ------------------------------------------------------------------ */

const CREDS_KEY = "hoam.iwinv.creds.v1";

export interface StoredIwinvCreds {
  id: string;
  pw: string;
  savedAt?: string;
}

function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    // 사생활 보호 모드 등 저장이 막힌 브라우저
    return null;
  }
}

export function loadIwinvCreds(): StoredIwinvCreds | null {
  const store = storage();
  if (!store) return null;
  try {
    const text = store.getItem(CREDS_KEY);
    if (!text) return null;
    const parsed = JSON.parse(text) as Partial<StoredIwinvCreds>;
    const id = String(parsed.id ?? "").trim();
    const pw = String(parsed.pw ?? "");
    return id && pw ? { id, pw, savedAt: parsed.savedAt } : null;
  } catch {
    return null;
  }
}

/** 저장했으면 true — 저장이 막힌 브라우저면 false (그래도 이번 불러오기는 됩니다) */
export function saveIwinvCreds(creds: IwinvCredentials): boolean {
  const store = storage();
  if (!store) return false;
  try {
    const payload: StoredIwinvCreds = {
      id: String(creds.id ?? "").trim(),
      pw: String(creds.pw ?? ""),
      savedAt: new Date().toISOString(),
    };
    store.setItem(CREDS_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearIwinvCreds(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(CREDS_KEY);
  } catch {
    /* 지우지 못해도 화면은 계속 */
  }
}
