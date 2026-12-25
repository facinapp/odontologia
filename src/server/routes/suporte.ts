/**
 * Ativação MANUAL do plano pelo suporte do facin.app.
 *
 * Sem gateway, sem Pix automático, sem webhook. Só responde quando o
 * secret FACIN_SUPORTE_TOKEN existe e o header x-facin-suporte confere.
 * O tenant vem no corpo, e a resposta devolve só a situação dele.
 *
 * `POST /api/suporte/acesso` cria ou troca o PIN (6 a 8 dígitos) de um
 * consultório que ficou sem entrar, ou do piloto `default`, e troca o
 * segredo dos tokens dele (todo login antigo cai).
 */
import { Hono } from "hono";
import { get } from "../db.ts";
import { definirPlano, situacaoPlano } from "../lib/plano.ts";
import { definirAcessoPeloSuporte } from "../lib/auth.ts";

export const suporteRoutes = new Hono();

function tokenConfere(esperado: string, recebido: string): boolean {
  if (!esperado || esperado.length !== recebido.length) return false;
  let diff = 0;
  for (let i = 0; i < esperado.length; i++) diff |= esperado.charCodeAt(i) ^ recebido.charCodeAt(i);
  return diff === 0;
}

/** O header `x-facin-suporte` confere com o segredo `FACIN_SUPORTE_TOKEN` do Worker? Sem segredo, nunca. */
export function suporteConfere(env: Record<string, unknown> | undefined, recebido: string): boolean {
  return tokenConfere(String(env?.FACIN_SUPORTE_TOKEN ?? ""), recebido);
}

suporteRoutes.post("/api/suporte/plano", async (c) => {
  const esperado = String((c.env as Record<string, unknown> | undefined)?.FACIN_SUPORTE_TOKEN ?? "");
  if (!esperado) return c.json({ error: "Rota indisponível." }, 404);
  if (!tokenConfere(esperado, c.req.header("x-facin-suporte") ?? "")) {
    return c.json({ error: "Acesso negado." }, 403);
  }
  const body = await c.req.json().catch(() => null) as { tenant?: string; plano?: string; origem?: string } | null;
  const tenant = String(body?.tenant ?? "").trim();
  const plano = body?.plano;
  if (!tenant) return c.json({ error: "Informe o consultório (tenant)." }, 400);
  if (plano !== "gratis" && plano !== "pago") {
    return c.json({ error: "Plano deve ser gratis ou pago." }, 400);
  }
  if (tenant !== "default") {
    const existe = await get("SELECT tenant_id FROM tenants WHERE tenant_id = ?", [tenant]);
    if (!existe) return c.json({ error: "Consultório não encontrado." }, 404);
  }
  const origem = `manual:${String(body?.origem ?? "suporte").slice(0, 60)}`;
  await definirPlano(tenant, plano, origem);
  return c.json({ ok: true, tenant, situacao: await situacaoPlano(tenant) });
});

suporteRoutes.post("/api/suporte/acesso", async (c) => {
  const esperado = String((c.env as Record<string, unknown> | undefined)?.FACIN_SUPORTE_TOKEN ?? "");
  if (!esperado) return c.json({ error: "Rota indisponível." }, 404);
  if (!tokenConfere(esperado, c.req.header("x-facin-suporte") ?? "")) {
    return c.json({ error: "Acesso negado." }, 403);
  }
  const body = await c.req.json().catch(() => null) as { tenant?: string; pin?: string } | null;
  const tenant = String(body?.tenant ?? "").trim();
  if (!tenant) return c.json({ error: "Informe o consultório (tenant)." }, 400);
  if (tenant !== "default") {
    const existe = await get("SELECT tenant_id FROM tenants WHERE tenant_id = ?", [tenant]);
    if (!existe) return c.json({ error: "Consultório não encontrado." }, 404);
  }
  const result = await definirAcessoPeloSuporte(tenant, String(body?.pin ?? ""));
  if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
  return c.json({ ok: true, tenant });
});
