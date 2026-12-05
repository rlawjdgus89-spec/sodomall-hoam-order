import type { CsvOrderRow } from "./csvImport";
import { todayISO } from "./dates";
import { applyCsvImport, type ImportCounts } from "./importOrders";
import { mapIwinvOrder, type IwinvOrderRow } from "./iwinv";
import type { StoreState } from "./types";

/**
 * 폰에서 직접 받아 온 장부 줄(`IwinvOrderRow`)을 앱 데이터에 반영합니다.
 *
 * 왜 폰에서 받나: `sodomall1.iwinv.net`이 해외(미국) 서버에서 오는 로그인을 401로
 * 막아서, Vercel 서버 대신 **사장님 폰 브라우저**가 장부에 직접 로그인해 주문을
 * 받아 옵니다. 이 파일은 그렇게 받은 줄을 주문목록 CSV와 **같은 규칙**으로 반영하는
 * 계산만 담습니다. (저장소·요청에 기대지 않는 순수 함수)
 */

export interface ImportIwinvOptions {
  /** 반영 시각 (ISO) */
  now: string;
  /** 새 품목 ID 만들기 */
  nextId: (prefix: string) => string;
  /** 입고일 해석 기준일 `YYYY-MM-DD` (한국 날짜 — 폰이 보내 줍니다) */
  today?: string;
  /** 폰이 세어 온 값 — 메시지에 그대로 넣습니다 */
  fetched?: number;
  skippedOld?: number;
  duplicateRows?: number;
  truncated?: boolean;
  pages?: number;
  branchName?: string;
  /** 지점 아이디 — 비밀번호는 절대 담지 않습니다 */
  username?: string;
}

export interface ImportIwinvResult {
  counts: ImportCounts;
  /** 장부에서 받은 줄 중 우리 주문으로 바꾼 수 */
  mapped: number;
  /** 전화끝·상품명이 없어 건너뛴 수 */
  dropped: number;
  message: string;
  lastSyncAt: string;
}

function buildMessage(counts: ImportCounts, received: Pick<ImportIwinvOptions, "skippedOld" | "truncated">): string {
  const parts = [`주문 ${counts.createdReservations}건 새로 · ${counts.updatedReservations}건 갱신`];
  if (counts.unchangedReservations) parts.push(`${counts.unchangedReservations}건 그대로`);
  if (counts.cancelledReservations) parts.push(`취소 ${counts.cancelledReservations}건`);
  if (counts.createdItems) parts.push(`품목 ${counts.createdItems}개 추가`);
  if (received.skippedOld) parts.push(`오래된 ${received.skippedOld}건은 뺐어요`);
  if (received.truncated) parts.push("주문이 많아 일부만 받았어요 — 한 번 더 눌러 주세요");
  return parts.join(" · ");
}

/**
 * 받아 온 장부 줄을 `state`에 반영하고 `state.iwinvLast`를 남깁니다.
 *
 * - 매장에서 손본 메모·결제 상태·픽업 시각은 되돌리지 않습니다 (`preserveLocal`).
 * - 같은 예약 ID는 두 번 들어가도 하나로 합쳐집니다.
 */
export function importIwinvRows(
  state: StoreState,
  rows: IwinvOrderRow[],
  opts: ImportIwinvOptions,
): ImportIwinvResult {
  const today = opts.today || todayISO(new Date(opts.now));
  const mapped: CsvOrderRow[] = [];

  for (const raw of rows) {
    const row = mapIwinvOrder(raw, today);
    if (row) mapped.push(row);
  }

  const counts = applyCsvImport(state, mapped, {
    now: opts.now,
    nextId: opts.nextId,
    preserveLocal: true,
  });

  const message = buildMessage(counts, opts);
  state.iwinvLast = { at: opts.now, message };

  return {
    counts,
    mapped: mapped.length,
    dropped: rows.length - mapped.length,
    message,
    lastSyncAt: opts.now,
  };
}
