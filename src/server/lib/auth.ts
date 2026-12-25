/**
 * Auth do dono — token por tenant, segredo guardado no D1 (`owner_auth`).
 *
 * Cada tenant tem uma linha em `owner_auth` com o segredo que assina o token
 * dele e, quando o dono usa PIN, o hash do PIN (PBKDF2, core/cripto.ts).
 * Contas de e-mail/senha ou Google têm a linha com `pin_hash` vazio.
 *
 * Não existe modo aberto: sem token válido do próprio tenant, as rotas do
 * dono respondem 401, mesmo que o consultório ainda não tenha PIN. Também não
 * existe mais Cloudflare Access nem PIN/segredo global por variável de
 * ambiente (FACIN_OWNER_PIN/FACIN_JWT_SECRET): um PIN do Worker valeria para
 * todos os consultórios, e o Access aceitava o tenant de qualquer header.
 *
 * O token só vale se foi assinado com o `jwt_secret` deste tenant e traz
 * este tenant no claim.
 */
import { get, query, run } from "../db.ts";
import { signOwnerToken, verifyOwnerToken, hashPin, verifyPin, hashLegado, isValidPin, isValidPinNovo, generateJwtSecret } from "../core/cripto.ts";
import { tenantId, DEFAULT_TENANT } from "./tenancy.ts";

export interface OwnerClaims {
  tenant: string;
  iss?: string;
}

export { isValidPin, isValidPinNovo };

const MSG_PIN_NOVO = "PIN inválido. Use de 6 a 8 dígitos.";

interface OwnerAuthRow {
  pin_hash: string;
  jwt_secret: string;
}

async function getOwnerAuth(tenant: string): Promise<OwnerAuthRow | null> {
  const row = await get<OwnerAuthRow>(
    "SELECT pin_hash, jwt_secret FROM owner_auth WHERE tenant_id = ?",
    [tenant],
  ).catch(() => null);
  return row ?? null;
}

/** O tenant já tem PIN? Uma linha de owner_auth com pin_hash vazio (conta
 * de e-mail/Google) NÃO conta como PIN. */
export async function ownerHasPin(_c: unknown, tenant: string): Promise<boolean> {
  const row = await getOwnerAuth(tenant);
  return row !== null && row.pin_hash !== "";
}

/**
 * Garante a linha de `owner_auth` do tenant com um `jwt_secret` próprio.
 * Usado no cadastro e no login por conta. Não cria PIN (`pin_hash` fica
 * vazio) e nunca mexe numa linha que já existe.
 */
export async function ensureOwnerAuth(tenant: string): Promise<string> {
  const existing = await getOwnerAuth(tenant);
  if (existing?.jwt_secret) return existing.jwt_secret;
  await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, '', ?)",
    [tenant, generateJwtSecret()],
  );
  // Relê: se outro pedido criou a linha no meio, vale o segredo gravado.
  const row = await getOwnerAuth(tenant);
  if (!row?.jwt_secret) throw new Error("Não foi possível criar o segredo da conta.");
  return row.jwt_secret;
}

/** Emite o token de sessão da conta, sempre assinado com o jwt_secret do tenant. */
export async function issueAccountToken(tenant: string): Promise<string> {
  return signOwnerToken(await ensureOwnerAuth(tenant), tenant, 24 * 60 * 60);
}

/**
 * Primeiro PIN do tenant piloto (`default`). Só pelo suporte: o pedido traz
 * o header `x-facin-suporte` igual ao segredo `FACIN_SUPORTE_TOKEN` do
 * Worker (`suporteOk`), e o piloto ainda não tem linha em `owner_auth`.
 * Antes, numa instalação sem nenhum acesso, o primeiro visitante anônimo
 * criava o PIN do piloto e lia os pacientes dele. Consultórios de verdade
 * nascem no cadastro já com a linha criada e nunca passam por aqui.
 */
export async function podeCriarPrimeiroPin(tenant: string, suporteOk = false): Promise<boolean> {
  return tenant === DEFAULT_TENANT && suporteOk;
}

/**
 * Cria o PIN do dono do piloto. `status` 404 quando o tenant não pode criar
 * PIN por aqui (inclusive o piloto sem o segredo do suporte), 409 quando já
 * existe acesso, 400 quando o PIN é inválido. Nunca sobrescreve uma linha
 * existente de `owner_auth`.
 */
export async function setupOwnerPin(
  _c: unknown,
  tenant: string,
  pin: string,
  suporteOk = false,
): Promise<{ ok: boolean; status?: 400 | 404 | 409; error?: string }> {
  if (!(await podeCriarPrimeiroPin(tenant, suporteOk))) {
    return { ok: false, status: 404, error: "Consultório não encontrado. Para criar o seu, faça o cadastro com e-mail e senha." };
  }
  if (await getOwnerAuth(tenant)) return { ok: false, status: 409, error: "O acesso deste consultório já está criado — entre com o PIN ou com a conta." };
  if (!isValidPinNovo(pin)) return { ok: false, status: 400, error: MSG_PIN_NOVO };
  const res = await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)",
    [tenant, await hashPin(pin), generateJwtSecret()],
  );
  if (!res.changes) return { ok: false, status: 409, error: "O acesso deste consultório já está criado — entre com o PIN ou com a conta." };
  return { ok: true };
}

/**
 * O suporte cria ou troca o PIN de um consultório (o piloto, ou quem ficou
 * sem entrar). Troca também o `jwt_secret`: todo token emitido antes para
 * este consultório deixa de valer.
 */
