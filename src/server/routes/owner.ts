/**
 * Rotas do dono — painel, PIN, agendamentos, cadastros, pacotes,
 * prontuário e caixa.
 *
 * O PIN (setup/login/status) é público por necessidade; o resto passa
 * pela guarda do index.ts e exige o token do dono do próprio consultório.
 * O login por PIN tem limite de tentativas por tenant e por IP.
 *
 * Direitos do titular (LGPD art. 18): o dono exporta todos os dados de um
 * paciente (JSON) e exclui o paciente com todos os registros dele, inclusive
 * o prontuário.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner, requireOwnerStrict, setupOwnerPin, loginOwnerPin, ownerHasPin, trocarPinDoDono } from "../lib/auth.ts";
import { suporteConfere } from "./suporte.ts";
import {
  LIMITE_CONTA, LIMITE_IP, ipDoPedido, tentar, limparTentativas, mensagemBloqueio,
} from "../core/limite.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";
import { hojeLocal } from "../lib/fuso.ts";
import { digitsOnly } from "../../shared/format.ts";
import { createBooking, cancelBooking, concluirConsulta, usarCreditoDoPacote } from "../lib/create-booking.ts";
import {
  getBooking, listBookingsForDate, caixaDoDia, resumoDoDia, canTransition,
} from "../lib/bookings.ts";
import { carregarAgendamentoFila, gerarFilaParaAgendamento, cancelarFilaPendente } from "../lib/lembretes.ts";
import { ensureSeeded, nextPacienteNumero } from "../seed.ts";
import { situacaoPlano, recursoLiberado, MSG_PAUSADO_PAINEL } from "../lib/plano.ts";
import { PLANO_CONFIG, RECURSOS_PAGOS } from "../lib/plano-config.ts";

export const ownerRoutes = new Hono();

function todayISO(): string {
  return hojeLocal();
}

async function guard(c: Parameters<typeof requireOwner>[0]) {
  const owner = await requireOwner(c);
  if (!owner) return null;
  return owner;
}

/* ---------- PIN do dono ---------- */

// Sem token, o setup só cria o primeiro PIN do piloto (`default`), e só
// com o segredo do suporte no header `x-facin-suporte`; sem ele, 404. Logado,
// é a mesma troca de `/api/owner/pin` (pede o PIN atual ou a senha).
ownerRoutes.post("/api/owner/setup", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string; pin_atual?: string; senha?: string } | null;
  const pin = String(body?.pin ?? "");
  if (await requireOwner(c as never)) return trocarPin(c, tenant, pin, body);
  const suporteOk = suporteConfere(c.env as Record<string, unknown> | undefined, c.req.header("x-facin-suporte") ?? "");
  if (suporteOk && (await ownerHasPin(c, tenant))) {
    return c.json({ error: "PIN já criado para este consultório — entre com o PIN." }, 409);
  }
  const result = await setupOwnerPin(c, tenant, pin, suporteOk);
  if (!result.ok) {
    if (result.status === 404) {
      return c.json({ error: "Para criar o PIN, entre com a conta do consultório e use Ajustes › PIN do painel." }, 404);
    }
    return c.json({ error: result.error }, result.status ?? 400);
  }
  return c.json({ ok: true });
});

/**
 * Cria ou troca o PIN do dono logado: token do próprio consultório E o PIN
 * atual ou a senha da conta (um token roubado sozinho não fica com o
 * consultório). Mesmo limite do login por PIN, porque confere segredo.
 * Troca o segredo dos tokens: quem estava logado com outro token sai.
 */
