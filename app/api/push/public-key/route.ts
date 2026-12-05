import { getVapidKeys, vapidSource } from "@/lib/push";

export const dynamic = "force-dynamic";

export async function GET() {
  const { publicKey } = await getVapidKeys();
  return Response.json(
    { publicKey, source: await vapidSource() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
