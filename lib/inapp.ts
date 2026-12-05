/**
 * 앱 안의 브라우저(인앱 브라우저) 감지와 외부 브라우저 열기 링크 만들기.
 *
 * 카카오톡·네이버·인스타그램 같은 앱 안에서 링크를 열면 그 안의 작은 브라우저(WebView)로 뜨는데,
 * 이 안에서는 웹 푸시 알림이 오지 않습니다. 그래서 손님이 링크를 눌렀을 때
 * 안드로이드는 크롬(Chrome), 아이폰은 사파리(Safari)로 넘겨서 열게 합니다.
 * (크롬·사파리 일반 탭과 홈 화면에 추가한 앱(PWA)에서는 아무것도 하지 않습니다.)
 */

export interface InAppApp {
  /** 앱을 구분하는 값 (kakaotalk 등) */
  key: string;
  /** 손님에게 보여 줄 이름 */
  name: string;
  /** User-Agent에서 찾을 무늬 */
  pattern: RegExp;
}

export interface InAppInfo {
  /** 앱 안의 브라우저인지 */
  inApp: boolean;
  /** 앱 키 (모르면 null) */
  appKey: string | null;
  /** 손님에게 보여 줄 앱 이름 (모르면 null) */
  appName: string | null;
  android: boolean;
  ios: boolean;
  /** 홈 화면에 추가해서 연 앱(PWA) 모드인지 */
  standalone: boolean;
}

export const IN_APP_APPS: ReadonlyArray<InAppApp> = [
  { key: "kakaotalk", name: "카톡", pattern: /KAKAOTALK/i },
  { key: "naver", name: "네이버", pattern: /NAVER\(inapp|\bNAVER\/|; NAVER\b/i },
  { key: "instagram", name: "인스타그램", pattern: /Instagram/i },
  { key: "facebook", name: "페이스북", pattern: /FBAN|FBAV|FB_IAB|FBIOS|FB4A/i },
  { key: "line", name: "라인", pattern: /\bLine\/\d/i },
  { key: "daum", name: "다음", pattern: /DaumApps|\bDaum\b/i },
  { key: "band", name: "밴드", pattern: /BAND\//i },
  { key: "tiktok", name: "틱톡", pattern: /musical_ly|TikTok/i },
  { key: "twitter", name: "X", pattern: /Twitter/i },
];

/** 안드로이드 앱 안의 WebView 표시 (예: "...; wv) AppleWebKit/...") */
const ANDROID_WEBVIEW = /;\s*wv\)/i;

export function isAndroidUa(ua: string): boolean {
  return /Android/i.test(ua);
}

export function isIosUa(ua: string): boolean {
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // 아이패드(iPadOS 13+)는 맥으로 알려 주면서 터치가 됩니다.
  return /Macintosh/i.test(ua) && typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 1;
}

export function detectInApp(userAgent: string, standalone = false): InAppInfo {
  const ua = userAgent || "";
  const android = isAndroidUa(ua);
  const ios = isIosUa(ua);
  const matched = IN_APP_APPS.find((app) => app.pattern.test(ua)) ?? null;
  const androidWebView = android && ANDROID_WEBVIEW.test(ua);

  return {
    inApp: Boolean(matched) || androidWebView,
    appKey: matched?.key ?? null,
    appName: matched?.name ?? null,
    android,
    ios,
    standalone,
  };
}

/** 홈 화면에 추가해서 연 앱(PWA·standalone) 모드인지 */
export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia("(display-mode: standalone)").matches) return true;
    if (window.matchMedia("(display-mode: fullscreen)").matches) return true;
  } catch {
    /* matchMedia를 못 쓰는 브라우저 */
  }
  return (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * 안드로이드 크롬으로 여는 intent 링크.
 * 크롬이 없는 기기에서는 `S.browser_fallback_url`(같은 주소 + no_redirect=1)로 떨어져
 * 다시 리다이렉트를 시도하지 않고 안내 배너만 보여 줍니다 — 무한 반복 방지.
 */
export function buildChromeIntentUrl(href: string): string {
  const target = new URL(href);
  const fallback = new URL(href);
  fallback.searchParams.set("no_redirect", "1");
  const path = `${target.host}${target.pathname}${target.search}`;
  const scheme = target.protocol.replace(":", "") || "https";
  return (
    `intent://${path}#Intent;scheme=${scheme};package=com.android.chrome;` +
    `S.browser_fallback_url=${encodeURIComponent(fallback.toString())};end`
  );
}

/** 카카오톡이 직접 "외부 브라우저로 열기"를 실행하는 링크 (안드로이드·아이폰 모두) */
export function buildKakaoExternalUrl(href: string): string {
  return `kakaotalk://web/openExternal?url=${encodeURIComponent(href)}`;
}

/** 아이폰 크롬 앱 링크 (googlechrome://...) */
export function toChromeIosUrl(href: string): string {
  return href.replace(/^https?:\/\//i, "googlechrome://");
}

/** 아이폰 사파리로 여는 링크 (iOS 15+ 의 x-safari-https://...) */
export function toSafariUrl(href: string): string {
  return href.replace(/^https:\/\//i, "x-safari-https://").replace(/^http:\/\//i, "x-safari-http://");
}
