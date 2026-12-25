/**
 * Onda PLG: plano por tenant, contador mensal de consultas concluídas,
 * soft-paywall com carência de 72h, gating e marca facin.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { comoDono, linhaAgendamento } from "./test-helpers.ts";
import { makeTestDb } from "./test-db.ts";
import { bindDatabase } from "./db.ts";
import { definirPlano, mesDe, registrarConsultaConcluida, situacaoPlano } from "./lib/plano.ts";
import { PLANO_CONFIG } from "./lib/plano-config.ts";

const TETO = PLANO_CONFIG.tetoGratisConsultasMes;
const SUPORTE = { "x-facin-suporte": "tok-suporte" };

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nextWeekday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return isoOf(d);
}

function setup() {
  const { db, sqlite } = makeTestDb();
  bindDatabase(db);
  const app = createApp();
  const env = { DB: db as never, FACIN_SUPORTE_TOKEN: "tok-suporte" };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, { ...init, headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) } }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req, sqlite };
}

async function marcar(req: ReturnType<typeof setup>["req"], hora: string, tenant?: string) {
  const qs = tenant ? `?tenant=${tenant}` : "";
  let procedimentoId = 1;
  let dentistaId = 1;
  if (tenant) {
    procedimentoId = (await req(`/api/public/procedimentos${qs}`)).body.procedimentos[0].id;
    dentistaId = (await req(`/api/public/dentistas${qs}`)).body.dentistas[0].id;
  }
  return req(`/api/public/agendamentos${qs}`, {
    method: "POST",
    body: JSON.stringify({
      nome: "Paciente Plano", telefone: `(81) 99999-${hora.replace(":", "")}`,
      procedimento_id: procedimentoId, dentista_id: dentistaId, data: nextWeekday(), hora, termo_aceito: true,
    }),
  });
}

/** Enche o contador do mês com registros fictícios (ids altos, sem agendamento). */
async function encher(tenant: string, n: number, now: Date) {
  for (let i = 0; i < n; i++) await registrarConsultaConcluida(tenant, 900_000 + i, now);
}

