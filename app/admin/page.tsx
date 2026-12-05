import type { Metadata, Viewport } from "next";
import AdminApp from "@/components/AdminApp";

export const metadata: Metadata = {
  title: "사장님 · 뒷4자리 픽업조회 · 주문 관리",
  description: "충주호암점 사장님 화면 — 뒷4자리 픽업조회, 주문목록, 입고 알림을 한 곳에서.",
  applicationName: "호암 사장님",
  // /admin 을 홈 화면에 추가하면 사장님 화면이 바로 열리도록 전용 앱 정보를 씁니다.
  manifest: "/admin/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "호암 사장님",
    statusBarStyle: "black-translucent",
  },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  themeColor: "#17201c",
};

export const dynamic = "force-dynamic";

export default function AdminPage() {
  return <AdminApp />;
}