async function trocarPin(
  c: Parameters<typeof ipDoPedido>[0] & { json: (b: unknown, s?: number) => Response },
  tenant: string,
  pin: string,
  body: { pin_atual?: string; senha?: string } | null,
) {
  const chaves = [`pin:${tenant}`, `ip:${ipDoPedido(c)}`];
  const espera = await tentar([[chaves[0], LIMITE_CONTA], [chaves[1], LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const result = await trocarPinDoDono(tenant, pin, { pinAtual: body?.pin_atual, senha: body?.senha });
  if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
  await limparTentativas(chaves[0]);
  return c.json({ ok: true, token: result.token, tenant });
}

ownerRoutes.post("/api/owner/pin", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string; pin_atual?: string; senha?: string } | null;
  return trocarPin(c as never, tenant, String(body?.pin ?? ""), body);
});

ownerRoutes.post("/api/owner/login", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const chaves = [`pin:${tenant}`, `ip:${ipDoPedido(c)}`];
  // Conta ANTES de conferir, numa instrução só: uma rajada em paralelo não
  // passa do limite (5 por consultório, 20 por IP; cada bloqueio dobra).
  const espera = await tentar([[chaves[0], LIMITE_CONTA], [chaves[1], LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const result = await loginOwnerPin(c, tenant, String(body?.pin ?? ""));
  if (!result.ok) return c.json({ error: result.error }, 401);
  await limparTentativas(chaves[0]);
  return c.json({ ok: true, token: result.token, tenant });
});

ownerRoutes.get("/api/owner/status", async (c) => {
  const tenant = tenantId(c);
  const hasPin = await ownerHasPin(c, tenant);
  return c.json({ tenant, hasPin });
});

ownerRoutes.get("/api/owner/me", async (c) => {
  const owner = await requireOwnerStrict(c);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  return c.json({ tenant: owner.tenant, iss: owner.iss ?? null });
});

/* ---------- Resumo e caixa ---------- */

ownerRoutes.get("/api/owner/resumo", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  const resumo = await resumoDoDia(tenant, data);
  const settings = await getSettings(tenant);
  return c.json({ ...resumo, shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});

ownerRoutes.get("/api/owner/caixa", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  const caixa = await caixaDoDia(tenant, data);
  if (await recursoLiberado(tenant, "caixa_por_dentista")) {
    return c.json({ ...caixa, recursos_bloqueados: [] });
  }
  return c.json({ ...caixa, recebimento_por_dentista: [], recursos_bloqueados: ["caixa_por_dentista"] });
});

ownerRoutes.get("/api/owner/plano", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const situacao = await situacaoPlano(tenant);
  return c.json({
    ...situacao,
    recursos_pagos: RECURSOS_PAGOS,
    proposta: {
      aviso: "Valores em estudo. Nada é cobrado agora: a ativação do plano pago é feita pelo suporte do facin.app.",
      ...PLANO_CONFIG.precoProposta,
    },
    carencia_horas: PLANO_CONFIG.carenciaHoras,
    marca_atribuicao: PLANO_CONFIG.marcaAtribuicao,
  });
});

/* ---------- Agendamentos ---------- */

ownerRoutes.get("/api/owner/agendamentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data");
  const status = c.req.query("status");
  const pacienteId = Number(c.req.query("paciente_id") ?? 0);
  let rows;
  if (data) {
    rows = await listBookingsForDate(tenant, data);
  } else if (pacienteId > 0) {
    rows = await query(
      `SELECT b.*, c.name as paciente_name, c.phone as paciente_phone, s.name as procedimento_name, st.name as dentista_name
       FROM agendamentos b LEFT JOIN pacientes c ON c.id = b.paciente_id AND c.tenant_id = b.tenant_id
       LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id LEFT JOIN dentistas st ON st.id = b.dentista_id AND st.tenant_id = b.tenant_id
       WHERE b.tenant_id = ? AND b.paciente_id = ? ORDER BY b.scheduled_date DESC, b.start_time DESC`,
      [tenant, pacienteId],
    );
  } else {
    rows = await query(
      `SELECT b.*, c.name as paciente_name, c.phone as paciente_phone, s.name as procedimento_name, st.name as dentista_name
       FROM agendamentos b LEFT JOIN pacientes c ON c.id = b.paciente_id AND c.tenant_id = b.tenant_id
       LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id LEFT JOIN dentistas st ON st.id = b.dentista_id AND st.tenant_id = b.tenant_id
       WHERE b.tenant_id = ? ORDER BY b.scheduled_date DESC, b.start_time DESC LIMIT 200`,
      [tenant],
    );
  }
  if (status) rows = rows.filter((r: { status: string }) => r.status === status);
  return c.json({ agendamentos: rows });
});

ownerRoutes.get("/api/owner/agendamentos/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const booking = await getBooking(tenant, Number(c.req.param("id")));
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  const prontuario = await query(
    "SELECT * FROM prontuario WHERE tenant_id = ? AND agendamento_id = ?",
    [tenant, booking.id],
  );
  return c.json({ ...booking, prontuario });
});

