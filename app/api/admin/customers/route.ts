import { isAdmin, unauthorized } from "@/lib/auth";
import { getState, storageMode } from "@/lib/store";

export const dynamic = "force-dynamic";

function csvCell(value: string): string {
  const text = String(value ?? "");
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function stamp(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return parts.replace(/-/g, "");
}

/**
 * 단골 고객 연락처 (PIN 인증 필요)
 * ?format=csv 이면 엑셀에서 바로 열리는 CSV로 내려 줍니다.
 */
export async function GET(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "json";
  const state = await getState();

  const customers = [...state.customers].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

  if (format === "csv") {
    const header = ["휴대폰번호", "뒷4자리", "닉네임", "알림구독", "알림기기수", "동의시각", "등록일"];
    const rows = customers.map((customer) => [
      customer.phone,
      customer.phone4,
      customer.nickname ?? "",
      (customer.pushSubscriptions?.length ?? 0) > 0 ? "구독중" : "미구독",
      String(customer.pushSubscriptions?.length ?? 0),
      customer.consentAt.slice(0, 19).replace("T", " "),
      customer.createdAt.slice(0, 19).replace("T", " "),
    ]);
    const body = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
    return new Response(`\ufeff${body}`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="sodomall-hoam-customers-${stamp()}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }

  return Response.json(
    {
      customers: customers.map((customer) => ({
        id: customer.id,
        phone: customer.phone,
        phone4: customer.phone4,
        nickname: customer.nickname ?? "",
        pushDevices: customer.pushSubscriptions?.length ?? 0,
        consentAt: customer.consentAt,
        createdAt: customer.createdAt,
        updatedAt: customer.updatedAt,
      })),
      stats: {
        total: customers.length,
        subscribed: customers.filter((customer) => (customer.pushSubscriptions?.length ?? 0) > 0).length,
      },
      mode: storageMode,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
