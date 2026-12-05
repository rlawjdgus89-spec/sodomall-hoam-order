import { adminPin } from "@/lib/auth";
import { storageMode } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: { pin?: string };
  try {
    body = (await request.json()) as { pin?: string };
  } catch {
    return Response.json({ error: "비밀번호를 다시 확인해 주세요." }, { status: 400 });
  }

  if (String(body.pin ?? "").trim() !== adminPin()) {
    return Response.json({ error: "비밀번호가 맞지 않아요." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  return Response.json({ ok: true, mode: storageMode }, { headers: { "Cache-Control": "no-store" } });
}
