"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  buildChromeIntentUrl,
  buildKakaoExternalUrl,
  detectInApp,
  isStandaloneMode,
  toChromeIosUrl,
  toSafariUrl,
  type InAppInfo,
} from "@/lib/inapp";

/** 같은 방문에서 자동 전환을 두 번 시도하지 않기 위한 표시 */
const REDIRECT_GUARD_KEY = "hoam.inapp.redirectAt";
const REDIRECT_GUARD_MS = 10_000;

/** 주소에 no_redirect=1 이 붙어 있으면 자동 전환을 하지 않습니다. (배너는 그대로) */
function hasNoRedirect(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (params.get("no_redirect") === "1") return true;
  return window.location.hash.toLowerCase().includes("no_redirect=1");
}

function recentlyTried(): boolean {
  try {
    const at = Number(window.sessionStorage.getItem(REDIRECT_GUARD_KEY) ?? "0");
    return Number.isFinite(at) && at > 0 && Date.now() - at < REDIRECT_GUARD_MS;
  } catch {
    return false;
  }
}

function markTried(): void {
  try {
    window.sessionStorage.setItem(REDIRECT_GUARD_KEY, String(Date.now()));
  } catch {
    /* 시크릿 모드 등 저장이 막힌 경우 */
  }
}

export default function InAppBrowserNotice() {
  const pathname = usePathname();
  const [info, setInfo] = useState<InAppInfo | null>(null);
  const [switching, setSwitching] = useState(false);

  // 사장님 화면(/admin)은 링크를 카톡으로 뿌리는 곳이 아니라 그대로 둡니다.
  const adminPath = pathname?.startsWith("/admin") ?? false;

  // 안드로이드 인앱 브라우저면 화면이 그려지자마자 크롬으로 넘깁니다.
  useEffect(() => {
    const detected = detectInApp(navigator.userAgent, isStandaloneMode());
    setInfo(detected);
    if (!detected.inApp || adminPath) return;
    if (detected.standalone) return;
    if (!detected.android) return; // 아이폰은 자동 전환이 막혀서 배너 안내로 대신합니다.
    if (hasNoRedirect() || recentlyTried()) return;

    markTried();
    setSwitching(true);

    const current = window.location.href;
    try {
      window.location.href = buildChromeIntentUrl(current);
    } catch {
      /* 아래 배너 버튼으로 다시 시도할 수 있습니다 */
    }

    // intent가 막힌 카톡이라면 카톡의 '외부 브라우저로 열기'로 한 번 더 시도합니다.
    if (detected.appKey === "kakaotalk") {
      window.setTimeout(() => {
        if (document.visibilityState !== "visible") return; // 이미 크롬이 떴음
        try {
          window.location.href = buildKakaoExternalUrl(current);
        } catch {
          /* 배너 버튼으로 */
        }
      }, 2200);
    }
  }, [adminPath]);

  // "여는 중…" 문구는 잠시 뒤 원래 버튼 안내로 돌아옵니다.
  useEffect(() => {
    if (!switching) return;
    const timer = window.setTimeout(() => setSwitching(false), 2600);
    return () => window.clearTimeout(timer);
  }, [switching]);

  const openExternally = useCallback(() => {
    if (typeof window === "undefined") return;
    const current = window.location.href;
    setSwitching(true);

    if (info?.android) {
      try {
        window.location.href = buildChromeIntentUrl(current);
      } catch {
        /* 무시 */
      }
      return;
    }

    if (info?.ios) {
      // 카톡은 자체 '외부 브라우저로 열기'가 가장 잘 먹습니다. (사파리로 열림)
      if (info.appKey === "kakaotalk") {
        try {
          window.location.href = buildKakaoExternalUrl(current);
        } catch {
          /* 아래에서 사파리로 한 번 더 */
        }
      }
      window.setTimeout(() => {
        if (document.visibilityState !== "visible") return;
        try {
          window.location.href = info.appKey === "kakaotalk" ? toSafariUrl(current) : toChromeIosUrl(current);
        } catch {
          /* 무시 — 아래 안내 문구를 따라 주세요 */
        }
      }, 1200);
    }
  }, [info]);

  if (!info || !info.inApp || info.standalone || adminPath) return null;

  const browserName = info.ios ? "Safari" : "크롬";
  const appName = info.appName ?? "앱";

  return (
    <aside className="inapp-banner" aria-label="알림 안내">
      <div className="inapp-inner">
        <div className="inapp-copy">
          <b>{appName} 창에서는 알림이 안 울려요</b>
          <span>{browserName}으로 열면 입고 알림을 폰으로 받을 수 있어요.</span>
          {switching ? (
            <em>{browserName}으로 여는 중… 안 열리면 오른쪽 버튼을 눌러 주세요.</em>
          ) : info.ios ? (
            <em>안 열리면 오른쪽 위 ⋯ → &lsquo;{browserName}로 열기&rsquo;를 눌러 주세요.</em>
          ) : null}
        </div>
        <button className="inapp-open" type="button" onClick={openExternally}>
          {browserName}으로 열기
        </button>
      </div>
    </aside>
  );
}
