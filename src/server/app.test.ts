import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Próximo dia de expediente cheio (seg a sex) a partir de amanhã, com
 * +15 dias também em dia aberto: sábado fecha às 12:00 e domingo não abre.
 */
function nextWorkday(): string {
  const d = new Date();
  for (;;) {
    d.setDate(d.getDate() + 1);
    const dia = d.getDay();
    const retorno = new Date(d);
    retorno.setDate(retorno.getDate() + 15);
    if (dia >= 1 && dia <= 5 && retorno.getDay() !== 0) return isoOf(d);
  }
}

/** Próximo domingo. */
function nextSunday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() !== 0);
  return isoOf(d);
}

function setup(envExtra: Record<string, unknown> = {}) {
  const { db } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, ...envExtra };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, { ...init, headers: { "content-type": "application/json", ...(headers ?? {}) } }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { app, env, req };
}

const BOOKING = (over: Record<string, unknown> = {}) => JSON.stringify({
  nome: "Teste Paciente", telefone: "(81) 99999-8888",
  procedimento_id: 1, dentista_id: 1, data: nextWorkday(), hora: "08:00",
  termo_aceito: true, ...over,
});

test("API: seed do piloto carrega procedimentos, dentistas e pacotes", async () => {
  const { req } = setup();
  const { res, body } = await req("/api/public/procedimentos");
  assert.equal(res.status, 200);
  assert.equal(body.procedimentos.length, 7);
  const limpeza = body.procedimentos.find((a: any) => a.name === "Limpeza");
  assert.equal(limpeza.price, 150);
  assert.equal(limpeza.duration, 45);
  const canal = body.procedimentos.find((a: any) => a.name === "Canal");
  assert.equal(canal.exige_sinal, 1);
  const dent = await req("/api/public/dentistas");
  assert.equal(dent.body.dentistas.length, 3);
  assert.ok(dent.body.dentistas.some((p: any) => p.name === "Marina Oliveira" && p.cro.includes("CRO-PE")));
  const pacotes = await req("/api/public/pacotes");
  assert.equal(pacotes.body.pacotes.length, 2);
  assert.ok(pacotes.body.pacotes.some((p: any) => p.nome === "Pacote clareamento 3 sessões" && p.sessoes_inclusas === 3));
  const loja = await req("/api/public/loja");
  assert.equal(loja.body.pix.configurado, false);
});

test("API: agendamento público cria AGD-N com procedimento e código", async () => {
  const { req } = setup();
  const { res, body } = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal(res.status, 201);
  assert.equal(body.identifier, "AGD-1");
  assert.equal(body.booking.status, "agendado");
  assert.equal(body.total, 50);
  assert.equal(body.booking.start_time, "08:00");
  assert.equal(body.booking.end_time, "08:30");
  assert.equal(body.sinal_valor, 0);
  assert.equal(body.pix_payload, "");
  assert.equal(body.credito_origem, "avulso");
  const meus = await req("/api/public/meus-agendamentos?telefone=(81) 99999-8888");
  assert.equal(meus.body.agendamentos.length, 1);
  assert.equal(meus.body.agendamentos[0].identifier, "AGD-1");
});

test("API: agendamento rejeita telefone sem DDD, termo não aceito e domingo fechado", async () => {
  const { req } = setup();
  const noDdd = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ telefone: "99999-8888" }) });
  assert.equal(noDdd.res.status, 400);
  const noTermo = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ termo_aceito: false }) });
  assert.equal(noTermo.res.status, 400);
  const domingo = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ data: nextSunday() }) });
  assert.equal(domingo.res.status, 400);
  assert.ok(String(domingo.body.error).includes("não abre"));
  const noProc = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ procedimento_id: 99 }) });
  assert.equal(noProc.res.status, 400);
});

