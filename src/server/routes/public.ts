/**
 * Rotas públicas — agendamento de procedimentos, sem login.
 *
 * Tudo aqui é público por natureza: procedimentos, dentistas, horários,
 * pacotes e o agendamento em si. O tenant vem de `?tenant=` (vitrine) ou
 * do host. Nada aqui toca dado do dono.
 *
 * Dado clínico (prontuário, alergias, observações), telefone, nome e
 * valores do paciente NUNCA saem por aqui: quem sabe o telefone E o código
 * vê só data, hora, procedimento, dentista e status (`agendamentoPublico`).
 * Não existe lista de consultas só pelo telefone.
 *
 * Limites (core/limite.ts, sem bloqueio que dobra): agendar, LIMITE_PUBLICO
 * por IP e consultório (`pub:<tenant>:<ip>`), contado só depois de validar o
 * pedido (erro de formulário ou horário ocupado não pesa); consultar,
 * cancelar e remarcar, LIMITE_CONSULTA por IP e consultório
 * (`consulta:<tenant>:<ip>`). Sem teto por consultório: um teto assim
 * deixaria qualquer um travar a agenda de um consultório de fora.
 *
 * Código do agendamento: só o formato novo, com final aleatório
 * (`AGD-N-XXXXXX`, lib/identifiers.ts). Um código antigo (`AGD-N`) era
 * adivinhável a partir do próprio: a agenda pública manda falar com o
 * consultório, que continua vendo e mexendo nele no painel.
 *
 * Consultório que não existe (sem linha em `tenants` e não é o piloto
 * `default`): 404 antes de ler plano ou gravar qualquer coisa.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { getSettings, horarioDoDia, isFolga, nomeDaLoja, pixDaLoja } from "../lib/settings.ts";
import { createBooking, cancelBooking, isPastDateTime } from "../lib/create-booking.ts";
import { getBookingByIdentifier, dentistaOcupado, type BookingRow } from "../lib/bookings.ts";
import { carregarAgendamentoFila, gerarFilaParaAgendamento, limparFilaPendente } from "../lib/lembretes.ts";
import { digitsOnly, isValidPhoneBR, isValidDateBR, isValidTimeBR, minutesToTime } from "../../shared/format.ts";
import { ensureSeeded } from "../seed.ts";
import { situacaoPlano, MSG_PAUSADO_PUBLICO } from "../lib/plano.ts";
import { PLANO_CONFIG } from "../lib/plano-config.ts";
import { DEFAULT_TENANT } from "../lib/tenancy.ts";
import { instanteLocal } from "../lib/fuso.ts";
import { LIMITE_PUBLICO, LIMITE_CONSULTA, ipDoPedido, tentar, mensagemBloqueio } from "../core/limite.ts";
import { codigoPublicoValido } from "../lib/identifiers.ts";

export const publicRoutes = new Hono();

/** O consultório existe? O piloto `default` sempre; os outros, com linha em `tenants`. */
export async function consultorioExiste(tenant: string): Promise<boolean> {
  if (tenant === DEFAULT_TENANT) return true;
  const row = await get<{ x: number }>("SELECT 1 AS x FROM tenants WHERE tenant_id = ?", [tenant]).catch(() => null);
  return !!row;
}

publicRoutes.use("/api/public/*", async (c, next) => {
  if (!(await consultorioExiste(tenantId(c)))) return c.json({ error: "Consultório não encontrado." }, 404);
  await next();
});

/** Consultar, cancelar ou remarcar: LIMITE_CONSULTA por IP e consultório. 0 = pode seguir. */
async function limiteConsulta(c: Parameters<typeof ipDoPedido>[0], tenant: string): Promise<number> {
  return tentar([[`consulta:${tenant}:${ipDoPedido(c)}`, LIMITE_CONSULTA]]);
}

export const MSG_CODIGO_ANTIGO =
  "Este código é do formato antigo. Para ver, cancelar ou remarcar esta consulta, fale com o consultório.";

/** O que uma rota aberta pode mostrar de um agendamento: data, hora,
 * procedimento, dentista, status e o código. Nada de prontuário,
 * observações, telefone, nome ou valores do paciente. */
