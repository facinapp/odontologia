/**
 * Auth de tenants — cadastro de consultórios, login e Google (Fase 3).
 *
 * Fluxos:
 *   - POST /api/auth/cadastro: cria a conta do consultório (e-mail + senha),
 *     o tenant com slug único e o seed próprio. Devolve token + tenant.
 *   - POST /api/auth/login: e-mail + senha -> token + tenant.
 *   - POST /api/auth/google: id_token do Google (GIS), conferido no Google
 *     (core/google.ts: assinatura, aud, iss, exp, e-mail verificado) ->
 *     conta por google_sub (só se o e-mail do token for o da conta) ou
 *     e-mail, cria o tenant quando é a primeira vez.
 *     Sem GOOGLE_CLIENT_ID, 503.
 *   - POST /api/auth/slug: troca o endereço do tenant uma vez só, antes do
 *     plano pago, movendo TODAS as tabelas do tenant.
 *
 * Limites (core/limite.ts, `tentar`: conta antes de conferir, numa instrução
 * só, então pedidos em paralelo não furam): login com 5 tentativas por
 * e-mail ou 20 por IP em 15 min bloqueia, e cada bloqueio seguido dobra;
 * cadastro (e-mail ou Google) no máximo 5 por IP por hora.
 *
 * Endereço "em uso": qualquer linha do slug em `tenants` ou em qualquer
 * tabela do tenant (owner_auth, contas, pacientes, prontuário...). Um
 * consultório antigo criado só pelo PIN não tem linha em `tenants`, mas tem
 * dados: nem o cadastro nem a troca de endereço podem ficar com ele, e nada
 * do slug de destino é apagado (só a linha solta de `tenant_plano`).
 *
 * O token é um JWT HMAC com o segredo do tenant (`owner_auth.jwt_secret`),
 * criado junto com a conta. O login por conta nunca depende do PIN. Não há
 * mais entrada pelo Cloudflare Access nem /api/auth/tenants (que criava
 * consultório com e-mail de terceiros e devolvia o tenant de qualquer e-mail).
 */
import { Hono } from "hono";
import { get, run } from "../db.ts";
import { tenantId, slugifyTenant, isValidTenantSlug } from "../lib/tenancy.ts";
import { hashPin, verifyPin, hashLegado } from "../core/cripto.ts";
import { verificarIdTokenGoogle } from "../core/google.ts";
import {
  LIMITE_CONTA, LIMITE_IP, LIMITE_CADASTRO, ipDoPedido, tentar, limparTentativas, mensagemBloqueio,
} from "../core/limite.ts";
import { requireOwner, ensureOwnerAuth, issueAccountToken } from "../lib/auth.ts";
import { situacaoPlano } from "../lib/plano.ts";
import { seedTenant } from "../seed.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";

export const authRoutes = new Hono();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Tabelas com `tenant_id` que a troca de endereço move. Precisa listar
 * TODAS, inclusive o prontuário, plano, uso do mês, fila de lembretes e o
 * acesso (owner_auth), senão o consultório perde dado clínico ou o plano na
 * troca (o seguranca.test.ts confere a lista contra o schema.sql).
 */
export const TABELAS_DO_TENANT = [
  "tenant_contas", "owner_auth", "configuracoes", "dentistas", "folgas_dentista",
  "procedimentos", "pacientes", "pacotes", "pacotes_pacientes", "agendamentos",
  "prontuario", "lembretes_fila", "mensagens_agendadas", "mensagem_envios",
  "tenant_plano", "uso_mensal", "slugs_antigos",
];

/**
 * Linhas que podem existir para um slug sem consultório e que a troca de
 * endereço descarta: o plano que o suporte ou o thelinkpays gravaram para um
 * slug ainda sem dono. Qualquer outra tabela com linha = consultório que
 * existe (mesmo sem linha em `tenants`, como os criados só pelo PIN antigo).
 */
const LINHAS_SOLTAS = ["tenant_plano"];

async function temLinha(tabela: string, slug: string): Promise<boolean> {
  const row = await get<{ x: number }>(`SELECT 1 AS x FROM ${tabela} WHERE tenant_id = ? LIMIT 1`, [slug]);
  return !!row;
}