ownerRoutes.post("/api/owner/agendamentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const plano = await situacaoPlano(tenant);
  if (!plano.pode_criar_consulta) {
    return c.json({ error: MSG_PAUSADO_PAINEL, codigo: "limite_mes", plano }, 402);
  }
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; procedimento_id?: number;
    dentista_id?: number; data?: string; hora?: string; observacoes?: string;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const result = await createBooking(
    {
      tenant,
      nome: body.nome ?? "",
      telefone: body.telefone ?? "",
      email: body.email ?? "",
      procedimentoId: Number(body.procedimento_id ?? 0),
      dentistaId: Number(body.dentista_id ?? 0),
      data: String(body.data ?? ""),
      hora: String(body.hora ?? ""),
      observacoes: body.observacoes ?? "",
      // O termo é do paciente: o painel nunca marca como aceito por ele.
      termoAceito: false,
      origem: "painel",
    },
    (c.env ?? {}) as Record<string, unknown>,
  );
  if (!result.ok) return c.json({ error: result.error }, 400);
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const apt = await carregarAgendamentoFila(tenant, result.bookingId!);
  if (apt) await gerarFilaParaAgendamento(tenant, shopName, apt, settings.lembrete_janelas);
  return c.json({ ok: true, identifier: result.identifier }, 201);
});

ownerRoutes.patch("/api/owner/agendamentos/:id/status", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as {
    status?: string; forma_pagamento?: string; dente_regiao?: string;
    observacoes_prontuario?: string; retorno_dias?: number; retorno_data?: string;
  } | null;
  const to = String(body?.status ?? "");
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  if (!canTransition(booking.status, to)) {
    return c.json({ error: `Não dá para mudar de ${booking.status} para ${to}.` }, 400);
  }
  if (to === "concluido") {
    const result = await concluirConsulta(tenant, id, {
      formaPagamento: String(body?.forma_pagamento ?? ""),
      denteRegiao: body?.dente_regiao,
      observacoesProntuario: body?.observacoes_prontuario,
      retornoDias: body?.retorno_dias,
      retornoData: body?.retorno_data,
    }, (c.env ?? {}) as Record<string, unknown>);
    if (!result.ok) return c.json({ error: result.error }, 400);
    await cancelarFilaPendente(tenant, id);
    if (result.retornoId) {
      const settings = await getSettings(tenant);
      const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
      const apt = await carregarAgendamentoFila(tenant, result.retornoId);
      if (apt) await gerarFilaParaAgendamento(tenant, shopName, apt, settings.lembrete_janelas);
    }
  } else if (to === "cancelado") {
    if (!(await cancelBooking(tenant, id))) return c.json({ error: "Este agendamento não pode mais ser cancelado." }, 409);
    await cancelarFilaPendente(tenant, id);
  } else {
    // Só muda se o status ainda é o que foi lido (outro pedido pode ter
    // cancelado ou concluído no meio).
    const mudou = await run(
      "UPDATE agendamentos SET status = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ? AND status = ?",
      [to, id, tenant, booking.status],
    );
    if (!mudou.changes) return c.json({ error: "O agendamento mudou no meio. Atualize a tela." }, 409);
  }
  const updated = await getBooking(tenant, id);
  return c.json({ ok: true, booking: updated });
});

// A agenda pública nunca gasta o pacote (o telefone não prova quem é): o
// dono aplica o crédito aqui, com o paciente na frente.
ownerRoutes.post("/api/owner/agendamentos/:id/usar-pacote", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const result = await usarCreditoDoPacote(tenantId(c), Number(c.req.param("id")));
  if (!result.ok) return c.json({ error: result.error }, result.error === "Agendamento não encontrado." ? 404 : 400);
  return c.json({ ok: true });
});

ownerRoutes.post("/api/owner/agendamentos/:id/sinal-confirmado", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  if (booking.sinal_status !== "pendente") {
    return c.json({ error: "Este agendamento não tem sinal pendente." }, 400);
  }
  await run(
    "UPDATE agendamentos SET sinal_status = 'confirmado', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [id, tenant],
  );
  return c.json({ ok: true });
});

/* ---------- Cadastros ---------- */

/** Números do cadastro: preço, duração, comissão e pacote nunca negativos (comissão até 100%). */
function numeroInvalido(body: Record<string, unknown>): string | null {
  const limites: Record<string, [number, number]> = {
    price: [0, 1_000_000], duration: [5, 24 * 60], comissao_percent: [0, 100],
    preco: [0, 1_000_000], sessoes_inclusas: [1, 1000], validade_dias: [1, 3650],
  };
  for (const [col, [min, max]] of Object.entries(limites)) {
    if (body[col] === undefined) continue;
    const n = Number(body[col]);
    if (!Number.isFinite(n) || n < min || n > max) return `Valor inválido em ${col}.`;
  }
  return null;
}