export function agendamentoPublico(b: BookingRow | null) {
  if (!b) return null;
  return {
    identifier: String(b.identifier ?? ""),
    scheduled_date: String(b.scheduled_date ?? ""),
    start_time: String(b.start_time ?? ""),
    end_time: String(b.end_time ?? ""),
    status: String(b.status ?? ""),
    procedimento_name: String(b.procedimento_name ?? ""),
    dentista_name: String(b.dentista_name ?? ""),
  };
}

publicRoutes.get("/api/public/loja", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const plano = await situacaoPlano(tenant);
  return c.json({
    tenant,
    nome: shopName,
    whatsapp: settings.whatsapp,
    endereco: settings.endereco,
    horarios: settings.horarios,
    pix: {
      configurado: pixDaLoja(settings, tenant, c.env as Record<string, unknown> | undefined, shopName) !== null,
    },
    marca_facin: plano.marca_facin,
    marca_atribuicao: plano.marca_facin ? PLANO_CONFIG.marcaAtribuicao : "",
  });
});

publicRoutes.get("/api/public/procedimentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, name, description, duration, price, color, category, exige_sinal FROM procedimentos WHERE tenant_id = ? ORDER BY name",
    [tenant],
  );
  return c.json({ procedimentos: rows });
});

publicRoutes.get("/api/public/dentistas", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, name, title, cro, color FROM dentistas WHERE tenant_id = ? ORDER BY name",
    [tenant],
  );
  return c.json({ dentistas: rows });
});

publicRoutes.get("/api/public/pacotes", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, nome, sessoes_inclusas, preco, validade_dias FROM pacotes WHERE tenant_id = ? AND ativo = 1 ORDER BY preco",
    [tenant],
  );
  return c.json({ pacotes: rows });
});

/**
 * Horários livres de um dia, para um procedimento e um dentista.
 * `dentista_id=0` = qualquer dentista: o slot vale quando algum dentista
 * está livre no intervalo da duração do procedimento.
 *
 * Carrega folgas e consultas do dia em lote (sem N+1 por slot).
 */
