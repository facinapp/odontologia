/**
 * Fluxo público por tenant: listar → agendar → ver → cancelar.
 * Confirma isolamento e o caminho de gestão da consulta.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { comoDono } from "./test-helpers.ts";
import { makeTestDb } from "./test-db.ts";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nextWorkday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0);
  return isoOf(d);
}

function setup() {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, {
      ...init,
      headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) },
    }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req };
}

test("fluxo: /p/<slug> agenda, lista e cancela só no tenant certo", async () => {
  const { req } = setup();
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "fluxo@sorriso.com",
      senha: "senha123",
      nome_consultorio: "Consultório Fluxo",
    }),
  });
  assert.equal(cad.res.status, 201);
  const tenant = cad.body.tenant as string;

  const loja = await req(`/api/public/loja?tenant=${tenant}`);
  assert.equal(loja.res.status, 200);
  assert.equal(loja.body.tenant, tenant);
  assert.ok(String(loja.body.nome).length > 0);

  const procs = await req(`/api/public/procedimentos?tenant=${tenant}`);
  const dents = await req(`/api/public/dentistas?tenant=${tenant}`);
  assert.equal(procs.body.procedimentos.length, 7);
  assert.ok(dents.body.dentistas.length >= 1);

  const procedimentoId = procs.body.procedimentos[0].id as number;
  const dentistaId = dents.body.dentistas[0].id as number;
  const date = nextWorkday();

  const t0 = Date.now();
  const disp = await req(
    `/api/public/disponibilidade?procedimento_id=${procedimentoId}&dentista_id=${dentistaId}&data=${date}&tenant=${tenant}`,
  );
  assert.equal(disp.res.status, 200);
  assert.ok(Date.now() - t0 < 2000, "disponibilidade deve responder em menos de 2s");

  const booked = await req(`/api/public/agendamentos?tenant=${tenant}`, {
    method: "POST",
    body: JSON.stringify({
      nome: "Paciente Fluxo",
      telefone: "(81) 97777-6666",
      procedimento_id: procedimentoId,
      dentista_id: dentistaId,
      data: date,
      hora: "08:00",
      termo_aceito: true,
    }),
  });
  assert.equal(booked.res.status, 201, JSON.stringify(booked.body));
  const identifier = booked.body.identifier as string;

  const meus = await req(
    `/api/public/meus-agendamentos?telefone=(81)%2097777-6666&codigo=${identifier}&tenant=${tenant}`,
  );
  assert.equal(meus.body.agendamentos.length, 1);
  assert.equal(meus.body.agendamentos[0].identifier, identifier);

  // Default não vê a consulta do tenant.
  const defaultMeus = await req(
    `/api/public/meus-agendamentos?telefone=(81)%2097777-6666&codigo=${identifier}`,
  );
  assert.equal(defaultMeus.body.agendamentos.length, 0);

  const cancel = await req(`/api/public/agendamentos/${identifier}/cancelar?tenant=${tenant}`, {
    method: "POST",
    body: JSON.stringify({ telefone: "(81) 97777-6666" }),
  });
  assert.equal(cancel.res.status, 200, JSON.stringify(cancel.body));

  const depois = await req(
    `/api/public/meus-agendamentos?telefone=(81)%2097777-6666&codigo=${identifier}&tenant=${tenant}`,
  );
  assert.equal(depois.body.agendamentos[0].status, "cancelado");
});
