import test from "node:test";
import assert from "node:assert/strict";
import { bindDatabase } from "./db.ts";
import { makeTestDb } from "./test-db.ts";
import { ensureSeeded } from "./seed.ts";
import {
  canTransition, calcularComissao, caixaDoDia, resumoDoDia, statusLabel, dentistaOcupado,
} from "./lib/bookings.ts";
import { run } from "./db.ts";

async function freshDb() {
  const { db } = makeTestDb();
  bindDatabase(db);
  await ensureSeeded();
  return db;
}

test("bookings: máquina de status — transições permitidas e proibidas", () => {
  assert.equal(canTransition("agendado", "confirmado"), true);
  assert.equal(canTransition("agendado", "cancelado"), true);
  assert.equal(canTransition("agendado", "lista_espera"), false);
  assert.equal(canTransition("agendado", "concluido"), false);
  assert.equal(canTransition("confirmado", "concluido"), true);
  assert.equal(canTransition("confirmado", "agendado"), false);
  assert.equal(canTransition("concluido", "cancelado"), false);
  assert.equal(canTransition("cancelado", "agendado"), false);
  assert.equal(statusLabel("agendado"), "Agendado");
  assert.equal(statusLabel("concluido"), "Concluído");
});

test("bookings: comissão arredonda para centavos", () => {
  assert.equal(calcularComissao(50, 30), 15);
  assert.equal(calcularComissao(100, 10), 10);
  assert.equal(calcularComissao(33.33, 30), 10);
  assert.equal(calcularComissao(0, 30), 0);
});

test("bookings: dentistaOcupado detecta sobreposição por duração", async () => {
  await freshDb();
  const date = "2027-01-15";
  await run(
    "INSERT INTO agendamentos (tenant_id, identifier, paciente_id, procedimento_id, dentista_id, scheduled_date, start_time, end_time, status, total) VALUES ('default', 'AGD-1', 1, 5, 1, ?, '08:00', '09:30', 'agendado', 800)",
    [date],
  );
  assert.equal(await dentistaOcupado("default", 1, date, "09:00", "09:30"), true);
  assert.equal(await dentistaOcupado("default", 1, date, "09:30", "10:00"), false);
  assert.equal(await dentistaOcupado("default", 1, date, "07:30", "08:00"), false);
  assert.equal(await dentistaOcupado("default", 2, date, "08:00", "09:00"), false);
});

test("bookings: caixa do dia soma só concluídos, por forma e por dentista", async () => {
  await freshDb();
  const date = "2027-01-15";
  await run(
    "INSERT INTO agendamentos (tenant_id, identifier, paciente_id, procedimento_id, dentista_id, scheduled_date, start_time, end_time, status, total, forma_pagamento, comissao_valor) VALUES ('default', 'AGD-1', 1, 1, 1, ?, '08:00', '08:30', 'concluido', 50, 'pix', 15)",
    [date],
  );
  await run(
    "INSERT INTO agendamentos (tenant_id, identifier, paciente_id, procedimento_id, dentista_id, scheduled_date, start_time, end_time, status, total, forma_pagamento, comissao_valor) VALUES ('default', 'AGD-2', 2, 2, 2, ?, '09:00', '09:45', 'concluido', 150, 'dinheiro', 45)",
    [date],
  );
  await run(
    "INSERT INTO agendamentos (tenant_id, identifier, paciente_id, procedimento_id, dentista_id, scheduled_date, start_time, end_time, status, total) VALUES ('default', 'AGD-3', 3, 1, 1, ?, '10:00', '10:30', 'agendado', 50)",
    [date],
  );
  const caixa = await caixaDoDia("default", date);
  assert.equal(caixa.total, 200);
  assert.equal(caixa.por_forma.pix, 50);
  assert.equal(caixa.por_forma.dinheiro, 150);
  assert.equal(caixa.procedimentos, 2);
  assert.equal(caixa.recebimento_por_dentista.length, 2);
  const marina = caixa.recebimento_por_dentista.find((c) => c.dentista_name === "Marina Oliveira");
  assert.equal(marina?.comissao, 15);
  assert.equal(marina?.atendimentos, 1);
  const resumo = await resumoDoDia("default", date);
  assert.equal(resumo.total, 3);
  assert.equal(resumo.por_status.concluido, 2);
  assert.equal(resumo.por_status.agendado, 1);
  assert.equal(resumo.receita, caixa.total);
});