/** O slug pertence a um consultório (linha em `tenants`, endereço antigo reservado ou dado em qualquer tabela do tenant)? */
export async function slugEmUso(slug: string): Promise<boolean> {
  if (await temLinha("tenants", slug)) return true;
  // Endereço que um consultório já usou: links, cartões e QR antigos nunca
  // passam a abrir o consultório de outra pessoa.
  if (await get<{ x: number }>("SELECT 1 AS x FROM slugs_antigos WHERE slug = ?", [slug]).catch(() => null)) return true;
  for (const tabela of TABELAS_DO_TENANT) {
    if (LINHAS_SOLTAS.includes(tabela)) continue;
    if (await temLinha(tabela, slug)) return true;
  }
  return false;
}

/** Livre para um cadastro novo: nenhuma linha em tabela nenhuma, nem solta. */
async function slugLivreParaCadastro(slug: string): Promise<boolean> {
  if (await slugEmUso(slug)) return false;
  for (const tabela of LINHAS_SOLTAS) if (await temLinha(tabela, slug)) return false;
  return true;
}

/** Token da conta: assina só com o jwt_secret da linha owner_auth do tenant. */
async function issueToken(tenant: string): Promise<string> {
  return issueAccountToken(tenant);
}

async function findOrCreateTenantForEmail(
  email: string, nomeConsultorio: string, googleSub?: string,
): Promise<{ tenant: string; created: boolean }> {
  const existing = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (existing?.tenant_id) return { tenant: existing.tenant_id, created: false };
  let slug = slugifyTenant(nomeConsultorio) || slugifyTenant(email.split("@")[0]);
  if (!isValidTenantSlug(slug)) slug = `odontologia-${Date.now().toString(36)}`;
  let candidate = slug;
  let n = 2;
  // Nunca reaproveita o slug de um consultório que existe, nem de um antigo
  // sem linha em `tenants`: o token sairia assinado com o segredo dele.
  while (!(await slugLivreParaCadastro(candidate))) {
    candidate = `${slug}-${n++}`;
  }
  // INSERT sem OR IGNORE: dois cadastros ao mesmo tempo com o mesmo slug, o
  // segundo falha aqui em vez de entrar no consultório do primeiro. A conta
  // no thelinkpays é um id aleatório (conta_id), nunca o slug.
  await run(
    "INSERT INTO tenants (tenant_id, nome, whatsapp, conta_id) VALUES (?, ?, '', ?)",
    [candidate, nomeConsultorio, crypto.randomUUID()],
  );
  await run(
    "INSERT INTO tenant_contas (tenant_id, email, nome, senha_hash, google_sub) VALUES (?, ?, ?, '', ?)",
    [candidate, email, nomeConsultorio, googleSub ?? ""],
  );
  await run(
    "INSERT OR IGNORE INTO configuracoes (tenant_id, nome, whatsapp) VALUES (?, ?, '')",
    [candidate, nomeConsultorio],
  );
  // A conta nasce já com a linha de acesso: ninguém "reserva" o PIN dela.
  await ensureOwnerAuth(candidate);
  await seedTenant(candidate);
  return { tenant: candidate, created: true };
}

authRoutes.post("/api/auth/cadastro", async (c) => {
  const espera = await tentar([[`comecar:${ipDoPedido(c)}`, LIMITE_CADASTRO]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const body = await c.req.json().catch(() => null) as {
    email?: string; senha?: string; nome?: string; nome_estudio?: string; nome_consultorio?: string;
  } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  const nomeConsultorio = String(body?.nome_consultorio ?? body?.nome_estudio ?? body?.nome ?? "").trim();
  if (!EMAIL_RE.test(email)) return c.json({ error: "E-mail inválido." }, 400);
  if (senha.length < 6) return c.json({ error: "A senha precisa de pelo menos 6 caracteres." }, 400);
  if (nomeConsultorio.length < 2) return c.json({ error: "Informe o nome do consultório." }, 400);
  const dupe = await get<{ email: string }>(
    "SELECT email FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (dupe) return c.json({ error: "Este e-mail já tem conta." }, 409);
  const { tenant } = await findOrCreateTenantForEmail(email, nomeConsultorio);
  const senhaHash = await hashPin(senha);
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [senhaHash, email]);
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant }, 201);
});

