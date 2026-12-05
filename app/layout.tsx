import type { Metadata, Viewport } from "next";
import InAppBrowserNotice from "@/components/InAppBrowserNotice";
import "./globals.css";

export const metadata: Metadata = {
  title: "소도몰 충주호암점 · 무료 픽업 알림 & 내 픽업 조회",
  description:
    "충주 호암동 소도몰 충주호암점에서 카톡으로 예약한 물건이 들어오면 폰으로 무료 알림을 보내 드립니다. 연락처 뒤 4자리로 내 픽업 내역도 바로 확인하세요.",
  applicationName: "소도몰 픽업",
  appleWebApp: {
    capable: true,
    title: "소도몰 픽업",
    statusBarStyle: "default",
  },
  openGraph: {
    title: "소도몰 충주호암점 · 무료 픽업 알림",
    description: "입고되면 폰으로 알림, 뒷 4자리로 내 픽업 확인.",
    type: "website",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  themeColor: "#0e7a57",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <link rel="preconnect" href="https://cdn.jsdelivr.net" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      </head>
      <body>
        <InAppBrowserNotice />
        {children}
      </body>
    </html>
  );
}
