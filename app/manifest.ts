import type { MetadataRoute } from "next";
import { STORE } from "@/lib/catalog";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${STORE.name} 주문`,
    short_name: "소도몰 호암점",
    description: "오늘의 공구 & 바로 픽업 주문",
    start_url: "/",
    display: "standalone",
    background_color: "#f6f3ec",
    theme_color: "#0e7a57",
    lang: "ko",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