test("API: disponibilidade respeita duração; domingo vem vazio", async () => {
  const { req } = setup();
  const date = nextWorkday();
  const { res, body } = await req(`/api/public/disponibilidade?procedimento_id=1&dentista_id=1&data=${date}`);
  assert.equal(res.status, 200);
  assert.ok(body.horarios.some((h: any) => h.hora === "08:00"));
  assert.ok(!body.horarios.some((h: any) => h.hora === "07:00")); // expediente começa às 08:00
  // Canal 90 min: 17:00 não cabe antes das 18:00; 16:30 termina às 18:00 e cabe
  const canal = await req(`/api/public/disponibilidade?procedimento_id=5&dentista_id=1&data=${date}`);
  assert.ok(!canal.body.horarios.some((h: any) => h.hora === "17:00"));
  assert.ok(canal.body.horarios.some((h: any) => h.hora === "16:30"));
  assert.ok(canal.body.horarios.some((h: any) => h.hora === "16:00"));
  const sunday = await req(`/api/public/disponibilidade?procedimento_id=1&dentista_id=1&data=${nextSunday()}`);
  assert.deepEqual(sunday.body.horarios, []);
});

test("API: conflito de horário do dentista — duração invade a consulta seguinte", async () => {
  const { req } = setup();
  const date = nextWorkday();
  // Canal 90 min às 08:00 -> termina 09:30
  const first = await req("/api/public/agendamentos", {
    method: "POST",
    body: BOOKING({ procedimento_id: 5, dentista_id: 3, data: date, hora: "08:00", telefone: "(81) 91111-0001" }),
  });
  assert.equal(first.res.status, 201);
  assert.equal(first.body.booking.end_time, "09:30");
  // 09:00 invade
  const conflict = await req("/api/public/agendamentos", {
    method: "POST",
    body: BOOKING({ procedimento_id: 1, dentista_id: 3, data: date, hora: "09:00", telefone: "(81) 91111-0002" }),
  });
  assert.equal(conflict.res.status, 400);
  assert.ok(String(conflict.body.error).includes("invade"));
  // 09:30 livre
  const ok = await req("/api/public/agendamentos", {
    method: "POST",
    body: BOOKING({ procedimento_id: 1, dentista_id: 3, data: date, hora: "09:30", telefone: "(81) 91111-0003" }),
  });
  assert.equal(ok.res.status, 201);
  // Outro dentista no mesmo horário ok
  const other = await req("/api/public/agendamentos", {
    method: "POST",
    body: BOOKING({ procedimento_id: 1, dentista_id: 1, data: date, hora: "08:00", telefone: "(81) 91111-0004" }),
  });
  assert.equal(other.res.status, 201);
});

test("API: filtro por tenant_id isola os dados", async () => {
  const { req } = setup();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal(created.res.status, 201);
  const mine = await req("/api/owner/agendamentos");
  assert.equal(mine.body.agendamentos.length, 1);
  const other = await req("/api/owner/agendamentos", undefined, { "x-facin-tenant": "outro-consultorio" });
  assert.equal(other.body.agendamentos.length, 0);
  const svc = await req("/api/owner/procedimentos", {
    method: "POST",
    body: JSON.stringify({ name: "Procedimento da outra", duration: 30, price: 10 }),
  }, { "x-facin-tenant": "outro-consultorio" });
  assert.equal(svc.res.status, 201);
  const mineProcs = await req("/api/public/procedimentos");
  assert.ok(!mineProcs.body.procedimentos.some((a: any) => a.name === "Procedimento da outra"));
});

test("API: transições de status, prontuário e retorno marcado", async () => {
  const { req } = setup();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  const id = created.body.booking.id as number;
  const skip = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  assert.equal(skip.res.status, 400);
  const confirm = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "confirmado" }),
  });
  assert.equal(confirm.res.status, 200);
  const noPay = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido" }),
  });
  assert.equal(noPay.res.status, 400);
  const done = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify({
      status: "concluido",
      forma_pagamento: "pix",
      dente_regiao: "36",
      observacoes_prontuario: "Restauração provisória",
      retorno_dias: 15,
    }),
  });
  assert.equal(done.res.status, 200);
  assert.equal(done.body.booking.status, "concluido");
  assert.equal(done.body.booking.comissao_valor, 15); // 30% de 50
  assert.equal(done.body.booking.forma_pagamento, "pix");
  const pacienteId = created.body.booking.paciente_id as number;
  const pront = await req(`/api/owner/pacientes/${pacienteId}/prontuario`);
  assert.equal(pront.body.prontuario.length, 1);
  assert.equal(pront.body.prontuario[0].dente_regiao, "36");
  assert.equal(pront.body.prontuario[0].observacoes, "Restauração provisória");
  assert.ok(pront.body.prontuario[0].retorno_data);
  const agenda = await req("/api/owner/agendamentos");
  const retorno = agenda.body.agendamentos.find((b: any) => b.origem === "retorno");
  assert.ok(retorno);
  assert.equal(retorno.retorno_de_id, id);
  const back = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "confirmado" }),
  });
  assert.equal(back.res.status, 400);
});

