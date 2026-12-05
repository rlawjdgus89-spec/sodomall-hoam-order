/* 소도몰 충주호암점 픽업 알림 서비스 워커 */

const DEFAULT_URL = "/";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

/*
 * 화면 요청은 손대지 않고 그대로 네트워크로 보냅니다.
 * (캐시를 끼우지 않아 항상 최신 화면이 뜨고, 크롬이 홈 화면 앱으로 설치할 때
 *  필요한 fetch 처리기도 이 워커에 있게 됩니다.)
 */
self.addEventListener("fetch", () => {
  /* 기본 동작(네트워크) 그대로 */
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try {
      data = { body: event.data ? event.data.text() : "" };
    } catch {
      data = {};
    }
  }

  const title = data.title || "픽업 알림";
  const options = {
    body: data.body || "새 소식이 도착했어요.",
    icon: data.icon || "/icon-192.png",
    badge: "/badge-96.png",
    tag: data.tag || "hoam-pickup",
    renotify: true,
    requireInteraction: false,
    data: { url: data.url || DEFAULT_URL },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || DEFAULT_URL;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        try {
          if ("navigate" in client) await client.navigate(target);
        } catch {
          /* 이동이 막혀도 아래 focus는 시도 */
        }
        if ("focus" in client) return client.focus();
      }
      return self.clients.openWindow(target);
    })(),
  );
});