publicRoutes.get("/api/public/disponibilidade", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const procedimentoId = Number(c.req.query("procedimento_id") ?? 0);
  const dentistaId = Number(c.req.query("dentista_id") ?? 0);
  const data = c.req.query("data") ?? "";
  if (!Number.isInteger(procedimentoId) || procedimentoId <= 0) {
    return c.json({ error: "Escolha o procedimento." }, 400);
  }
  if (!isValidDateBR(data)) return c.json({ error: "Data inválida." }, 400);
  const procedimento = await get<{ id: number; name: string; duration: number; price: number }>(
    "SELECT id, name, duration, price FROM procedimentos WHERE id = ? AND tenant_id = ?",
    [procedimentoId, tenant],
  );
  if (!procedimento) return c.json({ error: "Procedimento não encontrado." }, 404);
  const settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, data);
  if (!dia) return c.json({ procedimento, data, horarios: [] });
  const dentistas = dentistaId > 0
    ? await query<{ id: number; name: string }>(
        "SELECT id, name FROM dentistas WHERE id = ? AND tenant_id = ?", [dentistaId, tenant],
      )
    : await query<{ id: number; name: string }>(
        "SELECT id, name FROM dentistas WHERE tenant_id = ? ORDER BY name", [tenant],
      );
  if (dentistas.length === 0) return c.json({ error: "Dentista não encontrado." }, 404);

  const weekday = (() => {
    const [y, m, d] = data.split("-").map(Number);
    return new Date(y, m - 1, d, 12).getDay();
  })();
  const dentistaIds = dentistas.map((d) => d.id);
  const placeholders = dentistaIds.map(() => "?").join(", ");
  const folgasRows = dentistaIds.length === 0 ? [] : await query<{ dentista_id: number; dia_semana: number }>(
    `SELECT dentista_id, dia_semana FROM folgas_dentista
     WHERE tenant_id = ? AND dentista_id IN (${placeholders})`,
    [tenant, ...dentistaIds],
  );
  const folgasPorDentista = new Map<number, Set<number>>();
  for (const row of folgasRows) {
    const set = folgasPorDentista.get(row.dentista_id) ?? new Set<number>();
    set.add(row.dia_semana);
    folgasPorDentista.set(row.dentista_id, set);
  }
  const ocupados = dentistaIds.length === 0 ? [] : await query<{
    dentista_id: number; start_time: string; end_time: string;
  }>(
    `SELECT dentista_id, start_time, end_time FROM agendamentos
     WHERE tenant_id = ? AND scheduled_date = ?
       AND status IN ('agendado', 'confirmado', 'concluido')
       AND dentista_id IN (${placeholders})`,
    [tenant, data, ...dentistaIds],
  );
  const ocupadosPorDentista = new Map<number, Array<{ start_time: string; end_time: string }>>();
  for (const row of ocupados) {
    const list = ocupadosPorDentista.get(row.dentista_id) ?? [];
    list.push({ start_time: row.start_time, end_time: row.end_time });
    ocupadosPorDentista.set(row.dentista_id, list);
  }

  const agora = Date.now();
  const antecedenciaMs = settings.antecedencia_minima_min * 60 * 1000;
  const inicioMin = Number(dia.inicio.slice(0, 2)) * 60 + Number(dia.inicio.slice(3, 5));
  const fimMin = Number(dia.fim.slice(0, 2)) * 60 + Number(dia.fim.slice(3, 5));
  const passo = Math.max(15, settings.intervalo_min);
  const horarios: Array<{ hora: string; dentistas: Array<{ id: number; name: string }> }> = [];
  for (let start = inicioMin; start + procedimento.duration <= fimMin; start += passo) {
    const hora = minutesToTime(start);
    const fimHora = minutesToTime(start + procedimento.duration);
    if (instanteLocal(data, hora) - agora < antecedenciaMs) continue;
    const livres: Array<{ id: number; name: string }> = [];
    for (const dent of dentistas) {
      if (folgasPorDentista.get(dent.id)?.has(weekday)) continue;
      const conflitos = ocupadosPorDentista.get(dent.id) ?? [];
      const invade = conflitos.some((c) => c.start_time < fimHora && c.end_time > hora);
      if (invade) continue;
      livres.push(dent);
    }
    if (livres.length > 0) horarios.push({ hora, dentistas: livres });
  }
  return c.json({ procedimento, data, horarios });
});

publicRoutes.post("/api/public/agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; procedimento_id?: number;
    dentista_id?: number; data?: string; hora?: string; observacoes?: string;
    termo_aceito?: boolean;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const plano = await situacaoPlano(tenant);
  if (!plano.pode_criar_consulta) {
    return c.json({ error: MSG_PAUSADO_PUBLICO, codigo: "agenda_cheia" }, 409);
  }
  let dentistaId = Number(body.dentista_id ?? 0);
  const procedimentoId = Number(body.procedimento_id ?? 0);
  if (dentistaId === 0) {
    const procedimento = await get<{ duration: number }>(
      "SELECT duration FROM procedimentos WHERE id = ? AND tenant_id = ?", [procedimentoId, tenant],
    );
    if (!procedimento) return c.json({ error: "Escolha o procedimento." }, 400);
    const hora = String(body.hora ?? "");
    const fimHora = minutesToTime(
      Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5)) + procedimento.duration,
    );
    const dentistas = await query<{ id: number }>(
      "SELECT id FROM dentistas WHERE tenant_id = ? ORDER BY id", [tenant],
    );
    let escolhido = 0;
    for (const dent of dentistas) {
      if (await isFolga(tenant, dent.id, String(body.data ?? ""))) continue;
      if (await dentistaOcupado(tenant, dent.id, String(body.data ?? ""), hora, fimHora)) continue;
      escolhido = dent.id;
      break;
    }
    if (!escolhido) return c.json({ error: "Sem horário livre neste intervalo." }, 409);
    dentistaId = escolhido;
  }
  const result = await createBooking(
    {
      tenant,
      nome: body.nome ?? "",
      telefone: body.telefone ?? "",
      email: body.email ?? "",
      procedimentoId,
      dentistaId,
      data: String(body.data ?? ""),
      hora: String(body.hora ?? ""),
      observacoes: body.observacoes ?? "",
      termoAceito: body.termo_aceito === true,
      origem: "agendamento_publico",
      limite: () => tentar([[`pub:${tenant}:${ipDoPedido(c)}`, LIMITE_PUBLICO]]),
    },
    (c.env ?? {}) as Record<string, unknown>,
  );
  if (result.espera) return c.json({ error: mensagemBloqueio(result.espera) }, 429);
  if (!result.ok) return c.json({ error: result.error }, 400);
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const apt = await carregarAgendamentoFila(tenant, result.bookingId!);
  if (apt) await gerarFilaParaAgendamento(tenant, shopName, apt, settings.lembrete_janelas);
  const booking = await getBookingByIdentifier(tenant, result.identifier!);
  return c.json({
    ok: true,
    identifier: result.identifier,
    credito_origem: result.creditoOrigem,
    total: result.total,
    sinal_valor: result.sinalValor,
    sinal_pix: result.sinalPix ?? "",
    pix_payload: result.pixPayload ?? "",
    booking: agendamentoPublico(booking),
  }, 201);
});

