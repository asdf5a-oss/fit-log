// cafe-ops-push — 커피사피엔스 가산 한라원앤원 관리수첩(cafe-ops) 새 항목 Web Push 발송
// Supabase Database Webhook(INSERT) → 이 함수 → cafe_ops_push_subs 구독자 전체에 Web Push
// 필요한 secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, CAFE_OPS_WEBHOOK_SECRET
// (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 는 Supabase Edge Function 기본 제공)

import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:asdf5a@snu.ac.kr";
const WEBHOOK_SECRET = Deno.env.get("CAFE_OPS_WEBHOOK_SECRET") ?? "";

const APP_URL = "https://asdf5a-oss.github.io/fit-log/cafe-ops/";
const ICON_URL = APP_URL + "icon-192.png";
const TABLES = new Set(["cafe_ops_shopping", "cafe_ops_tasks", "cafe_ops_info", "cafe_ops_creds"]);

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}
const str = (v: unknown) => String(v == null ? "" : v).trim();

// 푸시 문구 만들기 — ⚠️ 아이디·비밀번호 값은 절대 넣지 않는다 (cafe_ops_creds는 사이트 이름만)
function buildMessage(table: string, r: Record<string, unknown>) {
  const id = str(r.id) || String(Date.now());
  if (table === "cafe_ops_shopping") {
    const parts: string[] = [];
    if (str(r.qty)) parts.push("수량 " + str(r.qty));
    if (str(r.category)) parts.push(str(r.category));
    if (str(r.memo)) parts.push(str(r.memo).slice(0, 80));
    return { tab: "shopping", title: "🛒 사야 할 물품에 새 항목", body: (str(r.name) || "새 품목") + (parts.length ? "\n" + parts.join(" · ") : ""), id };
  }
  if (table === "cafe_ops_tasks") {
    const sub = [str(r.scope) === "owner" ? "대표자 업무" : "직원 업무", str(r.grp)].filter(Boolean).join(" · ");
    return { tab: "tasks", title: "📋 매장 업무에 새 항목", body: (str(r.title) || "새 업무") + (sub ? "\n" + sub : ""), id };
  }
  if (table === "cafe_ops_info") {
    return { tab: "info", title: "🏪 매장 정보에 새 항목", body: (str(r.label) || "새 항목") + "\n값은 앱에서 확인하세요", id };
  }
  if (table === "cafe_ops_creds") {
    return { tab: "creds", title: "🔑 아이디·비번에 새 계정", body: (str(r.site) || "새 계정") + (str(r.category) ? "\n" + str(r.category) : ""), id };
  }
  return null;
}

async function sb(path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);

  const secret = req.headers.get("x-webhook-secret") ?? "";
  if (!WEBHOOK_SECRET || !timingSafeEqual(secret, WEBHOOK_SECRET)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  if (!VAPID_PUBLIC || !VAPID_PRIVATE || !SERVICE_KEY) {
    return json({ ok: false, error: "server not configured (VAPID / service key missing)" }, 500);
  }

  let payload: Record<string, unknown>;
  try { payload = await req.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }

  const type = str(payload.type || "INSERT").toUpperCase();
  const table = str(payload.table);
  if (!TABLES.has(table)) return json({ ok: true, skipped: "unknown table", table });
  if (type !== "INSERT") return json({ ok: true, skipped: "not insert", type });

  const record = (payload.record || {}) as Record<string, unknown>;
  const msg = buildMessage(table, record);
  if (!msg) return json({ ok: true, skipped: "no message" });

  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

  const subsRes = await sb("cafe_ops_push_subs?select=endpoint,p256dh,auth");
  if (!subsRes.ok) {
    return json({ ok: false, error: "subs fetch failed", status: subsRes.status, detail: (await subsRes.text()).slice(0, 200) }, 500);
  }
  const subs = (await subsRes.json()) as Array<{ endpoint: string; p256dh: string; auth: string }>;

  const body = JSON.stringify({
    title: msg.title,
    body: msg.body,
    icon: ICON_URL,
    badge: ICON_URL,
    tag: `cafe-ops-${table}-${msg.id}`,
    url: `./?tab=${msg.tab}`,
  });

  let sent = 0;
  const failed: Array<{ endpoint: string; status?: number; error: string }> = [];
  let removed = 0;

  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        body,
        { TTL: 3600, urgency: "high", timeout: 10000 },
      );
      sent += 1;
    } catch (err) {
      const e = err as { statusCode?: number; message?: string };
      const code = Number(e?.statusCode || 0);
      if (code === 404 || code === 410) {
        // 만료된 구독 — 자동 삭제
        const del = await sb("cafe_ops_push_subs?endpoint=eq." + encodeURIComponent(s.endpoint), { method: "DELETE" });
        if (del.ok) removed += 1;
      } else {
        failed.push({ endpoint: s.endpoint.slice(0, 64), status: code || undefined, error: String(e?.message || e).slice(0, 160) });
      }
    }
  }

  console.log(JSON.stringify({ table, title: msg.title, subs: subs.length, sent, removed, failed: failed.length }));
  return json({ ok: true, table, title: msg.title, body: msg.body, subs: subs.length, sent, removed, failed }, 200);
});
