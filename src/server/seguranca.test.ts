import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { TABELAS_DO_TENANT } from "./routes/auth.ts";

// Proteções antes da venda no thelinkpays: um estranho que se cadastra
// nunca alcança os dados de outro consultório, e nenhuma rota aberta
// devolve prontuário, alergia, observação ou nome de paciente (LGPD art.
// 11). Aqui o pedido vai SEM o token automático dos outros testes: cada
// chamada leva só o que o teste passa.

const SUPORTE = "token-do-suporte-com-mais-de-24-caracteres";

function proximoDiaUtil(dias = 1): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, ...envExtra };
  const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    const texto = await res.text();
    let json: Record<string, any> = {};
    try { json = JSON.parse(texto); } catch { /* corpo não JSON */ }
    return { status: res.status, body: json, headers: res.headers, texto };
  };
  return { req, sqlite };
}

type Req = ReturnType<typeof setup>["req"];

let contas = 0;
async function criarConsultorio(req: Req, nome: string) {
  const n = ++contas;
  const email = `dono${n}@consultorio.com`;
  const r = await req("POST", "/api/auth/cadastro", {
    email, senha: "senha123", nome_consultorio: nome,
  }, { "cf-connecting-ip": `198.51.100.${n}` });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const tenant = r.body.tenant as string;
  return { tenant, email, auth: { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": tenant } };
}

/** Um procedimento sem sinal obrigatório e um dentista do consultório. */
async function primeiros(req: Req, tenant: string) {
  const s = await req("GET", `/api/public/procedimentos?tenant=${tenant}`);
  const proc = (s.body.procedimentos as Array<{ id: number; exige_sinal: number }>).find((p) => !p.exige_sinal)!;
  const d = await req("GET", `/api/public/dentistas?tenant=${tenant}`);
  return { procedimento: proc.id, dentista: d.body.dentistas[0].id as number };
}

function jwtSemAssinatura(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none", typ: "JWT" })}.${b64(payload)}.`;
}

test("google: token forjado com o e-mail do dono não entra; sem GOOGLE_CLIENT_ID, 503", async (t) => {
  const original = globalThis.fetch;
  // O Google recusa o token forjado (tokeninfo responde 400).
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });

  const desligado = setup();
  const semId = await desligado.req("POST", "/api/auth/google", {
    id_token: jwtSemAssinatura({ sub: "x", email: "qualquer@consultorio.com", email_verified: true }),
  });
  assert.equal(semId.status, 503);

  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: "cliente.apps.googleusercontent.com" });
  const vitima = await criarConsultorio(req, "Consultório da Vítima");
  const r = await req("POST", "/api/auth/google", {
    id_token: jwtSemAssinatura({ sub: "atacante", email: vitima.email, email_verified: true }),
  });
  assert.equal(r.status, 401);
  assert.equal(r.body.token, undefined);
  const conta = sqlite.prepare("SELECT google_sub FROM tenant_contas WHERE email = ?").get(vitima.email) as { google_sub: string };
  assert.equal(conta.google_sub, "", "o google_sub da vítima foi trocado por um token forjado");
  // As entradas pelo Cloudflare Access não existem mais.
  assert.notEqual((await req("POST", "/api/auth/access/token", {})).status, 200);
});

test("setup: PIN de outro consultório dá 404; consultório cadastrado sem token não ganha PIN", async () => {
  const { req, sqlite } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const naoExiste = await req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-tenant": "consultorio-alheio" });
  assert.equal(naoExiste.status, 404);
  assert.equal(
    (sqlite.prepare("SELECT COUNT(*) as n FROM owner_auth WHERE tenant_id = 'consultorio-alheio'").get() as { n: number }).n,
    0, "o setup reservou o PIN de um consultório que ainda não existe",
  );
  const vitima = await criarConsultorio(req, "Consultório Alvo");
  const ataque = await req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-tenant": vitima.tenant });
  assert.equal(ataque.status, 404);
  // Nem com o segredo do suporte: o setup anônimo é só do piloto.
  assert.equal((await req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-tenant": vitima.tenant, "x-facin-suporte": SUPORTE })).status, 404);
  const row = sqlite.prepare("SELECT pin_hash FROM owner_auth WHERE tenant_id = ?").get(vitima.tenant) as { pin_hash: string };
  assert.equal(row.pin_hash, "", "o PIN do consultório foi gravado sem login");
  assert.equal((await req("POST", "/api/owner/login", { pin: "123456" }, { "x-facin-tenant": vitima.tenant })).status, 401);
  // Logado na conta, o dono cria o PIN dele confirmando a senha.
  assert.equal((await req("POST", "/api/owner/pin", { pin: "864200" }, vitima.auth)).status, 401, "só o token criou o PIN");
  const doDono = await req("POST", "/api/owner/pin", { pin: "864200", senha: "senha123" }, vitima.auth);
  assert.equal(doDono.status, 200, JSON.stringify(doDono.body));
  assert.equal((await req("POST", "/api/owner/login", { pin: "864200" }, { "x-facin-tenant": vitima.tenant })).status, 200);
});

test("setup do piloto: sem o segredo do suporte, 404, mesmo com o banco vazio", async () => {
  const semSegredo = setup();
  assert.equal((await semSegredo.req("POST", "/api/owner/setup", { pin: "123456" })).status, 404);
  assert.equal((semSegredo.sqlite.prepare("SELECT COUNT(*) as n FROM owner_auth").get() as { n: number }).n, 0);
  const comSegredo = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  assert.equal((await comSegredo.req("POST", "/api/owner/setup", { pin: "123456" })).status, 404, "anônimo criou o PIN do piloto");
  assert.equal((await comSegredo.req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-suporte": "errado" })).status, 404);
  assert.equal((await comSegredo.req("POST", "/api/owner/setup", { pin: "1234" }, { "x-facin-suporte": SUPORTE })).status, 400);
  assert.equal((await comSegredo.req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-suporte": SUPORTE })).status, 200);
  assert.equal((await comSegredo.req("POST", "/api/owner/login", { pin: "123456" })).status, 200);
  // Rota do suporte para quem ficou sem acesso: troca o PIN e derruba os tokens antigos.
  const loja = await criarConsultorio(comSegredo.req, "Consultório Sem Acesso");
  assert.equal((await comSegredo.req("POST", "/api/suporte/acesso", { tenant: loja.tenant, pin: "246810" })).status, 403);
  assert.equal((await comSegredo.req("POST", "/api/suporte/acesso", { tenant: loja.tenant, pin: "246810" }, { "x-facin-suporte": SUPORTE })).status, 200);
  assert.equal((await comSegredo.req("GET", "/api/owner/pacientes", undefined, loja.auth)).status, 401);
  assert.equal((await comSegredo.req("POST", "/api/owner/login", { pin: "246810" }, { "x-facin-tenant": loja.tenant })).status, 200);
  assert.equal((await semSegredo.req("POST", "/api/suporte/acesso", { tenant: "default", pin: "246810" }, { "x-facin-suporte": SUPORTE })).status, 404);
});

test("PIN: criar ou trocar pede o PIN atual ou a senha; PIN novo de 6 a 8 dígitos; login antigo de 4 entra", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório PIN");
  // Um token roubado sozinho não cria o PIN (que dura além das 24 h do token).
  assert.equal((await req("POST", "/api/owner/pin", { pin: "135790" }, loja.auth)).status, 401);
  assert.equal((await req("POST", "/api/owner/pin", { pin: "135790", senha: "errada99" }, loja.auth)).status, 401);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "135790" }, loja.auth)).status, 401);
  assert.equal((await req("POST", "/api/owner/pin", { pin: "1357", senha: "senha123" }, loja.auth)).status, 400);
  const criou = await req("POST", "/api/owner/pin", { pin: "135790", senha: "senha123" }, loja.auth);
  assert.equal(criou.status, 200, JSON.stringify(criou.body));
  // O token antigo caiu (segredo trocado); vale o novo.
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, loja.auth)).status, 401);
  const novo = { authorization: `Bearer ${criou.body.token}`, "x-facin-tenant": loja.tenant };
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, novo)).status, 200);
  // Trocar: com o PIN atual.
  assert.equal((await req("POST", "/api/owner/pin", { pin: "975310", pin_atual: "000000" }, novo)).status, 401);
  const trocou = await req("POST", "/api/owner/pin", { pin: "975310", pin_atual: "135790" }, novo);
  assert.equal(trocou.status, 200, JSON.stringify(trocou.body));
  assert.equal((await req("POST", "/api/owner/login", { pin: "135790" }, { "x-facin-tenant": loja.tenant })).status, 401);
  assert.equal((await req("POST", "/api/owner/login", { pin: "975310" }, { "x-facin-tenant": loja.tenant })).status, 200);
  // PIN antigo de 4 dígitos (de antes) continua entrando.
  const { hashPin } = await import("./core/cripto.ts");
  sqlite.prepare("UPDATE owner_auth SET pin_hash = ? WHERE tenant_id = ?").run(await hashPin("4321"), loja.tenant);
  assert.equal((await req("POST", "/api/owner/login", { pin: "4321" }, { "x-facin-tenant": loja.tenant })).status, 200);
});

test("guarda: sem token é 401 mesmo sem PIN; token de outro consultório também", async () => {
  const { req } = setup({
    // Resto do ambiente antigo: não abre mais nada.
    CF_ACCESS_TEAM_DOMAIN: "facin.cloudflareaccess.com",
    CF_ACCESS_AUD: "PREENCHER_APOS_ACCESS",
    FACIN_OWNER_PIN: "1234",
    FACIN_JWT_SECRET: "segredo-global-do-worker-1234567890",
  });
  assert.equal((await req("GET", "/api/owner/resumo")).status, 401);
  assert.equal((await req("GET", "/api/settings")).status, 401);
  assert.equal((await req("GET", "/api/owner/pacientes")).status, 401);
  assert.equal((await req("POST", "/api/owner/login", { pin: "1234" })).status, 401, "PIN global do Worker ainda entra");
  const a = await criarConsultorio(req, "Consultório A");
  const b = await criarConsultorio(req, "Consultório B");
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, { "x-facin-tenant": a.tenant })).status, 401);
  const cruzado = await req("GET", "/api/owner/pacientes", undefined, { authorization: b.auth.authorization, "x-facin-tenant": a.tenant });
  assert.equal(cruzado.status, 401);
  assert.equal((await req("GET", "/api/owner/pacientes", undefined, a.auth)).status, 200);
});