function crud(table: string, cols: string[], required: string[], defaults: Record<string, unknown> = {}) {
  const r = new Hono();
  r.get("/", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    await ensureSeeded();
    const tenant = tenantId(c);
    const rows = await query(`SELECT * FROM ${table} WHERE tenant_id = ? ORDER BY id`, [tenant]);
    return c.json({ [table]: rows });
  });
  r.post("/", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return c.json({ error: "Dados inválidos." }, 400);
    for (const col of required) {
      if (body[col] === undefined || body[col] === null || String(body[col]).trim() === "") {
        return c.json({ error: `Informe ${col}.` }, 400);
      }
    }
    const invalido = numeroInvalido(body);
    if (invalido) return c.json({ error: invalido }, 400);
    const values = cols.map((col) => body[col] ?? defaults[col] ?? null);
    const res = await run(
      `INSERT INTO ${table} (tenant_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`,
      [tenant, ...values],
    );
    return c.json({ ok: true, id: Number(res.lastInsertRowid) }, 201);
  });
  r.put("/:id", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return c.json({ error: "Dados inválidos." }, 400);
    const sets = cols.filter((col) => body[col] !== undefined).map((col) => `${col} = ?`);
    if (sets.length === 0) return c.json({ error: "Nada para atualizar." }, 400);
    const invalido = numeroInvalido(body);
    if (invalido) return c.json({ error: invalido }, 400);
    const values = cols.filter((col) => body[col] !== undefined).map((col) => body[col]);
    const res = await run(
      `UPDATE ${table} SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
      [...values, Number(c.req.param("id")), tenant],
    );
    if (!res.changes) return c.json({ error: "Não encontrado." }, 404);
    return c.json({ ok: true });
  });
  r.delete("/:id", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    const res = await run(`DELETE FROM ${table} WHERE id = ? AND tenant_id = ?`, [Number(c.req.param("id")), tenant]);
    if (!res.changes) return c.json({ error: "Não encontrado." }, 404);
    return c.json({ ok: true });
  });
  return r;
}

ownerRoutes.route("/api/owner/dentistas", crud(
  "dentistas",
  ["name", "email", "title", "cro", "color", "comissao_percent"],
  ["name"],
  { email: "", title: "", cro: "", color: "#12663D", comissao_percent: 0 },
));
ownerRoutes.route("/api/owner/procedimentos", crud(
  "procedimentos",
  ["name", "description", "duration", "price", "color", "category", "exige_sinal"],
  ["name"],
  { description: "", color: "#12663D", category: "procedimento", exige_sinal: 0 },
));
ownerRoutes.route("/api/owner/pacotes", crud(
  "pacotes",
  ["nome", "sessoes_inclusas", "preco", "validade_dias", "ativo"],
  ["nome"],
  { preco: 0, validade_dias: 30, ativo: 1 },
));

/* ---------- Pacientes (com número próprio e busca) ---------- */

ownerRoutes.get("/api/owner/pacientes", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const q = String(c.req.query("q") ?? "").trim().toLowerCase();
  let rows = await query(
    "SELECT * FROM pacientes WHERE tenant_id = ? ORDER BY name",
    [tenant],
  );
  if (q) {
    rows = rows.filter((p: { name: string; phone: string; numero: number }) =>
      p.name.toLowerCase().includes(q)
      || String(p.phone).includes(q)
      || String(p.numero) === q,
    );
  }
  return c.json({ pacientes: rows });
});

ownerRoutes.post("/api/owner/pacientes", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    name?: string; email?: string; phone?: string; alergias?: string; observacoes?: string;
  } | null;
  if (!body?.name?.trim() || !body?.phone?.trim()) {
    return c.json({ error: "Informe nome e telefone." }, 400);
  }
  const numero = await nextPacienteNumero(tenant);
  const res = await run(
    "INSERT INTO pacientes (tenant_id, numero, name, email, phone, alergias, observacoes) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [tenant, numero, body.name.trim(), (body.email ?? "").trim(), digitsOnly(body.phone),
     (body.alergias ?? "").trim(), (body.observacoes ?? "").trim()],
  );
  return c.json({ ok: true, id: Number(res.lastInsertRowid), numero }, 201);
});

ownerRoutes.put("/api/owner/pacientes/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const cols = ["name", "email", "phone", "alergias", "observacoes", "nao_receber_whatsapp"];
  const sets = cols.filter((col) => body[col] !== undefined).map((col) => `${col} = ?`);
  if (sets.length === 0) return c.json({ error: "Nada para atualizar." }, 400);
  // Telefone só com dígitos, como a agenda pública procura: senão o mesmo
  // paciente vira dois cadastros (prontuário num, agenda no outro).
  const values = cols.filter((col) => body[col] !== undefined)
    .map((col) => (col === "phone" ? digitsOnly(String(body[col] ?? "")) : body[col]));
  const res = await run(
    `UPDATE pacientes SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
    [...values, Number(c.req.param("id")), tenant],
  );
  if (!res.changes) return c.json({ error: "Paciente não encontrado." }, 404);
  return c.json({ ok: true });
});