/**
 * Consulta de UM agendamento: exige o código E o telefone (os dois). Não há
 * lista por telefone: quem sabe só o telefone de alguém não descobre que ele
 * é paciente, nem o procedimento, nem as datas.
 */
publicRoutes.get("/api/public/meus-agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const espera = await limiteConsulta(c, tenant);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const telefone = digitsOnly(c.req.query("telefone") ?? "");
  const codigo = String(c.req.query("codigo") ?? "").trim().toUpperCase();
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  if (!codigo) return c.json({ error: "Informe o código do agendamento, que aparece na confirmação." }, 400);
  if (!codigoPublicoValido(codigo)) return c.json({ error: MSG_CODIGO_ANTIGO, codigo: "codigo_antigo" }, 400);
  const booking = await getBookingByIdentifier(tenant, codigo);
  if (!booking || booking.paciente_phone !== telefone) return c.json({ agendamentos: [] });
  return c.json({ agendamentos: [agendamentoPublico(booking)] });
});

publicRoutes.post("/api/public/agendamentos/:id/cancelar", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const espera = await limiteConsulta(c, tenant);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const identifier = String(c.req.param("id") ?? "").trim().toUpperCase();
  const body = await c.req.json().catch(() => null) as { telefone?: string } | null;
  const telefone = digitsOnly(body?.telefone ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  if (!codigoPublicoValido(identifier)) return c.json({ error: MSG_CODIGO_ANTIGO, codigo: "codigo_antigo" }, 400);
  const booking = await getBookingByIdentifier(tenant, identifier);
  if (!booking || booking.paciente_phone !== telefone) {
    return c.json({ error: "Agendamento não encontrado." }, 404);
  }
  if (booking.status === "concluido" || booking.status === "cancelado") {
    return c.json({ error: "Este agendamento não pode ser cancelado." }, 400);
  }
  if (!(await cancelBooking(tenant, booking.id))) {
    return c.json({ error: "Este agendamento não pode ser cancelado." }, 400);
  }
  return c.json({ ok: true });
});