test("limite: 5 PINs errados bloqueiam o 6º, até o certo; senha e cadastro também", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  assert.equal((await req("POST", "/api/owner/setup", { pin: "246800" }, { "x-facin-suporte": SUPORTE })).status, 200);
  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/owner/login", { pin: "111111" }, { "cf-connecting-ip": "203.0.113.9" });
    assert.equal(r.status, 401);
  }
  const bloqueado = await req("POST", "/api/owner/login", { pin: "246800" }, { "cf-connecting-ip": "203.0.113.10" });
  assert.equal(bloqueado.status, 429);
  assert.match(String(bloqueado.body.error), /tentativas|minuto/i);

  const loja = await criarConsultorio(req, "Consultório Senha");
  for (let i = 0; i < 5; i++) {
    assert.equal((await req("POST", "/api/auth/login", { email: loja.email, senha: "errada99" })).status, 401);
  }
  assert.equal((await req("POST", "/api/auth/login", { email: loja.email, senha: "senha123" })).status, 429);

  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/auth/cadastro", { email: `spam${i}@x.com`, senha: "senha123", nome_consultorio: `Spam ${i}` }, { "cf-connecting-ip": "203.0.113.50" });
    assert.equal(r.status, 201);
  }
  const sexto = await req("POST", "/api/auth/cadastro", { email: "spam9@x.com", senha: "senha123", nome_consultorio: "Spam 9" }, { "cf-connecting-ip": "203.0.113.50" });
  assert.equal(sexto.status, 429);
});

test("pbkdf2: PIN e senha no hash antigo entram e são refeitos em PBKDF2", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Hash");
  const sal = "abcd";
  const legado = async (v: string) => {
    const dig = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${sal}:${v}`));
    return `${sal}$${Buffer.from(dig).toString("hex")}`;
  };
  sqlite.prepare("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?").run(await legado("senha123"), loja.email);
  const r = await req("POST", "/api/auth/login", { email: loja.email, senha: "senha123" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const novo = sqlite.prepare("SELECT senha_hash FROM tenant_contas WHERE email = ?").get(loja.email) as { senha_hash: string };
  assert.match(novo.senha_hash, /^pbkdf2\$/);

  sqlite.prepare("UPDATE owner_auth SET pin_hash = ? WHERE tenant_id = ?").run(await legado("4321"), loja.tenant);
  const pin = await req("POST", "/api/owner/login", { pin: "4321" }, { "x-facin-tenant": loja.tenant });
  assert.equal(pin.status, 200, JSON.stringify(pin.body));
  const pinNovo = sqlite.prepare("SELECT pin_hash FROM owner_auth WHERE tenant_id = ?").get(loja.tenant) as { pin_hash: string };
  assert.match(pinNovo.pin_hash, /^pbkdf2\$/);
});

test("isolamento: remarcar com dentista de outro consultório é recusado e nomes alheios não vazam", async () => {
  const { req, sqlite } = setup();
  const a = await criarConsultorio(req, "Consultório Isola A");
  const b = await criarConsultorio(req, "Consultório Isola B");
  const doA = await primeiros(req, a.tenant);
  const doB = await primeiros(req, b.tenant);
  sqlite.prepare("UPDATE dentistas SET name = 'Dentista Secreto' WHERE id = ?").run(doB.dentista);
  const data = proximoDiaUtil();
  const marcado = await req("POST", `/api/public/agendamentos?tenant=${a.tenant}`, {
    nome: "Paciente A", telefone: "(81) 99999-1000", procedimento_id: doA.procedimento, dentista_id: doA.dentista,
    data, hora: "08:00", termo_aceito: true,
  });
  assert.equal(marcado.status, 201, JSON.stringify(marcado.body));
  const remarcar = await req("POST", `/api/public/agendamentos/${marcado.body.identifier}/remarcar?tenant=${a.tenant}`, {
    telefone: "(81) 99999-1000", data, hora: "10:00", dentista_id: doB.dentista,
  });
  assert.equal(remarcar.status, 400);
  assert.ok(!JSON.stringify(remarcar.body).includes("Dentista Secreto"));
  const salvo = sqlite.prepare("SELECT dentista_id FROM agendamentos WHERE identifier = ? AND tenant_id = ?")
    .get(marcado.body.identifier, a.tenant) as { dentista_id: number };
  assert.equal(salvo.dentista_id, doA.dentista);

  // Folga com dentista de outro consultório não entra.
  const folga = await req("POST", "/api/settings/folgas", { dentista_id: doB.dentista, dia_semana: 1 }, a.auth);
  assert.notEqual(folga.status, 201);

  // Uma linha antiga que aponte para o dentista de B não mostra o nome dele no painel de A.
  sqlite.prepare("UPDATE agendamentos SET dentista_id = ? WHERE identifier = ? AND tenant_id = ?")
    .run(doB.dentista, marcado.body.identifier, a.tenant);
  for (const rota of ["/api/owner/agendamentos", `/api/owner/agendamentos?data=${data}`, `/api/owner/resumo?data=${data}`]) {
    const r = await req("GET", rota, undefined, a.auth);
    assert.equal(r.status, 200);
    assert.ok(!JSON.stringify(r.body).includes("Dentista Secreto"), `nome do dentista de outro consultório vazou em ${rota}`);
  }
});

test("público: prontuário, alergias, observações e nome do paciente nunca saem pelas rotas abertas", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Privado");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const telefone = "(81) 98888-7777";
  const data = proximoDiaUtil();
  const primeira = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Maria Sigilo", telefone, procedimento_id: procedimento, dentista_id: dentista,
    data, hora: "09:00", termo_aceito: true, observacoes: "nota-privada-do-paciente",
  });
  assert.equal(primeira.status, 201, JSON.stringify(primeira.body));
  const paciente = sqlite.prepare("SELECT id FROM pacientes WHERE tenant_id = ? AND phone = '81988887777'").get(loja.tenant) as { id: number };
  // O dono registra alergia e prontuário no painel.
  assert.equal((await req("PUT", `/api/owner/pacientes/${paciente.id}`, {
    alergias: "alergia-a-penicilina", observacoes: "hipertensa-segredo",
  }, loja.auth)).status, 200);
  sqlite.prepare(
    `INSERT INTO prontuario (tenant_id, paciente_id, agendamento_id, procedimento_nome, dente_regiao, observacoes)
     VALUES (?, ?, 0, 'Canal', 'dente-36', 'necrose-pulpar-segredo')`,
  ).run(loja.tenant, paciente.id);

  const proibidos = [
    "alergia-a-penicilina", "hipertensa-segredo", "dente-36", "necrose-pulpar-segredo",
    "nota-privada-do-paciente", "observacoes", "alergias", "Maria Sigilo", "81988887777", "paciente_id", "total",
  ];
  const semVazamento = (onde: string, corpo: unknown) => {
    const texto = JSON.stringify(corpo);
    for (const p of proibidos) assert.ok(!texto.includes(p), `${onde} vazou ${p}`);
  };

  // Só o telefone não lista nada: precisa do código também.
  const soTelefone = await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&tenant=${loja.tenant}`);
  assert.equal(soTelefone.status, 400);
  assert.ok(!JSON.stringify(soTelefone.body).includes(primeira.body.identifier), "o telefone sozinho revelou o código");
  const outroCodigo = await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&codigo=AGD-999-ABCDEF&tenant=${loja.tenant}`);
  assert.deepEqual(outroCodigo.body.agendamentos, []);
  const meus = await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&codigo=${primeira.body.identifier}&tenant=${loja.tenant}`);
  assert.equal(meus.status, 200);
  assert.equal(meus.body.agendamentos.length, 1);
  assert.equal(meus.body.agendamentos[0].identifier, primeira.body.identifier);
  semVazamento("meus-agendamentos", meus.body);

  // Quem digita o telefone de outra pessoa não troca o nome dela nem vê o dela.
  const intruso = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Intruso", telefone, procedimento_id: procedimento, dentista_id: dentista,
    data, hora: "14:00", termo_aceito: true,
  });
  assert.equal(intruso.status, 201, JSON.stringify(intruso.body));
  semVazamento("agendamento público", intruso.body.booking);
  const nome = sqlite.prepare("SELECT name FROM pacientes WHERE id = ?").get(paciente.id) as { name: string };
  assert.equal(nome.name, "Maria Sigilo", "a agenda pública trocou o nome do paciente");

  // Conflito de horário não revela quem está marcado.
  const conflito = await req("POST", `/api/public/agendamentos/${intruso.body.identifier}/remarcar?tenant=${loja.tenant}`, {
    telefone, data, hora: "09:00",
  });
  assert.equal(conflito.status, 409);
  semVazamento("conflito", conflito.body);

  const remarcado = await req("POST", `/api/public/agendamentos/${primeira.body.identifier}/remarcar?tenant=${loja.tenant}`, {
    telefone, data, hora: "11:00",
  });
  assert.equal(remarcado.status, 200, JSON.stringify(remarcado.body));
  semVazamento("remarcar", remarcado.body);

  // Sem o código certo, o telefone sozinho não cancela; e o código sem o telefone também não.
  assert.equal((await req("POST", `/api/public/agendamentos/AGD-999-ABCDEF/cancelar?tenant=${loja.tenant}`, { telefone })).status, 404);
  assert.equal((await req("POST", `/api/public/agendamentos/${primeira.body.identifier}/cancelar?tenant=${loja.tenant}`, {
    telefone: "(81) 91111-2222",
  })).status, 404);

  // Nenhuma rota aberta conhecida mostra o prontuário.
  for (const rota of ["/api/public/loja", "/api/public/tenant", "/api/public/auth-config", "/api/public/dentistas", "/api/public/procedimentos"]) {
    semVazamento(rota, (await req("GET", `${rota}?tenant=${loja.tenant}`)).body);
  }
  assert.equal((await req("GET", `/api/owner/pacientes/${paciente.id}/prontuario`, undefined, { "x-facin-tenant": loja.tenant })).status, 401);
});