export async function definirAcessoPeloSuporte(
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; status?: 400; error?: string }> {
  if (!isValidPinNovo(pin)) return { ok: false, status: 400, error: MSG_PIN_NOVO };
  await run(
    `INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET pin_hash = excluded.pin_hash, jwt_secret = excluded.jwt_secret, updated_at = datetime('now')`,
    [tenant, await hashPin(pin), generateJwtSecret()],
  );
  return { ok: true };
}

/** Valida o PIN e devolve o token de sessão (24h). Hash antigo é refeito em PBKDF2. */
export async function loginOwnerPin(
  _c: unknown,
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; token?: string; error?: string }> {
  if (!isValidPin(pin)) return { ok: false, error: "PIN inválido." };
  const row = await getOwnerAuth(tenant);
  if (!row || !row.pin_hash) return { ok: false, error: "Nenhum PIN criado para este consultório." };
  if (!(await verifyPin(pin, row.pin_hash))) {
    return { ok: false, error: "PIN incorreto." };
  }
  if (hashLegado(row.pin_hash)) {
    await run("UPDATE owner_auth SET pin_hash = ?, updated_at = datetime('now') WHERE tenant_id = ?", [await hashPin(pin), tenant])
      .catch(() => undefined);
  }
  return { ok: true, token: await signOwnerToken(row.jwt_secret, tenant, 24 * 60 * 60) };
}

/**
 * Valida o token do dono de um pedido. Devolve os claims ou null.
 * Só o Bearer assinado com o segredo do tenant do pedido passa.
 */
export async function verifyOwner(
  c: {
    env?: Record<string, unknown>;
    req?: { header?: (name: string) => string | undefined; query?: (name: string) => string | undefined | null };
    set?: (key: string, value: unknown) => void;
  },
): Promise<OwnerClaims | null> {
  const tenant = tenantId(c);
  const auth = c.req?.header?.("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  const row = await getOwnerAuth(tenant);
  if (!row?.jwt_secret) return null;
  if (!(await verifyOwnerToken(token, row.jwt_secret, tenant))) return null;
  return { tenant, iss: "facin" };
}

/** Guarda de rota do dono: sem login válido, null (a rota responde 401). */
export async function requireOwner(
  c: {
    env?: Record<string, unknown>;
    req?: { header?: (name: string) => string | undefined; query?: (name: string) => string | undefined | null };
    set?: (key: string, value: unknown) => void;
  },
): Promise<OwnerClaims | null> {
  return verifyOwner(c);
}

/** Guarda das rotas `/api/owner/*`. Mesma regra de `requireOwner`. */
export async function requireOwnerStrict(
  c: {
    env?: Record<string, unknown>;
    req?: { header?: (name: string) => string | undefined; query?: (name: string) => string | undefined | null };
    set?: (key: string, value: unknown) => void;
  },
): Promise<OwnerClaims | null> {
  return verifyOwner(c);
}

/**
 * Confere o segredo atual do dono: o PIN atual (se houver PIN) ou a senha
 * de uma conta do consultório. Um token roubado sozinho não cria nem troca
 * o PIN (o PIN dura além das 24 h do token e tiraria o dono).
 */
async function segredoAtualConfere(tenant: string, pinAtual: string, senha: string): Promise<boolean> {
  const auth = await getOwnerAuth(tenant);
  if (pinAtual && auth?.pin_hash && isValidPin(pinAtual) && (await verifyPin(pinAtual, auth.pin_hash))) return true;
  if (!senha) return false;
  const contas = await query<{ senha_hash: string }>(
    "SELECT senha_hash FROM tenant_contas WHERE tenant_id = ? AND senha_hash != ''", [tenant],
  ).catch(() => []);
  for (const conta of contas) if (await verifyPin(senha, conta.senha_hash)) return true;
  return false;
}

/**
 * Cria ou troca o PIN do dono logado. Exige o token (quem chama confere) E o
 * PIN atual ou a senha da conta. PIN novo de 6 a 8 dígitos. Troca o
 * `jwt_secret` (derruba todo token antigo, inclusive um roubado) e devolve
 * um token novo. `status` 401 quando o segredo atual não confere.
 */
export async function trocarPinDoDono(
  tenant: string,
  pinNovo: string,
  atual: { pinAtual?: string; senha?: string },
): Promise<{ ok: boolean; status?: 400 | 401; error?: string; token?: string }> {
  if (!isValidPinNovo(pinNovo)) return { ok: false, status: 400, error: MSG_PIN_NOVO };
  if (!(await segredoAtualConfere(tenant, String(atual.pinAtual ?? ""), String(atual.senha ?? "")))) {
    return { ok: false, status: 401, error: "Confirme com o PIN atual ou com a senha da conta." };
  }
  const segredo = generateJwtSecret();
  await run(
    `INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET pin_hash = excluded.pin_hash, jwt_secret = excluded.jwt_secret, updated_at = datetime('now')`,
    [tenant, await hashPin(pinNovo), segredo],
  );
  return { ok: true, token: await signOwnerToken(segredo, tenant, 24 * 60 * 60) };
}

/** Decodifica o token (sem verificar) só para ler o tenant do claim. O
 * middleware usa isso para achar o tenant do pedido; quem decide se o token
 * vale é `verifyOwner`, que confere a assinatura com o segredo desse tenant. */
export function parseOwnerToken(token: string): { tenant?: string } | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (ch) => ch.charCodeAt(0)),
      ),
    ) as { tenant?: string };
    return payload;
  } catch {
    return null;
  }
}