publicRoutes.post("/api/public/agendamentos/:id/remarcar", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const espera = await limiteConsulta(c, tenant);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const identifier = String(c.req.param("id") ?? "").trim().toUpperCase();
  const body = await c.req.json().catch(() => null) as {
    telefone?: string; data?: string; hora?: string; dentista_id?: number;
  } | null;
  const telefone = digitsOnly(body?.telefone ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  if (!codigoPublicoValido(identifier)) return c.json({ error: MSG_CODIGO_ANTIGO, codigo: "codigo_antigo" }, 400);
  if (!isValidDateBR(String(body?.data ?? ""))) return c.json({ error: "Data inválida." }, 400);
  const booking = await getBookingByIdentifier(tenant, identifier);
  if (!booking || booking.paciente_phone !== telefone) {
    return c.json({ error: "Agendamento não encontrado." }, 404);
  }
  if (booking.status === "concluido" || booking.status === "cancelado") {
    return c.json({ error: "Este agendamento não pode ser remarcado." }, 400);
  }
  const dentistaId = Number(body?.dentista_id ?? booking.dentista_id);
  // O dentista do corpo tem de ser deste consultório.
  const dentista = await get<{ id: number }>(
    "SELECT id FROM dentistas WHERE id = ? AND tenant_id = ?", [dentistaId, tenant],
  );
  if (!dentista) return c.json({ error: "Dentista não encontrado." }, 400);
  if (!isValidTimeBR(String(body?.hora ?? ""))) return c.json({ error: "Hora inválida." }, 400);
  if (isPastDateTime(String(body!.data), String(body!.hora), new Date())) {
    return c.json({ error: "Escolha um horário no futuro." }, 400);
  }
  const procedimento = await get<{ duration: number }>(
    "SELECT duration FROM procedimentos WHERE id = ? AND tenant_id = ?", [booking.procedimento_id, tenant],
  );
  if (!procedimento) return c.json({ error: "Procedimento não encontrado." }, 404);
  const settings = await getSettings(tenant);
  if (instanteLocal(String(body!.data), String(body!.hora)) - Date.now() < settings.antecedencia_minima_min * 60 * 1000) {
    return c.json({ error: `Remarque com pelo menos ${settings.antecedencia_minima_min} min de antecedência.` }, 400);
  }
  const dia = horarioDoDia(settings, String(body!.data));
  if (!dia) return c.json({ error: "O consultório não abre neste dia." }, 400);
  const hora = String(body!.hora ?? "");
  if (hora < dia.inicio || hora >= dia.fim) return c.json({ error: "Horário fora do funcionamento." }, 400);
  const fimHora = minutesToTime(Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5)) + procedimento.duration);
  if (fimHora > dia.fim) return c.json({ error: "O procedimento termina depois do fechamento." }, 400);
  if (await isFolga(tenant, dentistaId, String(body!.data))) {
    return c.json({ error: "O dentista não atende neste dia." }, 400);
  }
  if (await dentistaOcupado(tenant, dentistaId, String(body!.data), hora, fimHora, booking.id)) {
    return c.json({ error: "Este horário invade outra consulta do dentista." }, 409);
  }
  // Grava só se ainda está ativo e nenhuma outra consulta ativa do dentista
  // invade o horário, na mesma instrução: dois "remarcar" em paralelo para
  // o mesmo horário davam 500 (índice único) ou passavam os dois.
  let mudou;
  try {
    mudou = await run(
      `UPDATE agendamentos SET scheduled_date = ?, start_time = ?, end_time = ?, dentista_id = ?, updated_at = datetime('now')
       WHERE id = ? AND tenant_id = ? AND status IN ('agendado', 'confirmado')
         AND NOT EXISTS (
           SELECT 1 FROM agendamentos o WHERE o.tenant_id = ? AND o.dentista_id = ? AND o.scheduled_date = ?
             AND o.status IN ('agendado', 'confirmado', 'concluido') AND o.start_time < ? AND o.end_time > ? AND o.id != ?
         )`,
      [String(body!.data), hora, fimHora, dentistaId, booking.id, tenant,
       tenant, dentistaId, String(body!.data), fimHora, hora, booking.id],
    );
  } catch (err) {
    if (/UNIQUE/i.test(String((err as Error)?.message ?? ""))) {
      return c.json({ error: "Este horário invade outra consulta do dentista." }, 409);
    }
    throw err;
  }
  if (!mudou.changes) return c.json({ error: "Este horário invade outra consulta do dentista." }, 409);
  await limparFilaPendente(tenant, booking.id);
  const apt = await carregarAgendamentoFila(tenant, booking.id);
  if (apt) {
    await gerarFilaParaAgendamento(
      tenant,
      await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined),
      apt,
      settings.lembrete_janelas,
    );
  }
  const updated = await getBookingByIdentifier(tenant, identifier);
  return c.json({ ok: true, booking: agendamentoPublico(updated) });
});

publicRoutes.get("/api/public/auth-config", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({
    tenant,
    google: true,
    emailSenha: true,
    pin: true,
    shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined),
  });
});

publicRoutes.get("/api/public/tenant", async (c) => {
  const tenant = tenantId(c);
  const row = await get<{ nome: string; whatsapp: string }>(
    "SELECT nome, whatsapp FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  return c.json({ tenant, nome: row?.nome ?? "", whatsapp: row?.whatsapp ?? "" });
});