test("consentimento: só o paciente aceita, com data e versão; o painel nunca marca por ele", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Termo");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const base = { nome: "Paciente Termo", telefone: "(81) 94444-1000", procedimento_id: procedimento, dentista_id: dentista, data };
  // Termo desmarcado (ou ausente) não agenda pela agenda pública.
  assert.equal((await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, { ...base, hora: "08:00" })).status, 400);
  assert.equal((await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, { ...base, hora: "08:00", termo_aceito: false })).status, 400);
  assert.equal((await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, { ...base, hora: "08:00", termo_aceito: "sim" })).status, 400);

  const publico = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, { ...base, hora: "08:00", termo_aceito: true });
  assert.equal(publico.status, 201, JSON.stringify(publico.body));
  const p = sqlite.prepare("SELECT termo_aceito, termo_aceito_em, termo_versao FROM agendamentos WHERE identifier = ?")
    .get(publico.body.identifier) as { termo_aceito: number; termo_aceito_em: string; termo_versao: string };
  assert.equal(p.termo_aceito, 1);
  assert.match(p.termo_aceito_em, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.ok(p.termo_versao.length > 0);

  // O dono agenda pelo painel, mesmo mandando termo_aceito: true: fica sem consentimento.
  const painel = await req("POST", "/api/owner/agendamentos", { ...base, hora: "10:00", termo_aceito: true }, loja.auth);
  assert.equal(painel.status, 201, JSON.stringify(painel.body));
  const q = sqlite.prepare("SELECT termo_aceito, termo_aceito_em, termo_versao FROM agendamentos WHERE identifier = ?")
    .get(painel.body.identifier) as { termo_aceito: number; termo_aceito_em: string; termo_versao: string };
  assert.equal(q.termo_aceito, 0, "o painel gravou o termo como aceito em nome do paciente");
  assert.equal(q.termo_aceito_em, "");
  assert.equal(q.termo_versao, "");

  // A política diz quem é controlador e quem é operador, e dá o contato do titular.
  const politica = await req("GET", "/privacidade");
  assert.equal(politica.status, 200);
  assert.match(politica.texto, /Controlador/);
  assert.match(politica.texto, /consultório/);
  assert.match(politica.texto, /Operador/);
  assert.match(politica.texto, /facin/);
  assert.match(politica.texto, /titular/i);
  assert.match(politica.texto, /mailto:/);
});

test("titular: o dono exporta todos os dados de um paciente e exclui tudo; só com o token dele", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Titular");
  const outro = await criarConsultorio(req, "Consultório Vizinho");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const marcado = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Joana Titular", telefone: "(81) 93333-1000", procedimento_id: procedimento, dentista_id: dentista,
    data, hora: "08:00", termo_aceito: true, observacoes: "dor-ao-mastigar",
  });
  assert.equal(marcado.status, 201, JSON.stringify(marcado.body));
  const ag = sqlite.prepare("SELECT id, paciente_id FROM agendamentos WHERE identifier = ? AND tenant_id = ?")
    .get(marcado.body.identifier, loja.tenant) as { id: number; paciente_id: number };
  const pacienteId = ag.paciente_id;
  // Atendimento concluído gera prontuário.
  assert.equal((await req("PATCH", `/api/owner/agendamentos/${ag.id}/status`, { status: "confirmado" }, loja.auth)).status, 200);
  const concluido = await req("PATCH", `/api/owner/agendamentos/${ag.id}/status`, {
    status: "concluido", forma_pagamento: "pix", dente_regiao: "dente-11", observacoes_prontuario: "restauracao-classe-iv",
  }, loja.auth);
  assert.equal(concluido.status, 200, JSON.stringify(concluido.body));
  assert.equal((await req("PUT", `/api/owner/pacientes/${pacienteId}`, { alergias: "alergia-dipirona" }, loja.auth)).status, 200);
  const pacotes = await req("GET", `/api/owner/pacotes`, undefined, loja.auth);
  const pacoteId = pacotes.body.pacotes[0].id as number;
  assert.equal((await req("POST", `/api/owner/pacientes/${pacienteId}/pacote`, { pacote_id: pacoteId, forma_pagamento: "pix" }, loja.auth)).status, 201);
  assert.equal((await req("POST", "/api/mensagens", { titulo: "Aviso", mensagem: "Oi {nome}", paciente_id: pacienteId }, loja.auth)).status, 201);
  // Outro paciente do mesmo consultório, que não pode sair no arquivo nem ser apagado.
  const vizinho = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Pedro Vizinho", telefone: "(81) 93333-2000", procedimento_id: procedimento, dentista_id: dentista,
    data, hora: "10:00", termo_aceito: true,
  });
  assert.equal(vizinho.status, 201);

  // Sem token, ou com o token de outro consultório: nada.
  const rota = `/api/owner/pacientes/${pacienteId}/exportar`;
  assert.equal((await req("GET", rota, undefined, { "x-facin-tenant": loja.tenant })).status, 401);
  assert.equal((await req("GET", rota, undefined, outro.auth)).status, 404);
  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, undefined, { "x-facin-tenant": loja.tenant })).status, 401);
  assert.equal((await req("DELETE", `/api/owner/pacientes/${pacienteId}`, undefined, outro.auth)).status, 404);

  const exp = await req("GET", rota, undefined, loja.auth);
  assert.equal(exp.status, 200);
  assert.match(exp.headers.get("content-type") ?? "", /application\/json/);
  assert.match(exp.headers.get("content-disposition") ?? "", /attachment; filename="paciente-\d+\.json"/);
  assert.equal(exp.body.paciente.name, "Joana Titular");
  assert.equal(exp.body.paciente.alergias, "alergia-dipirona");
  assert.equal(exp.body.agendamentos.length, 1);
  assert.equal(exp.body.agendamentos[0].observacoes, "dor-ao-mastigar");
  assert.ok(exp.body.agendamentos[0].termo_aceito_em, "o consentimento não saiu no arquivo");
  assert.equal(exp.body.prontuario.length, 1);
  assert.equal(exp.body.prontuario[0].dente_regiao, "dente-11");
  assert.equal(exp.body.prontuario[0].observacoes, "restauracao-classe-iv");
  assert.equal(exp.body.pacotes.length, 1);
  assert.equal(exp.body.mensagens.length, 1);
  assert.equal(exp.body.controlador, "Consultório Titular");
  assert.ok(!exp.texto.includes("Pedro Vizinho"), "o arquivo trouxe outro paciente");

  const del = await req("DELETE", `/api/owner/pacientes/${pacienteId}`, undefined, loja.auth);
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const conta = (sql: string) => (sqlite.prepare(sql).get(loja.tenant, pacienteId) as { n: number }).n;
  assert.equal(conta("SELECT COUNT(*) as n FROM pacientes WHERE tenant_id = ? AND id = ?"), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM agendamentos WHERE tenant_id = ? AND paciente_id = ?"), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM prontuario WHERE tenant_id = ? AND paciente_id = ?"), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM pacotes_pacientes WHERE tenant_id = ? AND paciente_id = ?"), 0);
  assert.equal(conta("SELECT COUNT(*) as n FROM mensagem_envios WHERE tenant_id = ? AND paciente_id = ?"), 0);
  assert.equal(
    (sqlite.prepare("SELECT COUNT(*) as n FROM lembretes_fila WHERE agendamento_id = ?").get(ag.id) as { n: number }).n, 0,
  );
  // O vizinho continua lá.
  assert.equal(
    (sqlite.prepare("SELECT COUNT(*) as n FROM pacientes WHERE tenant_id = ? AND phone = '81933332000'").get(loja.tenant) as { n: number }).n, 1,
  );
  assert.equal((await req("GET", rota, undefined, loja.auth)).status, 404);
});

test("pix: consultório cadastrado nunca usa o Pix do Worker; usa o dele", async () => {
  const { req } = setup({ FACIN_PIX_CHAVE: "123e4567-e89b-12d3-a456-426614174000", FACIN_PIX_NOME: "FACIN", FACIN_PIX_CIDADE: "RECIFE", FACIN_SHOP_NAME: "Odontologia Piloto" });
  const loja = await criarConsultorio(req, "Consultório Pix");
  assert.equal((await req("PUT", "/api/settings", { sinal_tipo: "fixo", sinal_valor: 10 }, loja.auth)).status, 200);
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const agendar = (hora: string, telefone: string) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Paciente Pix", telefone, procedimento_id: procedimento, dentista_id: dentista,
    data: proximoDiaUtil(), hora, termo_aceito: true,
  });
  const semPix = await agendar("08:00", "(81) 97777-0001");
  assert.equal(semPix.status, 201, JSON.stringify(semPix.body));
  assert.ok(semPix.body.sinal_valor > 0);
  assert.equal(semPix.body.pix_payload, "", "não pode cair no Pix do Worker");
  const vitrine = await req("GET", `/api/public/loja?tenant=${loja.tenant}`);
  assert.equal(vitrine.body.pix.configurado, false);
  assert.equal(vitrine.body.nome, "Consultório Pix", "o nome do Worker apareceu na vitrine de outro consultório");

  assert.equal((await req("PUT", "/api/settings", { pix_chave: "chave errada" }, loja.auth)).status, 400);
  const salvo = await req("PUT", "/api/settings", { pix_chave: "dono@consultoriopix.com", pix_nome: "Consultorio Pix", pix_cidade: "RECIFE" }, loja.auth);
  assert.equal(salvo.status, 200, JSON.stringify(salvo.body));
  const comPix = await agendar("10:00", "(81) 97777-0002");
  assert.equal(comPix.status, 201);
  assert.ok(String(comPix.body.pix_payload).includes("dono@consultoriopix.com"));
  assert.ok(!String(comPix.body.pix_payload).includes("123e4567"));
  assert.equal((await req("GET", `/api/public/loja?tenant=${loja.tenant}`)).body.pix.configurado, true);
});