authRoutes.post("/api/auth/login", async (c) => {
  const body = await c.req.json().catch(() => null) as { email?: string; senha?: string } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !senha) return c.json({ error: "E-mail ou senha inválidos." }, 400);
  const chaves = [`senha:${email}`, `ip:${ipDoPedido(c)}`];
  const espera = await tentar([[chaves[0], LIMITE_CONTA], [chaves[1], LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const conta = await get<{ tenant_id: string; senha_hash: string }>(
    "SELECT tenant_id, senha_hash FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (!conta || !conta.senha_hash || !(await verifyPin(senha, conta.senha_hash))) {
    return c.json({ error: "E-mail ou senha incorretos." }, 401);
  }
  await limparTentativas(chaves[0]);
  if (hashLegado(conta.senha_hash)) {
    await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [await hashPin(senha), email]);
  }
  const token = await issueToken(conta.tenant_id);
  return c.json({ ok: true, token, tenant: conta.tenant_id });
});

authRoutes.post("/api/auth/google", async (c) => {
  const clientId = (c.env as Record<string, unknown> | undefined)?.GOOGLE_CLIENT_ID;
  if (typeof clientId !== "string" || !clientId) {
    return c.json({ error: "O login com Google ainda não foi configurado — entre com e-mail e senha." }, 503);
  }
  const body = await c.req.json().catch(() => null) as {
    id_token?: string; nome_estudio?: string; nome_consultorio?: string;
  } | null;
  // Cada pedido chama o Google: conta por IP antes, como um login.
  const ip = ipDoPedido(c);
  const esperaIp = await tentar([[`ip:${ip}`, LIMITE_IP]]);
  if (esperaIp > 0) return c.json({ error: mensagemBloqueio(esperaIp) }, 429);
  const claims = await verificarIdTokenGoogle(clientId, String(body?.id_token ?? ""));
  if (!claims) return c.json({ error: "Não consegui confirmar sua conta Google — tente de novo." }, 401);
  const porSub = await get<{ tenant_id: string; email: string }>(
    "SELECT tenant_id, email FROM tenant_contas WHERE google_sub = ? AND google_sub != ''", [claims.sub],
  ).catch(() => null);
  if (porSub) {
    // O código antigo gravava o `google_sub` de um token sem assinatura em
    // qualquer conta: um id plantado antes do deploy não pode abrir a conta
    // de outra pessoa. O e-mail conferido pelo Google tem de ser o da conta.
    if (String(porSub.email ?? "").trim().toLowerCase() !== String(claims.email ?? "").trim().toLowerCase()) {
      return c.json({
        error: "Esta conta Google não é a do consultório. Entre com e-mail e senha ou fale com o suporte.",
        codigo: "google_outro_email",
      }, 409);
    }
    const token = await issueToken(porSub.tenant_id);
    return c.json({ ok: true, token, tenant: porSub.tenant_id });
  }
  const porEmail = await get<{ tenant_id: string; senha_hash: string; google_sub: string | null }>(
    "SELECT tenant_id, senha_hash, google_sub FROM tenant_contas WHERE email = ?", [claims.email],
  ).catch(() => null);
  if (porEmail) {
    // O cadastro por e-mail não confirma o e-mail: quem cadastrou o e-mail
    // de outra pessoa com senha própria ficaria com a loja quando ela
    // entrasse com o Google. Então só liga o Google a uma conta sem senha e
    // sem Google (as criadas pelo antigo Cloudflare Access, que já tinha
    // conferido o e-mail). Com senha: entre com a senha.
    if (porEmail.senha_hash || porEmail.google_sub) {
      return c.json({
        error: "Este e-mail já tem conta com senha. Entre com e-mail e senha.",
        codigo: "conta_com_senha",
      }, 409);
    }
    const ligou = await run(
      "UPDATE tenant_contas SET google_sub = ? WHERE email = ? AND senha_hash = '' AND COALESCE(google_sub, '') = ''",
      [claims.sub, claims.email],
    );
    if (!ligou.changes) return c.json({ error: "Este e-mail já tem conta com senha. Entre com e-mail e senha." }, 409);
    const token = await issueToken(porEmail.tenant_id);
    return c.json({ ok: true, token, tenant: porEmail.tenant_id });
  }
  // Primeira entrada pelo Google cria o consultório: conta como cadastro.
  const espera = await tentar([[`comecar:${ip}`, LIMITE_CADASTRO]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const nomeConsultorio = String(body?.nome_consultorio ?? body?.nome_estudio ?? claims.nome ?? "").trim() || "Meu consultório";
  const { tenant, created } = await findOrCreateTenantForEmail(claims.email, nomeConsultorio, claims.sub);
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant, created }, created ? 201 : 200);
});

/**
 * Troca o endereço (slug) do consultório. Uma vez só, e antes do plano pago:
 * depois disso o endereço já está em cartão, anúncio e na conta do
 * thelinkpays (que é o tenant_id), e quem troca é o suporte. Move TODAS as
 * tabelas do tenant, inclusive prontuário, plano, uso do mês e configurações.
 */
authRoutes.post("/api/auth/slug", async (c) => {
  const tenant = tenantId(c);
  if (!(await requireOwner(c as never))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { slug?: string } | null;
  const slug = String(body?.slug ?? "").trim().toLowerCase();
  if (!isValidTenantSlug(slug)) return c.json({ error: "Slug inválido. Use letras minúsculas, números e hífen." }, 400);
  if (slug === tenant) return c.json({ error: "Este já é o endereço do consultório." }, 400);
  const atual = await get<{ slug_trocado_em: string }>(
    "SELECT slug_trocado_em FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (!atual || atual.slug_trocado_em) {
    return c.json({ error: "O endereço já foi trocado uma vez. Para trocar de novo, fale com o suporte." }, 403);
  }
  if ((await situacaoPlano(tenant)).plano === "pago") {
    return c.json({ error: "Com o plano pago ativo, a troca de endereço é feita pelo suporte." }, 403);
  }
  // Em uso = qualquer linha do slug, inclusive de um consultório antigo sem
  // linha em `tenants`. Nunca apaga nada dele: 409.
  if (await slugEmUso(slug)) return c.json({ error: "Este endereço já está em uso." }, 409);
  // Só sobra, no máximo, a linha solta de plano de um slug sem dono (ex.:
  // gravada pelo suporte): ela bateria na chave primária no meio da troca, e
  // o consultório não pode herdar um plano que não é dele.
  for (const table of LINHAS_SOLTAS) {
    await run(`DELETE FROM ${table} WHERE tenant_id = ?`, [slug]);
  }
  // Reserva o endereço antigo primeiro (chave primária: dois pedidos em
  // paralelo, só um passa). Ele fica "em uso" para sempre; as rotas públicas
  // nele dão 404 (não há mais linha em `tenants`).
  try {
    await run("INSERT INTO slugs_antigos (slug, tenant_id) VALUES (?, ?)", [tenant, slug]);
  } catch {
    return c.json({ error: "O endereço já foi trocado uma vez. Para trocar de novo, fale com o suporte." }, 403);
  }
  let moveu;
  try {
    moveu = await run(
      "UPDATE tenants SET tenant_id = ?, slug_trocado_em = datetime('now') WHERE tenant_id = ? AND slug_trocado_em = ''",
      [slug, tenant],
    );
  } catch {
    // Outro consultório ficou com o endereço novo no meio (chave primária).
    await run("DELETE FROM slugs_antigos WHERE slug = ? AND tenant_id = ?", [tenant, slug]);
    return c.json({ error: "Este endereço já está em uso." }, 409);
  }
  if (!moveu.changes) {
    await run("DELETE FROM slugs_antigos WHERE slug = ? AND tenant_id = ?", [tenant, slug]);
    return c.json({ error: "O endereço já foi trocado uma vez. Para trocar de novo, fale com o suporte." }, 403);
  }
  for (const table of TABELAS_DO_TENANT) {
    if (table === "slugs_antigos") continue;
    await run(`UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`, [slug, tenant]);
  }
  // Endereços reservados antes (pelo suporte) passam a apontar para o novo.
  await run("UPDATE slugs_antigos SET tenant_id = ? WHERE tenant_id = ?", [slug, tenant]);
  const token = await issueToken(slug);
  return c.json({ ok: true, tenant: slug, token });
});

authRoutes.get("/api/auth/me", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({ tenant, shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});