test("API: caixa do dia soma procedimentos concluídos por forma e dentista", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: "tok-suporte" });
  const date = nextWorkday();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ data: date }) });
  const id = created.body.booking.id as number;
  await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  const before = await req(`/api/owner/caixa?data=${date}`);
  assert.equal(before.body.total, 0);
  await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  const gratis = await req(`/api/owner/caixa?data=${date}`);
  assert.equal(gratis.body.total, 50);
  assert.equal(gratis.body.por_forma.pix, 50);
  assert.deepEqual(gratis.body.recebimento_por_dentista, []);
  assert.deepEqual(gratis.body.recursos_bloqueados, ["caixa_por_dentista"]);
  const ativa = await req("/api/suporte/plano", {
    method: "POST", body: JSON.stringify({ tenant: "default", plano: "pago" }),
  }, { "x-facin-suporte": "tok-suporte" });
  assert.equal(ativa.res.status, 200);
  const after = await req(`/api/owner/caixa?data=${date}`);
  assert.equal(after.body.total, 50);
  assert.equal(after.body.recebimento_por_dentista[0].comissao, 15);
  assert.equal(after.body.recebimento_por_dentista[0].dentista_name, "Marina Oliveira");
  const resumo = await req(`/api/owner/resumo?data=${date}`);
  assert.equal(resumo.body.total, 1);
  assert.equal(resumo.body.receita, 50);
});

test("API: privacidade e health respondem", async () => {
  const { req } = setup();
  const { res, body } = await req("/api/health");
  assert.equal(res.status, 200);
  assert.equal(body.app, "facin-odontologia");
  const priv = await req("/privacidade");
  assert.equal(priv.res.status, 200);
});

test("guarda: com AUD placeholder, /api/owner/* segue em modo piloto aberto", async () => {
  const { req } = setup({
    CF_ACCESS_TEAM_DOMAIN: "facin.cloudflareaccess.com",
    CF_ACCESS_AUD: "PREENCHER_APOS_ACCESS",
  });
  const resumo = await req("/api/owner/resumo");
  assert.equal(resumo.res.status, 200);
  const pub = await req("/api/public/procedimentos");
  assert.equal(pub.res.status, 200);
});

test("guarda: com Access configurado, /api/owner/* sem JWT é 401; rotas públicas seguem 200", async () => {
  const { req } = setup({
    CF_ACCESS_TEAM_DOMAIN: "facin.cloudflareaccess.com",
    CF_ACCESS_AUD: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
  });
  const resumo = await req("/api/owner/resumo");
  assert.equal(resumo.res.status, 401);
  const caixa = await req("/api/owner/caixa");
  assert.equal(caixa.res.status, 401);
  const pub = await req("/api/public/procedimentos");
  assert.equal(pub.res.status, 200);
  assert.equal(pub.body.procedimentos.length, 7);
  const health = await req("/api/health");
  assert.equal(health.res.status, 200);
});

test("guarda: sem Access configurado, rotas do dono seguem em modo piloto aberto", async () => {
  const { req } = setup();
  const resumo = await req("/api/owner/resumo");
  assert.equal(resumo.res.status, 200);
  const dentistas = await req("/api/owner/dentistas");
  assert.equal(dentistas.res.status, 200);
});

test("API: sinal de procedimento com exige_sinal fica isento sem Pix configurado", async () => {
  const { req } = setup();
  const booked = await req("/api/public/agendamentos", {
    method: "POST",
    body: BOOKING({ procedimento_id: 4, dentista_id: 1, telefone: "(81) 92222-3333" }), // clareamento
  });
  assert.equal(booked.res.status, 201);
  assert.equal(booked.body.sinal_valor, 120); // 20% de 600
  assert.equal(booked.body.booking.sinal_status, "isento");
  assert.equal(booked.body.pix_payload, "");
});