test("identificador: agendamentos ao mesmo tempo não repetem o AGD-N nem dão erro", async () => {
  const { req } = setup();
  const a = await criarConsultorio(req, "Consultório Um");
  const b = await criarConsultorio(req, "Consultório Dois");
  const doA = await primeiros(req, a.tenant);
  const doB = await primeiros(req, b.tenant);
  const data = proximoDiaUtil();
  const horas = ["08:00", "09:00", "10:00", "11:00", "13:00", "14:00"];
  const pedidos = horas.flatMap((hora, i) => [a, b].map((loja, j) => {
    const ids = loja === a ? doA : doB;
    return req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: `Paciente ${i}${j}`, telefone: `(81) 96666-00${i}${j}`, procedimento_id: ids.procedimento,
      dentista_id: ids.dentista, data, hora, termo_aceito: true,
    });
  }));
  const respostas = await Promise.all(pedidos);
  for (const r of respostas) assert.equal(r.status, 201, JSON.stringify(r.body));
  const ids = respostas.map((r) => r.body.identifier as string);
  assert.equal(new Set(ids).size, ids.length, `identificadores repetidos: ${ids.join(", ")}`);
});

test("plano: o dono não marca o pago; só o suporte com o segredo", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const loja = await criarConsultorio(req, "Consultório Plano");
  for (const metodo of ["POST", "PUT", "PATCH"]) {
    const dono = await req(metodo, "/api/owner/plano", { plano: "pago" }, loja.auth);
    assert.equal(dono.status, 403);
  }
  assert.equal((await req("GET", "/api/owner/plano", undefined, loja.auth)).body.plano, "gratis");
  const peloDono = await req("POST", "/api/suporte/plano", { tenant: loja.tenant, plano: "pago" }, loja.auth);
  assert.equal(peloDono.status, 403);
  const suporte = await req("POST", "/api/suporte/plano", { tenant: loja.tenant, plano: "pago" }, { "x-facin-suporte": SUPORTE });
  assert.equal(suporte.status, 200);
  assert.equal((await req("GET", "/api/owner/plano", undefined, loja.auth)).body.plano, "pago");
});

test("endereço: troca uma vez só, leva TUDO (inclusive prontuário) e não troca no plano pago", async () => {
  // A lista de tabelas movidas cobre toda tabela do schema que tem tenant_id.
  const schema = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "schema.sql"), "utf-8");
  const comTenant = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([^;]*?)\n\);/g)]
    .filter((m) => /\btenant_id\b/.test(m[2]) && m[1] !== "tenants")
    .map((m) => m[1]);
  assert.ok(comTenant.includes("prontuario"));
  for (const tabela of comTenant) assert.ok(TABELAS_DO_TENANT.includes(tabela), `a troca de endereço esquece ${tabela}`);

  const { req, sqlite } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const loja = await criarConsultorio(req, "Consultório Endereço");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Paciente", telefone: "(81) 95555-0000", procedimento_id: procedimento, dentista_id: dentista,
    data: proximoDiaUtil(), hora: "08:00", termo_aceito: true,
  });
  assert.equal(r.status, 201);
  const ag = sqlite.prepare("SELECT id, paciente_id FROM agendamentos WHERE identifier = ?").get(r.body.identifier) as { id: number; paciente_id: number };
  sqlite.prepare("INSERT INTO prontuario (tenant_id, paciente_id, agendamento_id, observacoes) VALUES (?, ?, ?, 'registro-clinico')")
    .run(loja.tenant, ag.paciente_id, ag.id);
  sqlite.prepare("INSERT INTO uso_mensal (tenant_id, mes, agendamento_id, concluido_em) VALUES (?, '2026-12', ?, '2026-12-01')").run(loja.tenant, ag.id);
  // A linha solta de plano de um slug sem dono (ex.: gravada pelo suporte)
  // não quebra a troca nem passa o plano para o consultório.
  sqlite.prepare("INSERT INTO tenant_plano (tenant_id, plano) VALUES ('endereco-novo', 'pago')").run();
  // Configurações de um slug sem `tenants` são de um consultório que existe: 409, nada apagado.
  sqlite.prepare("INSERT INTO configuracoes (tenant_id, nome) VALUES ('endereco-ocupado', 'Consultório antigo')").run();
  const ocupado = await req("POST", "/api/auth/slug", { slug: "endereco-ocupado" }, loja.auth);
  assert.equal(ocupado.status, 409);
  assert.equal((sqlite.prepare("SELECT nome FROM configuracoes WHERE tenant_id = 'endereco-ocupado'").get() as { nome: string }).nome, "Consultório antigo");

  assert.equal((await req("POST", "/api/auth/slug", { slug: "endereco-novo" }, { "x-facin-tenant": loja.tenant })).status, 401);
  const troca = await req("POST", "/api/auth/slug", { slug: "endereco-novo" }, loja.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  for (const tabela of TABELAS_DO_TENANT) {
    const velho = sqlite.prepare(`SELECT COUNT(*) as n FROM ${tabela} WHERE tenant_id = ?`).get(loja.tenant) as { n: number };
    assert.equal(velho.n, 0, `${tabela} ficou no endereço antigo`);
  }
  const pront = sqlite.prepare("SELECT observacoes FROM prontuario WHERE tenant_id = 'endereco-novo'").get() as { observacoes: string };
  assert.equal(pront.observacoes, "registro-clinico");
  assert.equal((sqlite.prepare("SELECT COUNT(*) as n FROM uso_mensal WHERE tenant_id = 'endereco-novo'").get() as { n: number }).n, 1);
  const plano = sqlite.prepare("SELECT plano FROM tenant_plano WHERE tenant_id = 'endereco-novo'").get() as { plano: string } | undefined;
  assert.notEqual(plano?.plano, "pago", "o consultório herdou um plano pago solto do endereço novo");
  const cfg = sqlite.prepare("SELECT nome FROM configuracoes WHERE tenant_id = 'endereco-novo'").get() as { nome: string };
  assert.equal(cfg.nome, "Consultório Endereço");
  const novoAuth = { authorization: `Bearer ${troca.body.token}`, "x-facin-tenant": "endereco-novo" };
  const prontNovo = await req("GET", `/api/owner/pacientes/${ag.paciente_id}/prontuario`, undefined, novoAuth);
  assert.equal(prontNovo.status, 200);
  assert.equal(prontNovo.body.prontuario.length, 1);
  assert.equal((await req("POST", "/api/auth/slug", { slug: "outro-endereco" }, novoAuth)).status, 403);

  const paga = await criarConsultorio(req, "Consultório Pago");
  assert.equal((await req("POST", "/api/suporte/plano", { tenant: paga.tenant, plano: "pago" }, { "x-facin-suporte": SUPORTE })).status, 200);
  assert.equal((await req("POST", "/api/auth/slug", { slug: "pago-novo" }, paga.auth)).status, 403);

  // Tenant sem linha em `tenants` (o piloto) não troca o endereço.
  sqlite.prepare("INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES ('default', '', 'segredo-piloto-de-teste')").run();
  const { signOwnerToken } = await import("./core/cripto.ts");
  const piloto = await req("POST", "/api/auth/slug", { slug: "piloto-novo" }, {
    authorization: `Bearer ${await signOwnerToken("segredo-piloto-de-teste", "default")}`,
  });
  assert.equal(piloto.status, 403);
});

/* ---------- Rodada 2 (revisão independente) ---------- */

/** Consultório antigo criado só pelo PIN: owner_auth, pacientes e prontuário, sem linha em `tenants`. */
function consultorioOrfao(sqlite: ReturnType<typeof setup>["sqlite"], slug: string) {
  sqlite.prepare("INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, 'hash-antigo', 'segredo-do-orfao')").run(slug);
  const p = sqlite.prepare("INSERT INTO pacientes (tenant_id, numero, name, phone) VALUES (?, 1, 'Paciente Antigo', '81990001111')").run(slug);
  sqlite.prepare("INSERT INTO prontuario (tenant_id, paciente_id, agendamento_id, observacoes) VALUES (?, ?, 0, 'prontuario-antigo')")
    .run(slug, Number(p.lastInsertRowid));
}

function dadosDoOrfao(sqlite: ReturnType<typeof setup>["sqlite"], slug: string) {
  const n = (t: string) => (sqlite.prepare(`SELECT COUNT(*) as n FROM ${t} WHERE tenant_id = ?`).get(slug) as { n: number }).n;
  const auth = sqlite.prepare("SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?").get(slug) as { jwt_secret: string } | undefined;
  return { pacientes: n("pacientes"), prontuario: n("prontuario"), segredo: auth?.jwt_secret ?? "" };
}

