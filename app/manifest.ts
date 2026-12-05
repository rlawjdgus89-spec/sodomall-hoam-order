import type { MetadataRoute } from "next";
import { STORE } from "@/lib/catalog";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${STORE.name} 픽업 알림`,
    short_name: "소도몰 픽업",
    description: "카톡 예약 · 무료 픽업 알림 · 내 픽업 조회",
    start_url: "/",
    display: "standalone",
    background_color: "#f6f3ec",
    theme_color: "#0e7a57",
    lang: "ko",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
