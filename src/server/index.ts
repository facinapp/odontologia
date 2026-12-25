import { Hono } from "hono";
import { bindDatabase, d1Database, type Database } from "./db.ts";
import { ensureSeeded } from "./seed.ts";
import { resolveTenantId, DEFAULT_TENANT } from "./lib/tenancy.ts";
import { requireOwner, requireOwnerStrict, parseOwnerToken } from "./lib/auth.ts";
import { publicRoutes } from "./routes/public.ts";
import { ownerRoutes } from "./routes/owner.ts";
import { authRoutes } from "./routes/auth.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { lembretesRoutes } from "./routes/lembretes.ts";
import { retencaoRoutes } from "./routes/retencao.ts";
import { mensagensRoutes } from "./routes/mensagens.ts";
import { suporteRoutes } from "./routes/suporte.ts";
import { registerPrivacidadeRoute } from "./routes/privacidade.ts";
import { configurarThelinkpays } from "./lib/thelinkpays.ts";
import { thelinkpaysRoutes } from "./routes/thelinkpays.ts";

export type Env = {
  Bindings: {
    DB: D1Database;
    FACIN_TENANT_ID?: string;
    FACIN_SHOP_NAME?: string;
    FACIN_PIX_CHAVE?: string;
    FACIN_PIX_NOME?: string;
    FACIN_PIX_CIDADE?: string;
    FACIN_WHATSAPP?: string;
    /** Client ID do Google (login com Google). Sem ele, as rotas do Google respondem 503. */
    GOOGLE_CLIENT_ID?: string;
    /** Segredo do suporte para ativar o plano manualmente (/api/suporte/plano). */
    FACIN_SUPORTE_TOKEN?: string;
    THELINKPAYS_URL?: string;
    THELINKPAYS_SECRET?: string;
  };
  Variables: {
    tenantId: string;
  };
};

const ABERTO = [
  "/api/health",
  "/api/auth/login",
  "/api/auth/cadastro",
  "/api/auth/google",
  "/api/auth/google/cadastro",
  "/api/owner/login",
  "/api/owner/setup",
  "/api/owner/status",
];

export function createApp(): Hono<Env> {
  const app = new Hono<Env>();

  // Liga o banco do pedido (D1 no Worker; adaptador de teste nos testes)
  // e semeia os dados de exemplo na primeira request. Se o pedido traz
  // Bearer da conta e não veio ?tenant=/x-facin-tenant, o tenant do JWT
  // vira o contexto — senão o painel cai em "default" e quebra com 401.
  // Quem decide se o token vale é a guarda, com o segredo desse tenant.
  app.use("*", async (c, next) => {
    const raw = c.env.DB as unknown;
    if (raw && typeof (raw as Database).all === "function") {
      bindDatabase(raw as Database);
    } else {
      bindDatabase(d1Database(c.env.DB));
    }
    let tenant = resolveTenantId(c as never);
    if (tenant === DEFAULT_TENANT) {
      const auth = c.req.header("authorization") ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (token) {
        const claims = parseOwnerToken(token);
        if (claims?.tenant && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(claims.tenant)) {
          tenant = claims.tenant;
        }
      }
    }
    c.set("tenantId", tenant);
    configurarThelinkpays(c.env as never);
    await ensureSeeded();
    await next();
  });

  // Guarda do dono: TUDO em /api/* exige o token do dono do tenant do
  // pedido, EXCETO a agenda pública, o status e as entradas de
  // login/cadastro (e o suporte, que tem segredo próprio). Não há modo
  // aberto: sem token válido, 401, mesmo sem PIN criado. A landing, a
  // /agendar, a /p/<slug> e a /privacidade NUNCA passam por aqui.
  app.use("/api/*", async (c, next) => {
    const path: string = c.req.path || "";
    if (path.startsWith("/api/public/") || path.startsWith("/api/suporte/") || ABERTO.includes(path)) {
      await next();
      return;
    }
    if (path.startsWith("/api/owner/")) {
      const owner = await requireOwnerStrict(c as never);
      if (!owner) return c.json({ error: "Login necessário." }, 401);
      await next();
      return;
    }
    const owner = await requireOwner(c as never);
    if (!owner) return c.json({ error: "Login necessário." }, 401);
    await next();
  });

  app.get("/api/health", (c) => c.json({ ok: true, app: "facin-odontologia" }));
  registerPrivacidadeRoute(app as never);
  app.route("/", thelinkpaysRoutes as never);
  app.route("/", publicRoutes);
  app.route("/", ownerRoutes);
  app.route("/", authRoutes);
  app.route("/", settingsRoutes);
  app.route("/", lembretesRoutes);
  app.route("/", retencaoRoutes);
  app.route("/", mensagensRoutes);
  app.route("/", suporteRoutes);

  return app;
}

export default createApp();