ownerRoutes.get("/api/owner/pacientes/:id/prontuario", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const pacienteId = Number(c.req.param("id"));
  const paciente = await get("SELECT * FROM pacientes WHERE id = ? AND tenant_id = ?", [pacienteId, tenant]);
  if (!paciente) return c.json({ error: "Paciente não encontrado." }, 404);
  const entradas = await query(
    "SELECT * FROM prontuario WHERE tenant_id = ? AND paciente_id = ? ORDER BY data_atendimento DESC, id DESC",
    [tenant, pacienteId],
  );
  return c.json({ paciente, prontuario: entradas });
});

ownerRoutes.post("/api/owner/pacientes/:id/pacote", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const pacienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { pacote_id?: number; forma_pagamento?: string } | null;
  const pacoteId = Number(body?.pacote_id ?? 0);
  const forma = String(body?.forma_pagamento ?? "").trim();
  if (!Number.isInteger(pacoteId) || pacoteId <= 0) return c.json({ error: "Escolha o pacote." }, 400);
  if (!forma) return c.json({ error: "Informe a forma de pagamento." }, 400);
  const paciente = await get<{ id: number }>("SELECT id FROM pacientes WHERE id = ? AND tenant_id = ?", [pacienteId, tenant]);
  if (!paciente) return c.json({ error: "Paciente não encontrado." }, 404);
  const pacote = await get<{ id: number; sessoes_inclusas: number; validade_dias: number }>(
    "SELECT id, sessoes_inclusas, validade_dias FROM pacotes WHERE id = ? AND tenant_id = ?", [pacoteId, tenant],
  );
  if (!pacote) return c.json({ error: "Pacote não encontrado." }, 404);
  const hoje = todayISO();
  // Dia de Brasília (o toISOString dava o dia UTC: um a mais entre 21h e 24h).
  const valido = hojeLocal(new Date(Date.now() + pacote.validade_dias * 24 * 60 * 60 * 1000));
  await run(
    "INSERT INTO pacotes_pacientes (tenant_id, paciente_id, pacote_id, creditos_restantes, comprado_em, valido_ate, forma_pagamento) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [tenant, pacienteId, pacoteId, pacote.sessoes_inclusas, hoje, valido, forma],
  );
  return c.json({ ok: true }, 201);
});

ownerRoutes.get("/api/owner/pacientes/:id/pacotes", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const rows = await query(
    `SELECT pa.*, p.nome as pacote_nome FROM pacotes_pacientes pa
     LEFT JOIN pacotes p ON p.id = pa.pacote_id AND p.tenant_id = pa.tenant_id
     WHERE pa.tenant_id = ? AND pa.paciente_id = ? ORDER BY pa.comprado_em DESC`,
    [tenant, Number(c.req.param("id"))],
  );
  return c.json({ pacotes: rows });
});

ownerRoutes.post("/api/owner/pacientes/:id/opt-out", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const pacienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { nao_receber_whatsapp?: boolean } | null;
  const res = await run(
    "UPDATE pacientes SET nao_receber_whatsapp = ? WHERE id = ? AND tenant_id = ?",
    [body?.nao_receber_whatsapp ? 1 : 0, pacienteId, tenant],
  );
  if (!res.changes) return c.json({ error: "Paciente não encontrado." }, 404);
  return c.json({ ok: true });
});

/* ---------- Direitos do titular (LGPD): exportar e excluir ---------- */