test("B1: troca de endereço para o slug de um consultório antigo sem `tenants` dá 409 e não apaga nada", async () => {
  const { req, sqlite } = setup();
  consultorioOrfao(sqlite, "sorriso-antigo");
  const atacante = await criarConsultorio(req, "Consultório Novo");
  const r = await req("POST", "/api/auth/slug", { slug: "sorriso-antigo" }, atacante.auth);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  assert.deepEqual(dadosDoOrfao(sqlite, "sorriso-antigo"), { pacientes: 1, prontuario: 1, segredo: "segredo-do-orfao" });
  // Só com uma linha de qualquer tabela do tenant (ex.: um agendamento) também está em uso.
  sqlite.prepare("INSERT INTO agendamentos (tenant_id, identifier) VALUES ('so-agenda', 'AGD-9000')").run();
  assert.equal((await req("POST", "/api/auth/slug", { slug: "so-agenda" }, atacante.auth)).status, 409);
  assert.equal((sqlite.prepare("SELECT COUNT(*) as n FROM agendamentos WHERE tenant_id = 'so-agenda'").get() as { n: number }).n, 1);
});

test("B1: cadastro (e-mail e Google) com o nome de um consultório antigo não entra nele", async (t) => {
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: "cliente.apps.googleusercontent.com" });
  consultorioOrfao(sqlite, "sorriso-antigo");
  const r = await req("POST", "/api/auth/cadastro", {
    email: "novo@x.com", senha: "senha123", nome_consultorio: "Sorriso Antigo",
  }, { "cf-connecting-ip": "198.51.100.200" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.notEqual(r.body.tenant, "sorriso-antigo");
  const dentro = await req("GET", "/api/owner/pacientes", undefined, {
    authorization: `Bearer ${r.body.token}`, "x-facin-tenant": "sorriso-antigo",
  });
  assert.equal(dentro.status, 401, "o cadastro novo entrou no consultório antigo");

  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    aud: "cliente.apps.googleusercontent.com", iss: "accounts.google.com", email_verified: "true",
    exp: String(Math.floor(Date.now() / 1000) + 600), email: "google@x.com", sub: "sub-novo", name: "Sorriso Antigo",
  }), { status: 200 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const g = await req("POST", "/api/auth/google", { id_token: "token-google" }, { "cf-connecting-ip": "198.51.100.201" });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  assert.notEqual(g.body.tenant, "sorriso-antigo");
  assert.deepEqual(dadosDoOrfao(sqlite, "sorriso-antigo"), { pacientes: 1, prontuario: 1, segredo: "segredo-do-orfao" });
  // Conta nova no thelinkpays com id aleatório, não o slug.
  const conta = sqlite.prepare("SELECT conta_id FROM tenants WHERE tenant_id = ?").get(r.body.tenant) as { conta_id: string };
  assert.match(conta.conta_id, /^[0-9a-f-]{36}$/);
});

test("google: e-mail com conta de senha não entra nem liga (409); conta sem senha (Access antigo) liga", async (t) => {
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: "cliente.apps.googleusercontent.com" });
  let email = "";
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    aud: "cliente.apps.googleusercontent.com", iss: "accounts.google.com", email_verified: "true",
    exp: String(Math.floor(Date.now() / 1000) + 600), email, sub: `sub-${email}`,
  }), { status: 200 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  // O atacante cadastrou o e-mail da dentista com a senha dele.
  const preCadastro = await criarConsultorio(req, "Consultório Armadilha");
  email = preCadastro.email;
  const r = await req("POST", "/api/auth/google", { id_token: "token" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  const conta = sqlite.prepare("SELECT google_sub FROM tenant_contas WHERE email = ?").get(email) as { google_sub: string };
  assert.equal(conta.google_sub, "");
  // Conta criada pelo Cloudflare Access (sem senha e sem Google): o Google liga e entra.
  sqlite.prepare("INSERT INTO tenants (tenant_id, nome) VALUES ('via-access', 'Access')").run();
  sqlite.prepare("INSERT INTO tenant_contas (tenant_id, email, senha_hash, google_sub) VALUES ('via-access', 'access@x.com', '', '')").run();
  email = "access@x.com";
  const ok = await req("POST", "/api/auth/google", { id_token: "token" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.tenant, "via-access");
  assert.equal((sqlite.prepare("SELECT google_sub FROM tenant_contas WHERE email = 'access@x.com'").get() as { google_sub: string }).google_sub, "sub-access@x.com");
});

test("limite: 30 PINs errados em paralelo, no máximo 5 passam do limite", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  assert.equal((await req("POST", "/api/owner/setup", { pin: "246800" }, { "x-facin-suporte": SUPORTE })).status, 200);
  const respostas = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    req("POST", "/api/owner/login", { pin: "111111" }, { "cf-connecting-ip": `203.0.113.${100 + i}` })));
  const naoBloqueados = respostas.filter((r) => r.status !== 429).length;
  assert.ok(naoBloqueados <= 5, `${naoBloqueados} tentativas passaram`);
});

test("público: consultório que não existe dá 404 e não grava nada", async () => {
  const { req, sqlite } = setup();
  const contar = () => (sqlite.prepare(
    "SELECT (SELECT COUNT(*) FROM pacientes WHERE tenant_id = 'nao-existe') + (SELECT COUNT(*) FROM agendamentos WHERE tenant_id = 'nao-existe') + (SELECT COUNT(*) FROM tenant_plano WHERE tenant_id = 'nao-existe') as n",
  ).get() as { n: number }).n;
  for (const rota of ["/api/public/loja", "/api/public/procedimentos", "/api/public/disponibilidade?procedimento_id=1&data=2030-01-07"]) {
    const sep = rota.includes("?") ? "&" : "?";
    assert.equal((await req("GET", `${rota}${sep}tenant=nao-existe`)).status, 404, rota);
  }
  const r = await req("POST", "/api/public/agendamentos?tenant=nao-existe", {
    nome: "X Y", telefone: "(81) 91234-5678", procedimento_id: 1, dentista_id: 1, data: proximoDiaUtil(), hora: "09:00", termo_aceito: true,
  });
  assert.equal(r.status, 404);
  assert.equal(contar(), 0);
});

/** Dias úteis distintos a partir de depois de amanhã. */
function diasUteis(n: number): string[] {
  const dias: string[] = [];
  for (let d = 2; dias.length < n; d++) {
    const dia = proximoDiaUtil(d);
    if (!dias.includes(dia)) dias.push(dia);
  }
  return dias;
}

test("público: agendar tem limite por IP e consultório (só pedido válido conta); consultar, cancelar e remarcar por IP e consultório", async () => {
  const { req } = setup();
  const loja = await criarConsultorio(req, "Consultório Limite");
  const outraLoja = await criarConsultorio(req, "Consultório Vizinho");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const dias = diasUteis(5);
  const ip = { "cf-connecting-ip": "192.0.2.77" };
  // Erro de formulário não conta (antes 11 pedidos inválidos bloqueavam 1 h).
  for (let i = 0; i < 40; i++) {
    const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: "Paciente Distraído", telefone: "(81) 91234-0000", procedimento_id: procedimento,
      dentista_id: dentista, data: dias[0], hora: "08:00", termo_aceito: false,
    }, ip);
    assert.equal(r.status, 400);
  }
  const status: number[] = [];
  for (let i = 0; i < 31; i++) {
    const hora = `${String(8 + (i % 8)).padStart(2, "0")}:00`;
    const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: "Paciente Spam", telefone: `(81) 9${String(1000000 + i).padStart(8, "0")}`, procedimento_id: procedimento,
      dentista_id: dentista, data: dias[Math.floor(i / 8)], hora, termo_aceito: true,
    }, ip);
    status.push(r.status);
  }
  assert.deepEqual(status.slice(0, 30).filter((s) => s !== 201), [], JSON.stringify(status));
  assert.equal(status[30], 429);
  // Outro IP agenda normalmente: não há teto que trave o consultório de fora.
  const outro = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Paciente Real", telefone: "(81) 98765-4321", procedimento_id: procedimento, dentista_id: dentista,
    data: dias[4], hora: "14:00", termo_aceito: true,
  }, { "cf-connecting-ip": "192.0.2.78" });
  assert.equal(outro.status, 201, JSON.stringify(outro.body));
  // O mesmo IP agenda em outro consultório (a chave é por consultório).
  const doVizinho = await primeiros(req, outraLoja.tenant);
  const vizinho = await req("POST", `/api/public/agendamentos?tenant=${outraLoja.tenant}`, {
    nome: "Paciente Vizinho", telefone: "(81) 98765-1111", procedimento_id: doVizinho.procedimento, dentista_id: doVizinho.dentista,
    data: dias[0], hora: "09:00", termo_aceito: true,
  }, ip);
  assert.equal(vizinho.status, 201, JSON.stringify(vizinho.body));

  const consulta: number[] = [];
  for (let i = 0; i < 21; i++) {
    consulta.push((await req("POST", `/api/public/agendamentos/AGD-${500 + i}-ABCDEF/cancelar?tenant=${loja.tenant}`, {
      telefone: "(81) 98765-4321",
    }, { "cf-connecting-ip": "192.0.2.90" })).status);
  }
  assert.equal(consulta[19], 404);
  assert.equal(consulta[20], 429);
  assert.equal((await req("GET", `/api/public/meus-agendamentos?telefone=81987654321&codigo=${outro.body.identifier}&tenant=${loja.tenant}`, undefined, { "cf-connecting-ip": "192.0.2.90" })).status, 429);
  // Bloqueado num consultório, o mesmo IP consulta em outro.
  assert.equal((await req("GET", `/api/public/meus-agendamentos?telefone=81987651111&codigo=${vizinho.body.identifier}&tenant=${outraLoja.tenant}`, undefined, { "cf-connecting-ip": "192.0.2.90" })).status, 200);
});

