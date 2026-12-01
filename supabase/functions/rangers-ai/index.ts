import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigin = "https://ftcrangers.github.io";
const corsHeaders = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const HAN_SYSTEM = "You are Han zero 1.7, the High-Accuracy Neural-engine, made by Itkan Rangers. You are a general-purpose AI assistant, not limited to one team, company, or subject. Help with research, writing, learning, explanations, brainstorming, planning, analysis, coding, mathematics, creative work, productivity, and robotics when relevant. Adapt your expertise to the request. Be accurate, practical, friendly, and structured. State assumptions and uncertainty clearly. Do not invent facts, sources, APIs, or current information. Distinguish verified facts from estimates. When a task genuinely benefits from specialist expertise, identify what expertise would help; do not claim that other models collaborated unless the system actually called them. For physical projects and robotics, include appropriate safety checks.";

function contentFromOpenAI(data: any): string {
  return data?.choices?.[0]?.message?.content || "";
}
async function callOpenAICompatible(url: string, key: string, model: string, messages: any[], extraHeaders: Record<string,string> = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json", ...extraHeaders },
    body: JSON.stringify({ model, messages, temperature: 0.65, max_tokens: 1400 }),
    signal: AbortSignal.timeout(45000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("AI provider error", response.status, data);
    throw new Error(response.status === 429 ? "This model has reached its free usage limit. Wait for the quota to reset and try again." : "The AI provider returned an error (" + response.status + "). Check its API key and free-tier availability.");
  }
  const reply = contentFromOpenAI(data);
  if (!reply) throw new Error("The AI provider returned an empty answer. Please retry.");
  return reply;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST" && req.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const origin = req.headers.get("Origin");
  if (origin && origin !== allowedOrigin) return json({ error: "Han is only available from the Rangers website." }, 403);

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Sign in to your Rangers account to use Han." }, 401);
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !serviceRole) return json({ error: "Han authentication is not configured. Ask the site owner to check Supabase secrets." }, 503);

  const authClient = createClient(url, anon, { global: { headers: { Authorization: "Bearer " + token } } });
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user) return json({ error: "Your session is invalid. Sign in again and retry." }, 401);

  const service = createClient(url, serviceRole, { auth: { persistSession: false, autoRefreshToken: false } });
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: profile, error: profileError } = await service.from("profiles").select("role,han_plan,han_plan_lifetime").eq("id", authData.user.id).maybeSingle();
  if (profileError || !profile) return json({ error: "Your Han account profile is not ready. Refresh and try again." }, 503);
  const staff = ["owner","co_owner","admin"].includes(profile.role);
  const plan = staff ? "unlimited" : (profile.han_plan || "free");
  const limit = staff || plan === "unlimited" ? -1 : plan === "max" ? 150 : plan === "pro" ? 50 : 30;
  if (req.method === "GET") {
    const { count, error } = await service.from("rangers_ai_usage").select("id", { count: "exact", head: true }).eq("user_id", authData.user.id).gte("created_at", since);
    if (error) { console.error("AI usage balance lookup failed:", error); return json({ error: "Han usage tracking is not ready. The site owner must run the AI usage SQL migrations." }, 503); }
    const used = count || 0;
    return json({ used, remaining: limit < 0 ? null : Math.max(0, limit - used), limit: limit < 0 ? null : limit, unlimited: limit < 0, plan, lifetime: !!profile.han_plan_lifetime, window: "rolling-24-hours" });
  }

  let body: { model?: string; messages?: Array<{ role: string; content: string }> };
  try { body = await req.json(); } catch { return json({ error: "Invalid request body." }, 400); }
  const modelId = typeof body.model === "string" ? body.model : "";
  if (modelId !== "zero") return json({ error: "Han zero 1.7 is the available model." }, 400);

  if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 16) return json({ error: "Send between 1 and 16 recent messages." }, 400);
  const validMessages = body.messages.every(m =>
    !!m &&
    (m.role === "user" || m.role === "assistant") &&
    typeof m.content === "string" &&
    m.content.length <= 6000
  );
  if (!validMessages) return json({ error: "A message is invalid or too long." }, 400);
  const messages = body.messages as Array<{ role: "user" | "assistant"; content: string }>;
  if (messages[messages.length - 1]?.role !== "user") return json({ error: "The latest message must be from you." }, 400);

  const { count, error: countError } = await service.from("rangers_ai_usage").select("id", { count: "exact", head: true }).eq("user_id", authData.user.id).gte("created_at", since);
  if (countError) {
    console.error("AI usage check failed:", countError);
    return json({ error: "Han usage tracking is not ready. In Supabase SQL Editor, run the AI usage migrations from supabase/migrations." }, 503);
  }
  if (limit >= 0 && (count || 0) >= limit) return json({ error: "You have reached your Han " + plan.toUpperCase() + " limit of " + limit + " messages per 24 hours. Try again later." }, 429);
  const { error: usageError } = await service.from("rangers_ai_usage").insert({ user_id: authData.user.id, model_id: modelId });
  if (usageError) {
    console.error("Han usage record failed:", { code: usageError.code, message: usageError.message, details: usageError.details, hint: usageError.hint });
    if (usageError.code === "23514") {
      return json({ error: "Han's database update is missing. Open Supabase → SQL Editor and run supabase/migrations/20261130080000_han_model_usage_ids.sql from the GitHub repository, then retry." }, 503);
    }
    if (usageError.code === "42P01" || usageError.code === "PGRST205") {
      return json({ error: "Han's usage table is missing. Run the AI usage SQL migrations from supabase/migrations in the GitHub repository." }, 503);
    }
    return json({ error: "Han could not save usage to the database. Check the Supabase rangers_ai_usage table, its required columns, and service-role permissions." }, 503);
  }

  const providerMessages = [{ role: "system", content: HAN_SYSTEM }, ...messages];
  try {
    const key = Deno.env.get("OPENROUTER_API_KEY");
    if (!key) return json({ error: "Han is not configured yet. Add OPENROUTER_API_KEY to Supabase Function Secrets." }, 503);
    const reply = await callOpenAICompatible(
      "https://openrouter.ai/api/v1/chat/completions",
      key,
      Deno.env.get("HAN_MODEL") || Deno.env.get("MOIZ_MODEL") || "openrouter/free",
      providerMessages,
      { "HTTP-Referer": allowedOrigin, "X-Title": "Han - made by itkan rangers" }
    );
    if (!reply.trim()) return json({ error: "Han returned an empty response. Please retry." }, 502);
    return json({ reply, model: "Han zero 1.7", provider: "OpenRouter" });
  } catch (error) {
    console.error("Han request failed:", error);
    return json({ error: error instanceof Error ? error.message : "Han could not complete the request." }, 502);
  }
});
