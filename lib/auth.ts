export function adminPin(): string {
  return process.env.ADMIN_PIN?.trim() || "1234";
}

export function isAdmin(request: Request): boolean {
  return request.headers.get("x-admin-pin")?.trim() === adminPin();
}

export function unauthorized(): Response {
  return Response.json({ error: "사장님 로그인이 필요해요." }, { status: 401 });
}