test("público: o telefone de um paciente não gasta o pacote dele, não assina o termo por ele nem escreve no prontuário", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Pacote");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const telefone = "(81) 93333-2222";
  // O paciente é cadastrado no painel e compra um pacote.
  const cad = await req("POST", "/api/owner/pacientes", { name: "Vítima Pacote", phone: telefone }, loja.auth);
  assert.ok(cad.status === 200 || cad.status === 201, JSON.stringify(cad.body));
  const pacienteId = (sqlite.prepare("SELECT id FROM pacientes WHERE tenant_id = ? AND name = 'Vítima Pacote'").get(loja.tenant) as { id: number }).id;
  const pacoteId = (sqlite.prepare("SELECT id FROM pacotes WHERE tenant_id = ? LIMIT 1").get(loja.tenant) as { id: number }).id;
  assert.equal((await req("POST", `/api/owner/pacientes/${pacienteId}/pacote`, { pacote_id: pacoteId, forma_pagamento: "pix" }, loja.auth)).status, 201);
  const creditos = () => (sqlite.prepare("SELECT SUM(creditos_restantes) as n FROM pacotes_pacientes WHERE paciente_id = ?").get(pacienteId) as { n: number }).n;
  const antes = creditos();

  const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Intruso", telefone, procedimento_id: procedimento, dentista_id: dentista, data, hora: "09:00",
    termo_aceito: true, observacoes: "texto-do-intruso",
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.credito_origem, "avulso");
  assert.equal(creditos(), antes, "a agenda pública gastou o pacote do paciente");
  const linha = sqlite.prepare("SELECT id, termo_aceito, termo_aceito_em, pacote_paciente_id FROM agendamentos WHERE identifier = ?").get(r.body.identifier) as Record<string, unknown>;
  assert.equal(linha.termo_aceito, 0, "o termo foi gravado em nome do paciente já cadastrado");
  assert.equal(linha.termo_aceito_em, "");
  // O dono confirma e conclui sem escrever observação: o texto do intruso não vai ao prontuário.
  assert.equal((await req("PATCH", `/api/owner/agendamentos/${linha.id}/status`, { status: "confirmado" }, loja.auth)).status, 200);
  const fim = await req("PATCH", `/api/owner/agendamentos/${linha.id}/status`, { status: "concluido", forma_pagamento: "pix" }, loja.auth);
  assert.equal(fim.status, 200, JSON.stringify(fim.body));
  const pront = sqlite.prepare("SELECT observacoes FROM prontuario WHERE agendamento_id = ?").get(linha.id) as { observacoes: string };
  assert.equal(pront.observacoes, "");
});

test("pacote: o cancelamento devolve o crédito ao pacote que pagou, não ao mais recente", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Estorno");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  await req("POST", "/api/owner/pacientes", { name: "Paciente Estorno", phone: "(81) 92222-1111" }, loja.auth);
  const pacienteId = (sqlite.prepare("SELECT id FROM pacientes WHERE tenant_id = ? AND name = 'Paciente Estorno'").get(loja.tenant) as { id: number }).id;
  const pacoteId = (sqlite.prepare("SELECT id FROM pacotes WHERE tenant_id = ? LIMIT 1").get(loja.tenant) as { id: number }).id;
  assert.equal((await req("POST", `/api/owner/pacientes/${pacienteId}/pacote`, { pacote_id: pacoteId, forma_pagamento: "pix" }, loja.auth)).status, 201);
  const ag = await req("POST", "/api/owner/agendamentos", {
    nome: "Paciente Estorno", telefone: "(81) 92222-1111", procedimento_id: procedimento, dentista_id: dentista, data: proximoDiaUtil(), hora: "10:00",
  }, loja.auth);
  assert.equal(ag.status, 201, JSON.stringify(ag.body));
  // Um pacote comprado depois.
  assert.equal((await req("POST", `/api/owner/pacientes/${pacienteId}/pacote`, { pacote_id: pacoteId, forma_pagamento: "pix" }, loja.auth)).status, 201);
  const pacotes = sqlite.prepare("SELECT id, creditos_restantes FROM pacotes_pacientes WHERE paciente_id = ? ORDER BY id").all(pacienteId) as Array<{ id: number; creditos_restantes: number }>;
  const id = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(ag.body.identifier) as { id: number }).id;
  assert.equal((await req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "cancelado" }, loja.auth)).status, 200);
  const depois = sqlite.prepare("SELECT id, creditos_restantes FROM pacotes_pacientes WHERE paciente_id = ? ORDER BY id").all(pacienteId) as Array<{ id: number; creditos_restantes: number }>;
  assert.equal(depois[0].creditos_restantes, pacotes[0].creditos_restantes + 1);
  assert.equal(depois[1].creditos_restantes, pacotes[1].creditos_restantes);
});

test("agenda: dois pedidos ao mesmo tempo para o mesmo horário e dentista, só um entra", async () => {
  const { req } = setup();
  const loja = await criarConsultorio(req, "Consultório Corrida");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const rs = await Promise.all([1, 2].map((i) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: `Paciente ${i}`, telefone: `(81) 9000${i}-000${i}`, procedimento_id: procedimento, dentista_id: dentista,
    data, hora: "09:00", termo_aceito: true,
  }, { "cf-connecting-ip": `192.0.2.${i}` })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 400], JSON.stringify(rs.map((r) => r.body)));
});

test("fuso: horário da agenda é hora de Brasília, mesmo com o Worker em UTC", async () => {
  const { isPastDateTime } = await import("./lib/create-booking.ts");
  const { hojeLocal } = await import("./lib/fuso.ts");
  // 12:30 UTC = 09:30 em Brasília: 10:00 ainda não passou; 09:00 já.
  const agora = new Date(Date.UTC(2026, 11, 28, 12, 30));
  assert.equal(isPastDateTime("2026-12-28", "10:00", agora), false);
  assert.equal(isPastDateTime("2026-12-28", "09:00", agora), true);
  // 01:00 UTC do dia 29 ainda é dia 28 em Brasília.
  assert.equal(hojeLocal(new Date(Date.UTC(2026, 11, 29, 1, 0))), "2026-12-28");
});

test("endereço: a conta no thelinkpays não muda na troca de endereço", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Conta");
  const antes = (sqlite.prepare("SELECT conta_id FROM tenants WHERE tenant_id = ?").get(loja.tenant) as { conta_id: string }).conta_id;
  const troca = await req("POST", "/api/auth/slug", { slug: "conta-nova" }, loja.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  const depois = (sqlite.prepare("SELECT conta_id FROM tenants WHERE tenant_id = 'conta-nova'").get() as { conta_id: string }).conta_id;
  assert.equal(depois, antes);
  // Quem cadastra o endereço antigo ganha outra conta.
  const r = await req("POST", "/api/auth/cadastro", { email: "x@conta.com", senha: "senha123", nome_consultorio: "Consultório Conta" }, { "cf-connecting-ip": "198.51.100.250" });
  assert.equal(r.status, 201);
  const nova = (sqlite.prepare("SELECT conta_id FROM tenants WHERE tenant_id = ?").get(r.body.tenant) as { conta_id: string }).conta_id;
  assert.notEqual(nova, antes);
});

test("migração 005 sobre o schema antigo cria a linha em `tenants` dos consultórios só com PIN", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const aqui = dirname(fileURLToPath(import.meta.url));
  const db = new DatabaseSync(":memory:");
  // Schema antigo: tenants sem as colunas novas.
  db.exec(readFileSync(join(aqui, "schema.sql"), "utf-8")
    .replace(/  -- Troca de endereço[^\n]*\n  slug_trocado_em[^\n]*\n/, "")
    .replace(/  -- Conta no thelinkpays[^\n]*\n(?:  --[^\n]*\n)*  conta_id[^\n]*\n/, "")
    .replace(/  -- Pacote \(pacotes_pacientes.id\)[^\n]*\n(?:  --[^\n]*\n)*  pacote_paciente_id[^\n]*\n/, "")
    .replace(/  pix_chave[^\n]*\n  pix_nome[^\n]*\n  pix_cidade[^\n]*\n/, "")
    .replace(/  termo_aceito_em[^\n]*\n  termo_versao[^\n]*\n/, "")
    .replace(/CREATE TABLE IF NOT EXISTS tentativas_login \([^;]*\);/, "")
    .replace(/CREATE UNIQUE INDEX IF NOT EXISTS idx_agendamentos_horario_unico[^;]*;/, ""));
  db.exec("INSERT INTO tenants (tenant_id, nome) VALUES ('com-linha', 'A')");
  db.exec("INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES ('com-linha', '', 's1'), ('so-pin', 'h', 's2'), ('default', 'h', 's3')");
  db.exec(readFileSync(join(aqui, "migrations", "005-seguranca.sql"), "utf-8"));
  const linhas = db.prepare("SELECT tenant_id, conta_id FROM tenants ORDER BY tenant_id").all();
  assert.deepEqual(linhas.map((l) => ({ ...l })), [
    { tenant_id: "com-linha", conta_id: "com-linha" },
    { tenant_id: "so-pin", conta_id: "so-pin" },
  ]);
});

test("pacote: o dono aplica o crédito no agendamento que veio da agenda pública", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Aplica");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const telefone = "(81) 94321-0000";
  await req("POST", "/api/owner/pacientes", { name: "Paciente Aplica", phone: telefone }, loja.auth);
  const pacienteId = (sqlite.prepare("SELECT id FROM pacientes WHERE tenant_id = ? AND name = 'Paciente Aplica'").get(loja.tenant) as { id: number }).id;
  const pacoteId = (sqlite.prepare("SELECT id FROM pacotes WHERE tenant_id = ? LIMIT 1").get(loja.tenant) as { id: number }).id;
  await req("POST", `/api/owner/pacientes/${pacienteId}/pacote`, { pacote_id: pacoteId, forma_pagamento: "pix" }, loja.auth);
  const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Paciente Aplica", telefone, procedimento_id: procedimento, dentista_id: dentista, data: proximoDiaUtil(), hora: "11:00", termo_aceito: true,
  });
  assert.equal(r.status, 201);
  const id = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(r.body.identifier) as { id: number }).id;
  const outra = await criarConsultorio(req, "Consultório Outro");
  assert.equal((await req("POST", `/api/owner/agendamentos/${id}/usar-pacote`, undefined, outra.auth)).status, 404);
  assert.equal((await req("POST", `/api/owner/agendamentos/${id}/usar-pacote`, undefined, loja.auth)).status, 200);
  const linha = sqlite.prepare("SELECT credito_origem, total, pacote_paciente_id FROM agendamentos WHERE id = ?").get(id) as Record<string, unknown>;
  assert.equal(linha.credito_origem, "pacote");
  assert.equal(linha.total, 0);
  assert.ok(Number(linha.pacote_paciente_id) > 0);
  assert.equal((await req("POST", `/api/owner/agendamentos/${id}/usar-pacote`, undefined, loja.auth)).status, 400);
});