/**
 * Todos os dados de UM paciente deste consultório, num JSON para baixar:
 * cadastro, agendamentos (com o consentimento registrado), prontuário,
 * pacotes, mensagens e lembretes. É o que o dono entrega quando o titular
 * pede acesso ou portabilidade.
 */
ownerRoutes.get("/api/owner/pacientes/:id/exportar", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const pacienteId = Number(c.req.param("id"));
  const paciente = await get<{ id: number; numero: number }>(
    "SELECT * FROM pacientes WHERE id = ? AND tenant_id = ?", [pacienteId, tenant],
  );
  if (!paciente) return c.json({ error: "Paciente não encontrado." }, 404);
  const agendamentos = await query(
    `SELECT b.*, s.name as procedimento_name, st.name as dentista_name
     FROM agendamentos b
     LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id
     LEFT JOIN dentistas st ON st.id = b.dentista_id AND st.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.paciente_id = ? ORDER BY b.scheduled_date, b.start_time`,
    [tenant, pacienteId],
  );
  const prontuario = await query(
    "SELECT * FROM prontuario WHERE tenant_id = ? AND paciente_id = ? ORDER BY data_atendimento, id",
    [tenant, pacienteId],
  );
  const pacotes = await query(
    `SELECT pa.*, p.nome as pacote_nome FROM pacotes_pacientes pa
     LEFT JOIN pacotes p ON p.id = pa.pacote_id AND p.tenant_id = pa.tenant_id
     WHERE pa.tenant_id = ? AND pa.paciente_id = ? ORDER BY pa.comprado_em, pa.id`,
    [tenant, pacienteId],
  );
  const mensagens = await query(
    `SELECT e.id, e.status, e.enviado_em, e.created_at, m.titulo, m.mensagem
     FROM mensagem_envios e
     LEFT JOIN mensagens_agendadas m ON m.id = e.mensagem_id AND m.tenant_id = e.tenant_id
     WHERE e.tenant_id = ? AND e.paciente_id = ? ORDER BY e.id`,
    [tenant, pacienteId],
  );
  const lembretes = await query(
    `SELECT f.* FROM lembretes_fila f
     JOIN agendamentos a ON a.id = f.agendamento_id AND a.tenant_id = f.tenant_id
     WHERE f.tenant_id = ? AND a.paciente_id = ? ORDER BY f.id`,
    [tenant, pacienteId],
  );
  const settings = await getSettings(tenant);
  const dados = {
    exportado_em: new Date().toISOString(),
    controlador: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined),
    operador: "facin.app",
    paciente,
    agendamentos,
    prontuario,
    pacotes,
    mensagens,
    lembretes,
  };
  return new Response(JSON.stringify(dados, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="paciente-${paciente.numero || paciente.id}.json"`,
      "cache-control": "no-store",
    },
  });
});

/**
 * Exclui o paciente e TODOS os registros dele neste consultório:
 * prontuário, agendamentos, lembretes, envios de mensagem e pacotes. O
 * contador de uso do plano (uso_mensal) fica, porque só guarda o número do
 * agendamento, sem dado pessoal, e não pode zerar o limite do mês.
 */
ownerRoutes.delete("/api/owner/pacientes/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const pacienteId = Number(c.req.param("id"));
  const paciente = await get<{ id: number }>(
    "SELECT id FROM pacientes WHERE id = ? AND tenant_id = ?", [pacienteId, tenant],
  );
  if (!paciente) return c.json({ error: "Paciente não encontrado." }, 404);
  await run("DELETE FROM prontuario WHERE tenant_id = ? AND paciente_id = ?", [tenant, pacienteId]);
  await run(
    `DELETE FROM lembretes_fila WHERE tenant_id = ? AND agendamento_id IN
       (SELECT id FROM agendamentos WHERE tenant_id = ? AND paciente_id = ?)`,
    [tenant, tenant, pacienteId],
  );
  await run("DELETE FROM mensagem_envios WHERE tenant_id = ? AND paciente_id = ?", [tenant, pacienteId]);
  await run("DELETE FROM pacotes_pacientes WHERE tenant_id = ? AND paciente_id = ?", [tenant, pacienteId]);
  await run("DELETE FROM agendamentos WHERE tenant_id = ? AND paciente_id = ?", [tenant, pacienteId]);
  await run("DELETE FROM pacientes WHERE id = ? AND tenant_id = ?", [pacienteId, tenant]);
  return c.json({ ok: true });
});
