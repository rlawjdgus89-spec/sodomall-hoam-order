import { STORE } from "@/lib/catalog";

/**
 * 사장님 화면(`/admin`) 전용 앱 정보.
 *
 * 기본 앱 정보(`app/manifest.ts`)는 손님 화면(`start_url: "/"`)이라,
 * 크롬에서 `/admin`을 홈 화면에 추가하면 아이콘을 눌러도 손님 화면이 열렸습니다.
 * 사장님 화면은 `start_url`을 `/admin`으로 따로 줘서, 홈 화면 아이콘으로 바로 열립니다.
 */
export const dynamic = "force-static";

export function GET() {
  const manifest = {
    name: `${STORE.name} 사장님`,
    short_name: "호암 사장님",
    description: "충주호암점 사장님 화면 · 뒷4자리 픽업조회 · 주문목록 · 입고 알림",
    start_url: "/admin",
    scope: "/admin",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f6f3ec",
    theme_color: "#17201c",
    lang: "ko",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };

  return Response.json(manifest, {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
