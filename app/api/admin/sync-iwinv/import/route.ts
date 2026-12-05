import { isAdmin, unauthorized } from "@/lib/auth";
import { importIwinvRows } from "@/lib/iwinvImport";
import type { IwinvOrderRow } from "@/lib/iwinv";
import { getState, newId, saveState, storageMode } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/** 한 번에 받을 수 있는 줄 수 — 폰이 모아 보내는 양의 상한 */
const MAX_ROWS = 8000;

interface ImportBody {
  /** 사장님 폰이 소도몰 장부에서 직접 받아 온 주문 줄들 */
  rows?: IwinvOrderRow[];
  /** 지점 아이디 (비밀번호는 보내지 않습니다) */
  username?: string;
  branchName?: string;
  /** 입고일 해석 기준일 `YYYY-MM-DD` (한국 날짜) */
  today?: string;
  fetched?: number;
  skippedOld?: number;
  duplicateRows?: number;
  truncated?: boolean;
  pages?: number;
}

/**
 * 폰에서 직접 받아 온 소도몰 장부 주문을 앱 데이터에 반영합니다.
 *
 * 장부(`sodomall1.iwinv.net`)가 해외 서버의 로그인을 막아서, 사장님 **폰 브라우저**가
 * 지점 계정으로 직접 로그인해 주문을 받아 옵니다. 이 엔드포인트는 그 줄들을 받아
 * 주문목록 CSV와 같은 병합 규칙으로 저장만 합니다. (장부 통신은 하지 않습니다)
 *
 * - 이미 손본 메모·결제 상태·픽업 시각은 그대로 둡니다.
 * - 같은 예약은 두 번 들어가도 하나로 합쳐집니다.
 */
export async function POST(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: ImportBody;
  try {
    body = (await request.json()) as ImportBody;
  } catch {
    return noStore({ error: "장부 주문 내용을 읽지 못했어요." }, 400);
  }

  if (!Array.isArray(body.rows)) {
    return noStore({ error: "장부 주문 목록이 없어요. [지금 장부에서 불러오기]를 다시 눌러 주세요." }, 400);
  }
  if (body.rows.length > MAX_ROWS) {
    return noStore({ error: `한 번에 ${MAX_ROWS.toLocaleString("ko-KR")}건까지만 저장할 수 있어요.` }, 400);
  }

  const rows = body.rows.filter((row): row is IwinvOrderRow => Boolean(row) && typeof row === "object");
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(body.today ?? "")) ? String(body.today) : undefined;

  const state = await getState();
  const result = importIwinvRows(state, rows, {
    now: new Date().toISOString(),
    nextId: newId,
    today,
    fetched: body.fetched,
    skippedOld: body.skippedOld,
    duplicateRows: body.duplicateRows,
    truncated: body.truncated,
    pages: body.pages,
    branchName: body.branchName,
    username: body.username,
  });
  await saveState(state);

  return noStore({
    ok: true,
    message: result.message,
    lastSyncAt: result.lastSyncAt,
    lastMessage: result.message,
    mode: storageMode,
    fetched: body.fetched ?? rows.length,
    mapped: result.mapped,
    dropped: result.dropped,
    skippedOld: body.skippedOld ?? 0,
    duplicateRows: body.duplicateRows ?? 0,
    truncated: Boolean(body.truncated),
    ...result.counts,
    items: state.items.length,
    reservations: state.reservations.length,
  });
}
