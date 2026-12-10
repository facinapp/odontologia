/**
 * Correção 1 — token da conta valida na guarda do dono.
 *
 * (a) cadastro → token acessa rota do dono com 200
 * (b) login → idem
 * (c) token do tenant A não acessa dados do tenant B
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";

function setup() {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, {
      ...init,
      headers: { "content-type": "application/json", ...(headers ?? {}) },
    }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req, sqlite };
}

const auth = (token: string, tenant: string) => ({
  authorization: `Bearer ${token}`,
  "x-facin-tenant": tenant,
});

test("owner-token: cadastro cria owner_auth e o token acessa rota do dono com 200", async () => {
  const { req, sqlite } = setup();
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "dona@sorriso.com",
      senha: "senha123",
      nome_consultorio: "Consultório Sorriso",
    }),
  });
  assert.equal(cad.res.status, 201, JSON.stringify(cad.body));
  assert.ok(cad.body.token);
  assert.ok(cad.body.tenant);

  const row = sqlite.prepare("SELECT pin_hash, jwt_secret FROM owner_auth WHERE tenant_id = ?")
    .get(cad.body.tenant) as { pin_hash: string; jwt_secret: string } | undefined;
  assert.ok(row, "cadastro deve criar linha em owner_auth");
  assert.equal(row.pin_hash, "", "pin_hash fica vazio até o dono criar o PIN");
  assert.ok(row.jwt_secret.length >= 32, "jwt_secret próprio do tenant");

  const me = await req("/api/owner/resumo", undefined, auth(cad.body.token, cad.body.tenant));
  assert.equal(me.res.status, 200, JSON.stringify(me.body));
  assert.ok(typeof me.body.total === "number");

  const settings = await req("/api/settings", undefined, auth(cad.body.token, cad.body.tenant));
  assert.equal(settings.res.status, 200, JSON.stringify(settings.body));
});

test("owner-token: login garante owner_auth e o token acessa rota do dono com 200", async () => {
  const { req, sqlite } = setup();
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "dona@clinica.com",
      senha: "senha123",
      nome_consultorio: "Clínica Norte",
    }),
  });
  assert.equal(cad.res.status, 201);

  // Simula tenant antigo sem owner_auth (bug de produção): remove a linha.
  sqlite.prepare("DELETE FROM owner_auth WHERE tenant_id = ?").run(cad.body.tenant);
  const missing = sqlite.prepare("SELECT 1 FROM owner_auth WHERE tenant_id = ?").get(cad.body.tenant);
  assert.equal(missing, undefined);

  const login = await req("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "dona@clinica.com", senha: "senha123" }),
  });
  assert.equal(login.res.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.tenant, cad.body.tenant);

  const restored = sqlite.prepare("SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?")
    .get(login.body.tenant) as { jwt_secret: string } | undefined;
  assert.ok(restored?.jwt_secret, "login recria owner_auth quando a linha estava ausente");

  const resumo = await req(
    "/api/owner/resumo",
    undefined,
    auth(login.body.token, login.body.tenant),
  );
  assert.equal(resumo.res.status, 200, JSON.stringify(resumo.body));
});

test("owner-token: token do tenant A não acessa dados do tenant B", async () => {
  const { req } = setup();
  const a = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "a@tenants.com",
      senha: "senha123",
      nome_consultorio: "Consultório Alfa",
    }),
  });
  const b = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "b@tenants.com",
      senha: "senha123",
      nome_consultorio: "Consultório Beta",
    }),
  });
  assert.equal(a.res.status, 201);
  assert.equal(b.res.status, 201);
  assert.notEqual(a.body.tenant, b.body.tenant);

  // Token A com header do tenant B: a assinatura/tenant do JWT não bate.
  const cruzado = await req(
    "/api/owner/resumo",
    undefined,
    auth(a.body.token, b.body.tenant),
  );
  assert.equal(cruzado.res.status, 401);

  // Token A no próprio tenant: ok.
  const proprio = await req(
    "/api/owner/resumo",
    undefined,
    auth(a.body.token, a.body.tenant),
  );
  assert.equal(proprio.res.status, 200);

  // Catálogo público isolado: procedimento de A não aparece em B.
  const procsA = await req(`/api/public/procedimentos?tenant=${a.body.tenant}`);
  const procsB = await req(`/api/public/procedimentos?tenant=${b.body.tenant}`);
  assert.equal(procsA.res.status, 200);
  assert.equal(procsB.res.status, 200);
  const idsA = new Set(procsA.body.procedimentos.map((p: { id: number }) => p.id));
  for (const p of procsB.body.procedimentos) {
    assert.equal(idsA.has(p.id), false, "IDs de procedimento não devem vazar entre tenants");
  }

  // Agendamento público de B rejeita procedimento de A.
  const procA = procsA.body.procedimentos[0];
  const dentsB = await req(`/api/public/dentistas?tenant=${b.body.tenant}`);
  const dentB = dentsB.body.dentistas[0];
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0);
  const data = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const booked = await req(`/api/public/agendamentos?tenant=${b.body.tenant}`, {
    method: "POST",
    body: JSON.stringify({
      nome: "Paciente",
      telefone: "(81) 98888-7777",
      procedimento_id: procA.id,
      dentista_id: dentB.id,
      data,
      hora: "08:00",
      termo_aceito: true,
    }),
  });
  assert.ok(booked.res.status >= 400, "procedimento de outro tenant não agenda");
});