test("plano: contador sobe só na conclusão e uma única vez por consulta", async () => {
  const { req, sqlite } = setup();
  const criado = await marcar(req, "08:00");
  assert.equal(criado.res.status, 201);
  const id = linhaAgendamento(sqlite, criado.body.identifier).id as number;
  assert.equal((await req("/api/owner/plano")).body.uso, 0, "criar não conta");

  await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  assert.equal((await req("/api/owner/plano")).body.uso, 0, "confirmar não conta");

  const feito = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  assert.equal(feito.res.status, 200);
  assert.equal((await req("/api/owner/plano")).body.uso, 1);

  const denovo = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  assert.equal(denovo.res.status, 400);
  assert.equal((await registrarConsultaConcluida("default", id)).contou, false);
  assert.equal((await req("/api/owner/plano")).body.uso, 1, "mesmo registro não conta duas vezes");

  const cancelado = await marcar(req, "10:00");
  await req(`/api/owner/agendamentos/${linhaAgendamento(sqlite, cancelado.body.identifier).id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "cancelado" }),
  });
  assert.equal((await req("/api/owner/plano")).body.uso, 1, "cancelar não conta");
});

test("plano: mês em America/Sao_Paulo e virada de mês zera a contagem", async () => {
  setup();
  // 31/01 23:30 em São Paulo ainda é janeiro, mesmo já sendo 01/02 em UTC.
  const fimJan = new Date("2026-02-01T02:30:00Z");
  assert.equal(mesDe(fimJan), "2026-01");
  assert.equal(mesDe(new Date("2026-02-01T03:00:00Z")), "2026-02");

  await encher("default", TETO, fimJan);
  const jan = await situacaoPlano("default", fimJan);
  assert.equal(jan.uso, TETO);
  assert.equal(jan.estado, "carencia");

  const fev = await situacaoPlano("default", new Date("2026-02-10T12:00:00Z"));
  assert.equal(fev.mes, "2026-02");
  assert.equal(fev.uso, 0);
  assert.equal(fev.estado, "livre");
  assert.equal(fev.pode_criar_consulta, true);
});

test("plano: aviso aos 80% e teto abre carência de 72h sem bloquear nada", async () => {
  const { req, sqlite } = setup();
  const agora = new Date();
  await encher("default", Math.ceil(TETO * 0.8), agora);
  assert.equal((await situacaoPlano("default", agora)).estado, "aviso");

  await encher("default", TETO, agora);
  const s = await situacaoPlano("default", agora);
  assert.equal(s.estado, "carencia");
  assert.equal(s.pode_criar_consulta, true);
  const ate = new Date(s.carencia_ate!).getTime() - new Date(s.carencia_inicio!).getTime();
  assert.equal(ate, 72 * 3_600_000);

  assert.equal((await marcar(req, "08:00")).res.status, 201, "página pública segue marcando na carência");
  const painel = await req("/api/owner/agendamentos", {
    method: "POST",
    body: JSON.stringify({ nome: "Pela recepção", telefone: "(81) 98888-1111", procedimento_id: 1, dentista_id: 2, data: nextWeekday(), hora: "09:00" }),
  });
  assert.equal(painel.res.status, 201, "painel segue marcando na carência");

  // A carência não reinicia a cada consulta concluída depois do teto.
  const depois = new Date(agora.getTime() + 10 * 3_600_000);
  await registrarConsultaConcluida("default", 999_999, depois);
  assert.equal((await situacaoPlano("default", depois)).carencia_inicio, s.carencia_inicio);
});

test("plano: fim da carência pausa só consulta nova; agenda, conclusão, caixa e prontuário seguem", async () => {
  const { req, sqlite } = setup();
  const marcada = await marcar(req, "08:00");
  const id = linhaAgendamento(sqlite, marcada.body.identifier).id as number;
  await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });

  await encher("default", TETO, new Date());
  const passou = new Date(Date.now() - 73 * 3_600_000).toISOString();
  sqlite.prepare("UPDATE tenant_plano SET carencia_inicio = ? WHERE tenant_id = 'default'").run(passou);

  const plano = await req("/api/owner/plano");
  assert.equal(plano.body.estado, "pausado");
  assert.equal(plano.body.pode_criar_consulta, false);

  const novaPublica = await marcar(req, "10:00");
  assert.equal(novaPublica.res.status, 409);
  assert.equal(novaPublica.body.codigo, "agenda_cheia");
  const novaPainel = await req("/api/owner/agendamentos", {
    method: "POST",
    body: JSON.stringify({ nome: "Nova", telefone: "(81) 98888-2222", procedimento_id: 1, dentista_id: 2, data: nextWeekday(), hora: "11:00" }),
  });
  assert.equal(novaPainel.res.status, 402);
  assert.equal(novaPainel.body.codigo, "limite_mes");

  const concluida = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status: "concluido", forma_pagamento: "dinheiro", observacoes_prontuario: "Limpeza feita", retorno_dias: 180 }),
  });
  assert.equal(concluida.res.status, 200, "consulta já marcada conclui normalmente");
  const retorno = (await req("/api/owner/agendamentos")).body.agendamentos.find((b: any) => b.origem === "retorno");
  assert.ok(retorno, "retorno marcado ao concluir nunca é travado");

  assert.equal((await req(`/api/owner/caixa?data=${linhaAgendamento(sqlite, marcada.body.identifier).scheduled_date}`)).body.total, 50);
  const pacienteId = linhaAgendamento(sqlite, marcada.body.identifier).paciente_id as number;
  assert.equal((await req(`/api/owner/pacientes/${pacienteId}/prontuario`)).body.prontuario.length, 1);
  assert.equal((await req("/api/owner/agendamentos")).res.status, 200);
  assert.equal((await req("/api/owner/pacientes")).res.status, 200);
  const cancelar = await req(`/api/owner/agendamentos/${retorno.id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "cancelado" }),
  });
  assert.equal(cancelar.res.status, 200);
});