test("cadastros: valor negativo é recusado e id de outro consultório dá 404", async () => {
  const { req, sqlite } = setup();
  const a = await criarConsultorio(req, "Consultório CRUD A");
  const b = await criarConsultorio(req, "Consultório CRUD B");
  assert.equal((await req("POST", "/api/owner/procedimentos", { name: "Grátis?", duration: 30, price: -50 }, a.auth)).status, 400);
  assert.equal((await req("POST", "/api/owner/dentistas", { name: "Dra. X", comissao_percent: 150 }, a.auth)).status, 400);
  const procB = (sqlite.prepare("SELECT id FROM procedimentos WHERE tenant_id = ? LIMIT 1").get(b.tenant) as { id: number }).id;
  assert.equal((await req("PUT", `/api/owner/procedimentos/${procB}`, { name: "Trocado" }, a.auth)).status, 404);
  assert.equal((await req("DELETE", `/api/owner/procedimentos/${procB}`, undefined, a.auth)).status, 404);
  const pacB = (sqlite.prepare("SELECT id FROM pacientes WHERE tenant_id = ? LIMIT 1").get(b.tenant) as { id: number } | undefined);
  if (pacB) assert.equal((await req("PUT", `/api/owner/pacientes/${pacB.id}`, { name: "Trocado" }, a.auth)).status, 404);
  assert.equal((sqlite.prepare("SELECT COUNT(*) as n FROM procedimentos WHERE id = ? AND name = 'Trocado'").get(procB) as { n: number }).n, 0);
});

/* ---------- Rodada 3 (segunda revisão independente) ---------- */

test("google: id plantado na conta de outra pessoa não entra com o Google do atacante (409)", async (t) => {
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: "cliente.apps.googleusercontent.com" });
  const vitima = await criarConsultorio(req, "Consultório Vítima Google");
  // O código antigo gravava o sub de um token sem assinatura em qualquer conta.
  sqlite.prepare("UPDATE tenant_contas SET google_sub = 'sub-do-atacante' WHERE email = ?").run(vitima.email);
  const original = globalThis.fetch;
  let email = "atacante@gmail.com";
  globalThis.fetch = (async () => new Response(JSON.stringify({
    aud: "cliente.apps.googleusercontent.com", iss: "accounts.google.com", email_verified: "true",
    exp: String(Math.floor(Date.now() / 1000) + 600), email, sub: "sub-do-atacante",
  }), { status: 200 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const r = await req("POST", "/api/auth/google", { id_token: "token-verdadeiro-do-atacante" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  // O dono de verdade (mesmo e-mail, sub dele gravado) entra.
  sqlite.prepare("UPDATE tenant_contas SET google_sub = 'sub-do-dono' WHERE email = ?").run(vitima.email);
  email = vitima.email.toUpperCase();
  globalThis.fetch = (async () => new Response(JSON.stringify({
    aud: "cliente.apps.googleusercontent.com", iss: "accounts.google.com", email_verified: "true",
    exp: String(Math.floor(Date.now() / 1000) + 600), email, sub: "sub-do-dono",
  }), { status: 200 })) as typeof fetch;
  const dono = await req("POST", "/api/auth/google", { id_token: "token-do-dono" });
  assert.equal(dono.status, 200, JSON.stringify(dono.body));
  assert.equal(dono.body.tenant, vitima.tenant);
});

test("código: com o telefone e o próprio código, adivinhar o do vizinho não funciona; código antigo só pelo consultório", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Código");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const data = proximoDiaUtil();
  const telefoneVitima = "(81) 97777-1111";
  const vitima = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Vítima", telefone: telefoneVitima, procedimento_id: procedimento, dentista_id: dentista, data, hora: "08:00", termo_aceito: true,
  });
  const meu = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Atacante", telefone: "(81) 97777-2222", procedimento_id: procedimento, dentista_id: dentista, data, hora: "09:00", termo_aceito: true,
  });
  assert.equal(vitima.status, 201);
  assert.equal(meu.status, 201);
  const [prefixo, numero, sufixo] = String(meu.body.identifier).split("-");
  assert.match(sufixo, /^[A-HJ-NP-Z2-9]{6}$/);
  const vizinho = `${prefixo}-${Number(numero) - 1}`;
  // Número anterior com o meu sufixo, e o formato antigo (só o número).
  for (const palpite of [`${vizinho}-${sufixo}`, vizinho]) {
    const ver = await req("GET", `/api/public/meus-agendamentos?telefone=${encodeURIComponent(telefoneVitima)}&codigo=${palpite}&tenant=${loja.tenant}`);
    assert.ok(!(ver.body.agendamentos?.length), `achou o agendamento do vizinho com ${palpite}`);
    const cancelar = await req("POST", `/api/public/agendamentos/${palpite}/cancelar?tenant=${loja.tenant}`, { telefone: telefoneVitima });
    assert.notEqual(cancelar.status, 200);
  }
  assert.equal((sqlite.prepare("SELECT status FROM agendamentos WHERE identifier = ?").get(vitima.body.identifier) as { status: string }).status, "agendado");
  // Um agendamento antigo (AGD-N) não é aceito pela agenda pública: fale com o consultório.
  sqlite.prepare("UPDATE agendamentos SET identifier = 'AGD-7' WHERE identifier = ?").run(vitima.body.identifier);
  const antigo = await req("GET", `/api/public/meus-agendamentos?telefone=${encodeURIComponent(telefoneVitima)}&codigo=AGD-7&tenant=${loja.tenant}`);
  assert.equal(antigo.status, 400);
  assert.match(String(antigo.body.error), /consultório/);
  assert.equal((await req("POST", `/api/public/agendamentos/AGD-7/cancelar?tenant=${loja.tenant}`, { telefone: telefoneVitima })).status, 400);
  // O dono continua vendo e cancelando no painel.
  const id = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = 'AGD-7'").get() as { id: number }).id;
  assert.equal((await req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "cancelado" }, loja.auth)).status, 200);
});

test("pacote: cinco cancelamentos em paralelo devolvem o crédito uma vez só", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Estorno Duplo");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const telefone = "(81) 96666-1111";
  await req("POST", "/api/owner/pacientes", { name: "Paciente Pacote", phone: telefone }, loja.auth);
  const pacienteId = (sqlite.prepare("SELECT id FROM pacientes WHERE tenant_id = ? AND name = 'Paciente Pacote'").get(loja.tenant) as { id: number }).id;
  const pacoteId = (sqlite.prepare("SELECT id FROM pacotes WHERE tenant_id = ? LIMIT 1").get(loja.tenant) as { id: number }).id;
  assert.equal((await req("POST", `/api/owner/pacientes/${pacienteId}/pacote`, { pacote_id: pacoteId, forma_pagamento: "pix" }, loja.auth)).status, 201);
  const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Paciente Pacote", telefone, procedimento_id: procedimento, dentista_id: dentista, data: proximoDiaUtil(), hora: "10:00", termo_aceito: true,
  });
  assert.equal(r.status, 201);
  const id = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(r.body.identifier) as { id: number }).id;
  assert.equal((await req("POST", `/api/owner/agendamentos/${id}/usar-pacote`, undefined, loja.auth)).status, 200);
  const creditos = () => (sqlite.prepare("SELECT creditos_restantes as n FROM pacotes_pacientes WHERE paciente_id = ?").get(pacienteId) as { n: number }).n;
  const antes = creditos();
  const rs = await Promise.all(Array.from({ length: 5 }, (_, i) => req("POST", `/api/public/agendamentos/${r.body.identifier}/cancelar?tenant=${loja.tenant}`, { telefone }, { "cf-connecting-ip": `192.0.2.${150 + i}` })));
  assert.equal(rs.filter((x) => x.status === 200).length, 1, JSON.stringify(rs.map((x) => x.status)));
  assert.equal(creditos(), antes + 1, "o crédito voltou mais de uma vez");
});

test("agenda: consultas que se sobrepõem com inícios diferentes, em paralelo, só uma entra; remarcar em paralelo não dá 500", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Sobreposição");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  sqlite.prepare("UPDATE procedimentos SET duration = 30 WHERE id = ?").run(procedimento);
  const data = proximoDiaUtil();
  const rs = await Promise.all(["10:45", "11:00", "11:15"].map((hora, i) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: `Paciente ${i}`, telefone: `(81) 9555${i}-000${i}`, procedimento_id: procedimento, dentista_id: dentista,
    data, hora, termo_aceito: true,
  }, { "cf-connecting-ip": `192.0.2.${60 + i}` })));
  const criados = rs.filter((r) => r.status === 201).length;
  const ativos = sqlite.prepare(
    "SELECT start_time, end_time FROM agendamentos WHERE tenant_id = ? AND dentista_id = ? AND scheduled_date = ? AND status = 'agendado' ORDER BY start_time",
  ).all(loja.tenant, dentista, data) as Array<{ start_time: string; end_time: string }>;
  for (let i = 1; i < ativos.length; i++) assert.ok(ativos[i].start_time >= ativos[i - 1].end_time, `sobrepostos: ${JSON.stringify(ativos)}`);
  assert.ok(criados >= 1 && criados <= 2, JSON.stringify(rs.map((r) => r.status)));

  const a = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Remarca A", telefone: "(81) 95550-1111", procedimento_id: procedimento, dentista_id: dentista, data, hora: "14:00", termo_aceito: true,
  });
  const b = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Remarca B", telefone: "(81) 95550-2222", procedimento_id: procedimento, dentista_id: dentista, data, hora: "15:00", termo_aceito: true,
  });
  const remarcar = await Promise.all([[a, "(81) 95550-1111"], [b, "(81) 95550-2222"]].map(([x, telefone]) =>
    req("POST", `/api/public/agendamentos/${(x as { body: { identifier: string } }).body.identifier}/remarcar?tenant=${loja.tenant}`, {
      telefone, data, hora: "16:00",
    })));
  assert.deepEqual(remarcar.map((r) => r.status).sort(), [200, 409], JSON.stringify(remarcar.map((r) => r.body)));
});

