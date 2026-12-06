import { isAdmin, unauthorized } from "@/lib/auth";
import { applyCsvImport } from "@/lib/importOrders";
import { IwinvError, collectIwinvOrders, iwinvBase, maskIwinvId } from "@/lib/iwinv";
import {
  acquireSyncLock,
  autoSyncStatus,
  releaseSyncLock,
  resolveIwinvCredentials,
} from "@/lib/iwinvSync";
import { getState, newId, saveState, storageMode } from "@/lib/store";
import type { StoreState } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
// 리전은 vercel.json 의 "regions": ["icn1"](서울)로 정합니다.
// (Next.js 16에서 preferredRegion 은 폐지되어 Node 런타임 함수에는 먹지 않습니다)

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function statusPayload(state: StoreState) {
  const found = resolveIwinvCredentials(state);
  return {
    ok: true,
    configured: Boolean(found),
    source: found?.source ?? "none",
    username: found ? maskIwinvId(found.creds.id) : "",
    savedAt: state.iwinv?.savedAt ?? null,
    lastSyncAt: state.iwinvLast?.at ?? null,
    lastMessage: state.iwinvLast?.message ?? null,
    /** 자동 연동 — 쿨타임·마지막 시도·마지막 실패 (손님 조회·사장님 화면이 열릴 때 10분마다 자동) */
    autoSync: autoSyncStatus(state),
    baseUrl: iwinvBase(),
    mode: storageMode,
  };
}

/** 장부 연동 상태 — 아이디만 가린 채로 돌려주고, 비밀번호는 절대 보내지 않습니다. */
export async function GET(request: Request) {
  if (!isAdmin(request)) return unauthorized();
  const state = await getState();
  return noStore(statusPayload(state));
}

interface SyncBody {
  action?: "sync" | "save" | "clear";
  id?: string;
  pw?: string;
  /** 픽업완료·취소·노쇼를 최근 며칠까지 가져올지 (기본 30일) */
  closedDays?: number;
}

/**
 * 소도몰 장부(지점 관리자)에서 주문을 바로 불러옵니다.
 *
 * - `action: "save"` — 지점 아이디·비밀번호를 서버 저장소에 저장하고 바로 한 번 불러옵니다.
 * - `action: "sync"` — 저장된 계정(또는 환경변수)으로 불러오기만 합니다.
 * - `action: "clear"` — 저장한 계정을 지웁니다. (환경변수는 그대로)
 *
 * 반영은 주문목록 CSV와 **같은 병합 규칙**을 씁니다. 다만 앱에서 직접 손본
 * 메모·결제 상태·픽업 시각은 되돌리지 않습니다(`preserveLocal`).
 *
 * 자동 연동(`runAutoSync`)과 같은 락을 쓰므로, 자동 연동이 장부를 받는 중에
 * 버튼을 누르면 겹쳐 부르지 않고 "지금 맞추는 중"이라고 알려 줍니다.
 */
export async function POST(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: SyncBody;
  try {
    body = (await request.json()) as SyncBody;
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }

  const action = body.action ?? "sync";
  const state = await getState();

  if (action === "clear") {
    if (state.iwinv) {
      delete state.iwinv;
      await saveState(state);
    }
    return noStore({ ...statusPayload(state), message: "저장한 소도몰 계정을 지웠어요." });
  }

  if (action === "save") {
    const id = String(body.id ?? "").trim().slice(0, 40);
    const pw = String(body.pw ?? "").slice(0, 100);
    if (!id || !pw) return noStore({ error: "소도몰 지점 아이디와 비밀번호를 모두 적어 주세요." }, 400);
    state.iwinv = { id, pw, savedAt: new Date().toISOString() };
    await saveState(state);
  }

  const found = resolveIwinvCredentials(state);
  if (!found) {
    return noStore(
      {
        ...statusPayload(state),
        code: "not_configured",
        error:
          "소도몰 지점 아이디·비밀번호가 아직 없어요. 아래에 한 번만 저장해 주세요. (서버에만 보관하고 화면에는 다시 보여 주지 않아요)",
      },
      400,
    );
  }

  const closedDays = Number(body.closedDays);
  const days = Number.isFinite(closedDays) && closedDays >= 0 && closedDays <= 365 ? Math.floor(closedDays) : 30;

  const lock = await acquireSyncLock();
  if (!lock) {
    return noStore(
      {
        ...statusPayload(state),
        code: "locked",
        error: "지금 장부를 맞추는 중이에요. 1분쯤 뒤에 다시 확인해 주세요.",
      },
      409,
    );
  }

  const now = new Date().toISOString();
  try {
    const collected = await collectIwinvOrders({ creds: found.creds, base: iwinvBase(), closedDays: days });
    const counts = applyCsvImport(state, collected.rows, { now, nextId: newId, preserveLocal: true });

    const parts = [
      `주문 ${counts.createdReservations}건 새로 · ${counts.updatedReservations}건 갱신`,
    ];
    if (counts.unchangedReservations) parts.push(`${counts.unchangedReservations}건 그대로`);
    if (counts.cancelledReservations) parts.push(`취소 ${counts.cancelledReservations}건`);
    if (counts.createdItems) parts.push(`품목 ${counts.createdItems}개 추가`);
    if (collected.skippedOld) parts.push(`오래된 ${collected.skippedOld}건은 뺐어요`);
    if (collected.truncated) parts.push("주문이 많아 일부만 받았어요 — 한 번 더 눌러 주세요");
    const message = parts.join(" · ");

    state.iwinvLast = { at: now, message };
    state.iwinvSync = { ...(state.iwinvSync ?? {}), lastAttemptAt: now };
    delete state.iwinvSync.lastError;
    delete state.iwinvSync.lastErrorAt;
    await saveState(state);

    return noStore({
      ...statusPayload(state),
      ok: true,
      message,
      branchName: collected.branchName,
      fetched: collected.fetched,
      mapped: collected.mapped,
      skippedOld: collected.skippedOld,
      duplicateRows: collected.duplicateRows,
      truncated: collected.truncated,
      pages: collected.pages,
      days,
      ...counts,
      items: state.items.length,
      reservations: state.reservations.length,
    });
  } catch (error) {
    const message =
      error instanceof IwinvError
        ? error.code === "auth"
          ? "소도몰 지점 아이디·비밀번호가 맞지 않아요. 다시 확인해 주세요."
          : error.code === "role"
            ? "지점 계정만 불러올 수 있어요. 소도몰 지점 아이디로 저장해 주세요."
            : error.message
        : "장부를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.";

    // 실패도 남겨 10분 동안 자동 연동이 같은 로그인을 되풀이하지 않게 합니다.
    state.iwinvSync = { ...(state.iwinvSync ?? {}), lastAttemptAt: now, lastError: message, lastErrorAt: now };
    await saveState(state).catch(() => undefined);

    if (error instanceof IwinvError) {
      return noStore(
        { ...statusPayload(state), error: message, code: error.code },
        error.code === "auth" ? 401 : 502,
      );
    }
    return noStore({ ...statusPayload(state), error: message }, 500);
  } finally {
    await releaseSyncLock(lock);
  }
}