test("plano: pago é ilimitado e nunca bloqueia; ativação manual fica registrada", async () => {
  const { req, sqlite } = setup();
  const semToken = await req("/api/suporte/plano", { method: "POST", body: JSON.stringify({ tenant: "default", plano: "pago" }) });
  assert.equal(semToken.res.status, 403);
  const ativa = await req("/api/suporte/plano", {
    method: "POST", body: JSON.stringify({ tenant: "default", plano: "pago", origem: "teste" }),
  }, SUPORTE);
  assert.equal(ativa.res.status, 200);
  assert.equal(ativa.body.situacao.plano, "pago");
  assert.ok(ativa.body.situacao.ativado_em);
  assert.equal(ativa.body.situacao.origem, "manual:teste");

  const agora = new Date();
  await encher("default", TETO * 4, agora);
  const muitoDepois = new Date(agora.getTime() + 200 * 3_600_000);
  const s = await situacaoPlano("default", muitoDepois);
  assert.equal(s.estado, "pago");
  assert.equal(s.ilimitado, true);
  assert.equal(s.teto, null);
  assert.equal(s.pode_criar_consulta, true);
  assert.equal((await marcar(req, "08:00")).res.status, 201);
  assert.equal((await req("/api/retencao/retorno")).res.status, 200);
});

test("plano: tenant A não enxerga nem afeta o uso do tenant B", async () => {
  const { req, sqlite } = setup();
  const cadA = await req("/api/auth/cadastro", { method: "POST", body: JSON.stringify({ email: "a@sorriso.com", senha: "senha123", nome_consultorio: "Sorriso A" }) });
  const cadB = await req("/api/auth/cadastro", { method: "POST", body: JSON.stringify({ email: "b@sorriso.com", senha: "senha123", nome_consultorio: "Sorriso B" }) });
  const a = cadA.body.tenant as string;
  const b = cadB.body.tenant as string;
  const authA = { authorization: `Bearer ${cadA.body.token}`, "x-facin-tenant": a };
  const authB = { authorization: `Bearer ${cadB.body.token}`, "x-facin-tenant": b };

  await encher(a, TETO, new Date());
  sqlite.prepare("UPDATE tenant_plano SET carencia_inicio = ? WHERE tenant_id = ?")
    .run(new Date(Date.now() - 80 * 3_600_000).toISOString(), a);

  const planoA = await req("/api/owner/plano", undefined, authA);
  const planoB = await req("/api/owner/plano", undefined, authB);
  assert.equal(planoA.body.uso, TETO);
  assert.equal(planoA.body.estado, "pausado");
  assert.equal(planoB.body.uso, 0);
  assert.equal(planoB.body.estado, "livre");

  assert.equal((await marcar(req, "08:00", a)).res.status, 409);
  assert.equal((await marcar(req, "08:00", b)).res.status, 201);

  await req("/api/suporte/plano", { method: "POST", body: JSON.stringify({ tenant: b, plano: "pago" }) }, SUPORTE);
  assert.equal((await req("/api/owner/plano", undefined, authA)).body.plano, "gratis", "pago de B não vaza para A");
  const naoExiste = await req("/api/suporte/plano", { method: "POST", body: JSON.stringify({ tenant: "nao-existe", plano: "pago" }) }, SUPORTE);
  assert.equal(naoExiste.res.status, 404);
});

test("plano: marca facin aparece no grátis e some no pago", async () => {
  const { req, sqlite } = setup();
  const cad = await req("/api/auth/cadastro", { method: "POST", body: JSON.stringify({ email: "m@sorriso.com", senha: "senha123", nome_consultorio: "Sorriso Marca" }) });
  const t = cad.body.tenant as string;

  const gratis = await req(`/api/public/loja?tenant=${t}`);
  assert.equal(gratis.body.marca_facin, true);
  assert.equal(gratis.body.marca_atribuicao, "Consulta marcada pelo facin.app");

  await definirPlano(t, "pago", "manual:teste");
  const pago = await req(`/api/public/loja?tenant=${t}`);
  assert.equal(pago.body.marca_facin, false);
  assert.equal(pago.body.marca_atribuicao, "");
  assert.equal((await req("/api/public/loja")).body.marca_facin, true, "outro tenant segue com a marca");
});