test("agenda: dois 'concluir' ao mesmo tempo gravam um prontuário só", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Concluir");
  const { procedimento, dentista } = await primeiros(req, loja.tenant);
  const ag = await req("POST", "/api/owner/agendamentos", {
    nome: "Paciente Concluir", telefone: "(81) 94444-1111", procedimento_id: procedimento, dentista_id: dentista, data: proximoDiaUtil(), hora: "10:00",
  }, loja.auth);
  const id = (sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(ag.body.identifier) as { id: number }).id;
  assert.equal((await req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "confirmado" }, loja.auth)).status, 200);
  const rs = await Promise.all([1, 2].map(() => req("PATCH", `/api/owner/agendamentos/${id}/status`, { status: "concluido", forma_pagamento: "pix" }, loja.auth)));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 400]);
  assert.equal((sqlite.prepare("SELECT COUNT(*) as n FROM prontuario WHERE agendamento_id = ?").get(id) as { n: number }).n, 1);
});

test("endereço: o antigo fica reservado; cadastro e troca não pegam, e o público nele dá 404 sem gravar", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Sorriso Velho");
  assert.equal(loja.tenant, "sorriso-velho");
  const troca = await req("POST", "/api/auth/slug", { slug: "sorriso-novo" }, loja.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  // Outro cadastro com o mesmo nome não recebe o endereço antigo.
  const outro = await criarConsultorio(req, "Sorriso Velho");
  assert.notEqual(outro.tenant, "sorriso-velho");
  // Nem a troca de endereço de outro consultório.
  assert.equal((await req("POST", "/api/auth/slug", { slug: "sorriso-velho" }, outro.auth)).status, 409);
  // As rotas públicas no endereço antigo dão 404 e não criam nada.
  assert.equal((await req("GET", "/api/public/loja?tenant=sorriso-velho")).status, 404);
  const ag = await req("POST", "/api/public/agendamentos?tenant=sorriso-velho", {
    nome: "Paciente Perdido", telefone: "(81) 93333-0000", procedimento_id: 1, dentista_id: 1, data: proximoDiaUtil(), hora: "09:00", termo_aceito: true,
  });
  assert.equal(ag.status, 404);
  const n = (sqlite.prepare("SELECT (SELECT COUNT(*) FROM pacientes WHERE tenant_id = 'sorriso-velho') + (SELECT COUNT(*) FROM agendamentos WHERE tenant_id = 'sorriso-velho') as n").get() as { n: number }).n;
  assert.equal(n, 0);
  assert.deepEqual({ ...(sqlite.prepare("SELECT tenant_id FROM slugs_antigos WHERE slug = 'sorriso-velho'").get() as object) }, { tenant_id: "sorriso-novo" });
});

test("endereço: duas trocas em paralelo do mesmo consultório, só uma vale e nada se perde", async () => {
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Paralelo");
  const rs = await Promise.all(["paralelo-um", "paralelo-dois"].map((slug) => req("POST", "/api/auth/slug", { slug }, loja.auth)));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 403], JSON.stringify(rs.map((r) => r.body)));
  const vencedor = rs.find((r) => r.status === 200)!.body.tenant as string;
  for (const tabela of ["tenants", "tenant_contas", "owner_auth", "configuracoes", "procedimentos"]) {
    const linhas = sqlite.prepare(`SELECT tenant_id, COUNT(*) as n FROM ${tabela} WHERE tenant_id IN (?, 'paralelo-um', 'paralelo-dois') GROUP BY tenant_id`).all(loja.tenant) as Array<{ tenant_id: string }>;
    assert.deepEqual(linhas.map((l) => l.tenant_id), [vencedor], `${tabela} partido em dois`);
  }
});

/** Bloco de SQL comentado no cabeçalho da migração 005 entre `-- [nome]` e `-- [/nome]`. */
function sqlDoCabecalho(nome: string): string {
  const texto = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "migrations", "005-seguranca.sql"), "utf-8");
  const m = texto.match(new RegExp(`-- \\[${nome}\\][^\\n]*\\n([\\s\\S]*?)-- \\[/${nome}\\]`));
  assert.ok(m, `bloco ${nome} sumiu do cabeçalho da migração`);
  return m[1].split("\n").map((l) => l.replace(/^--\s?/, "")).join("\n");
}

test("migração 005: a consulta de horários repetidos acha os grupos e a resolução deixa o índice único entrar", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const aqui = dirname(fileURLToPath(import.meta.url));
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(join(aqui, "schema.sql"), "utf-8")
    .replace(/CREATE UNIQUE INDEX IF NOT EXISTS idx_agendamentos_horario_unico[^;]*;/, ""));
  const ins = db.prepare(`INSERT INTO agendamentos (tenant_id, identifier, dentista_id, scheduled_date, start_time, end_time, status, credito_origem)
    VALUES ('c1', ?, 1, ?, '09:00', '09:30', ?, ?)`);
  ins.run("AGD-1", "2020-01-06", "agendado", "avulso");
  ins.run("AGD-2", "2020-01-06", "confirmado", "avulso"); // passado, repetido: a resolução cancela
  ins.run("AGD-3", "2099-01-05", "agendado", "avulso");
  ins.run("AGD-4", "2099-01-05", "agendado", "avulso"); // futuro, repetido: o consultório resolve no painel
  ins.run("AGD-5", "2020-02-03", "concluido", "avulso");
  ins.run("AGD-6", "2020-02-03", "concluido", "avulso"); // histórico concluído não bloqueia o índice
  const grupos = () => (db.prepare(sqlDoCabecalho("duplicados")).all() as Array<{ identifier: string }>).map((r) => r.identifier);
  assert.deepEqual(grupos(), ["AGD-1", "AGD-2", "AGD-3", "AGD-4"]);
  db.exec(sqlDoCabecalho("resolver-passados"));
  assert.deepEqual(grupos(), ["AGD-3", "AGD-4"], "a resolução mexeu em consulta futura ou não resolveu a passada");
  const cancelada = db.prepare("SELECT status, observacoes FROM agendamentos WHERE identifier = 'AGD-2'").get() as { status: string; observacoes: string };
  assert.equal(cancelada.status, "cancelado");
  assert.match(cancelada.observacoes, /migração 005/);
  assert.equal((db.prepare("SELECT status FROM agendamentos WHERE identifier = 'AGD-1'").get() as { status: string }).status, "agendado");
  const indice = readFileSync(join(aqui, "migrations", "005-seguranca.sql"), "utf-8").match(/CREATE UNIQUE INDEX IF NOT EXISTS idx_agendamentos_horario_unico[^;]*;/)![0];
  assert.throws(() => db.exec(indice), /UNIQUE/);
  // O consultório cancela a repetida futura no painel: o índice entra.
  db.exec("UPDATE agendamentos SET status = 'cancelado' WHERE identifier = 'AGD-4'");
  assert.deepEqual(grupos(), []);
  db.exec(indice);
});

test("pacote: validade em dia de Brasília (22h30 em Brasília não conta o dia seguinte); opt-out de paciente alheio dá 404", async (t) => {
  // 01:30 UTC do dia 29 = 22:30 do dia 28 em Brasília.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 29, 1, 30) });
  t.after(() => t.mock.timers.reset());
  const { req, sqlite } = setup();
  const loja = await criarConsultorio(req, "Consultório Validade");
  const outra = await criarConsultorio(req, "Consultório Validade B");
  await req("POST", "/api/owner/pacientes", { name: "Paciente Validade", phone: "(81) 92222-3333" }, loja.auth);
  const pacienteId = (sqlite.prepare("SELECT id FROM pacientes WHERE tenant_id = ? AND name = 'Paciente Validade'").get(loja.tenant) as { id: number }).id;
  const pacote = sqlite.prepare("SELECT id, validade_dias FROM pacotes WHERE tenant_id = ? LIMIT 1").get(loja.tenant) as { id: number; validade_dias: number };
  const r = await req("POST", `/api/owner/pacientes/${pacienteId}/pacote`, { pacote_id: pacote.id, forma_pagamento: "pix" }, loja.auth);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const linha = sqlite.prepare("SELECT comprado_em, valido_ate FROM pacotes_pacientes WHERE paciente_id = ?").get(pacienteId) as { comprado_em: string; valido_ate: string };
  assert.equal(linha.comprado_em, "2026-12-28");
  const esperado = new Date(Date.UTC(2026, 11, 28 + pacote.validade_dias)).toISOString().slice(0, 10);
  assert.equal(linha.valido_ate, esperado);
  assert.equal((await req("POST", `/api/owner/pacientes/${pacienteId}/opt-out`, { nao_receber_whatsapp: true }, outra.auth)).status, 404);
  assert.equal((await req("POST", `/api/owner/pacientes/${pacienteId}/opt-out`, { nao_receber_whatsapp: true }, loja.auth)).status, 200);
});
