import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "소도몰 충주호암점 · 오늘의 공구 & 바로 픽업 주문",
  description:
    "충주 호암동 소도몰 충주호암점의 오늘 공구와 바로 픽업 상품을 보고, 성함과 연락처 뒤 4자리만으로 간단히 주문하세요.",
  applicationName: "소도몰 충주호암점 주문",
  appleWebApp: {
    capable: true,
    title: "소도몰 호암점",
    statusBarStyle: "default",
  },
  openGraph: {
    title: "소도몰 충주호암점 · 오늘의 공구 & 바로 픽업 주문",
    description: "동네 공구마켓, 앱 켜고 10초 만에 담아 두고 픽업 가세요.",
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
      </head>
      <body>{children}</body>
    </html>
  );
}
