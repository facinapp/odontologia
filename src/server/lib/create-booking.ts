/**
 * Criação de agendamento — a regra de negócio central da odontologia.
 *
 * Valida: nome, telefone com DDD, procedimento, dentista, data e hora e,
 * no agendamento público, o termo aceito pelo próprio paciente (gravado com
 * data/hora e versão em `termo_aceito_em`/`termo_versao`). Agendamento
 * criado pelo painel ou retorno NUNCA grava o termo como aceito em nome do
 * paciente. Resolve o paciente pelo telefone (cria quando não existe,
 * com número próprio do consultório). Verifica conflito de horário do
 * dentista pela duração do procedimento. Resolve o pagamento nesta ordem:
 * crédito de pacote válido -> avulso (preço do procedimento).
 *
 * Agenda pública: o telefone não prova quem está do outro lado. Então ela
 * nunca usa crédito de pacote (o dono aplica no painel), nunca troca dados
 * de um paciente já cadastrado e não grava consentimento em nome dele (o
 * termo só fica registrado quando o cadastro nasce ali). Sinal via
 * Pix conforme as configurações e o flag exige_sinal do procedimento, na
 * chave Pix do próprio consultório (sem chave, o agendamento segue com
 * sinal_status=isento). FACIN_PIX_* do Worker só vale para o tenant piloto.
 */
import { get, query, run } from "../db.ts";
import { digitsOnly, isValidDateBR, isValidTimeBR, isValidPhoneBR, minutesToTime } from "../../shared/format.ts";
import { nextBookingIdentifier } from "./identifiers.ts";
import { getSettings, horarioDoDia, isFolga, pixDaLoja, nomeDaLoja, type Settings } from "./settings.ts";
import { dentistaOcupado, getBooking, calcularComissao } from "./bookings.ts";
import { calcularSinal } from "./retencao.ts";
import { buildPixPayload } from "../core/pix.ts";
import { nextPacienteNumero } from "../seed.ts";
import { registrarConsultaConcluida } from "./plano.ts";
import { instanteLocal, hojeLocal } from "./fuso.ts";

/** Versão do termo de consentimento mostrado na agenda pública (src/client/public/agendar.tsx). */
export const TERMO_VERSAO = "2026-12";

export interface CreateBookingInput {
  tenant: string;
  nome: string;
  telefone: string;
  email?: string;
  procedimentoId: number;
  dentistaId: number;
  data: string;
  hora: string;
  observacoes?: string;
  /** O paciente marcou o termo na agenda pública. Só vale para origem pública. */
  termoAceito: boolean;
  origem?: string;
  retornoDeId?: number;
  /** Quando true, não rejeita data/hora no passado (usado para retornos marcados). */
  permitirPassado?: boolean;
  /**
   * Limite da agenda pública: roda depois de validar o pedido inteiro e
   * antes de gravar, para erro de formulário ou horário ocupado não contar.
   * Devolve os segundos de espera (0 = segue).
   */
  limite?: () => Promise<number>;
}

export interface CreateBookingResult {
  ok: boolean;
  error?: string;
  /** Segundos de espera quando o limite público barrou o pedido. */
  espera?: number;
  bookingId?: number;
  identifier?: string;
  pacienteId?: number;
  creditoOrigem?: string;
  total?: number;
  sinalValor?: number;
  sinalPix?: string;
  pixPayload?: string;
}

interface ProcedimentoRow {
  id: number;
  name: string;
  duration: number;
  price: number;
  exige_sinal: number;
}

interface DentistaRow {
  id: number;
  name: string;
  comissao_percent: number;
}

/** O horário (hora de Brasília) já passou? */
export function isPastDateTime(dateISO: string, timeHHMM: string, now: Date): boolean {
  return instanteLocal(dateISO, timeHHMM) < now.getTime();
}

/** Pacote válido do paciente com créditos (o mais antigo primeiro). */
async function pacoteComCredito(tenant: string, pacienteId: number, hojeISO: string): Promise<{ id: number; creditos_restantes: number } | null> {
  const rows = await query<{ id: number; creditos_restantes: number }>(
    `SELECT id, creditos_restantes FROM pacotes_pacientes
     WHERE tenant_id = ? AND paciente_id = ? AND creditos_restantes > 0 AND valido_ate >= ?
     ORDER BY comprado_em ASC, id ASC LIMIT 1`,
    [tenant, pacienteId, hojeISO],
  );
  return rows[0] ?? null;
}

export async function createBooking(
  input: CreateBookingInput,
  env: Record<string, unknown>,
  now: Date = new Date(),
): Promise<CreateBookingResult> {
  const tenant = input.tenant;
  const nome = (input.nome ?? "").trim();
  const telefone = digitsOnly(input.telefone ?? "");
  if (nome.length < 2) return { ok: false, error: "Informe o nome completo." };
  if (!isValidPhoneBR(telefone)) return { ok: false, error: "Informe o telefone com DDD." };
  const publico = (input.origem ?? "agendamento_publico") === "agendamento_publico";
  if (publico && input.termoAceito !== true) {
    return { ok: false, error: "É preciso aceitar o termo de responsabilidade e de uso dos dados." };
  }
  // Só o próprio paciente aceita o termo, na agenda pública. O painel e o
  // retorno não gravam consentimento em nome dele.
  let termoAceito = publico && input.termoAceito === true;
  if (!Number.isInteger(input.procedimentoId) || input.procedimentoId <= 0) {
    return { ok: false, error: "Escolha o procedimento." };
  }
  if (!Number.isInteger(input.dentistaId) || input.dentistaId <= 0) {
    return { ok: false, error: "Escolha o dentista." };
  }
  if (!isValidDateBR(input.data)) return { ok: false, error: "Data inválida." };
  if (!isValidTimeBR(input.hora)) return { ok: false, error: "Hora inválida." };

  const procedimento = await get<ProcedimentoRow>(
    "SELECT id, name, duration, price, exige_sinal FROM procedimentos WHERE id = ? AND tenant_id = ?",
    [input.procedimentoId, tenant],
  );
  if (!procedimento) return { ok: false, error: "Procedimento não encontrado." };
  const dentista = await get<DentistaRow>(
    "SELECT id, name, comissao_percent FROM dentistas WHERE id = ? AND tenant_id = ?",
    [input.dentistaId, tenant],
  );
  if (!dentista) return { ok: false, error: "Dentista não encontrado." };

  const settings: Settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, input.data);
  if (!dia) return { ok: false, error: "O consultório não abre neste dia." };
  if (input.hora < dia.inicio || input.hora >= dia.fim) {
    return { ok: false, error: `Horário fora do funcionamento (${dia.inicio} às ${dia.fim}).` };
  }
  const fimHora = minutesToTime(
    Number(input.hora.slice(0, 2)) * 60 + Number(input.hora.slice(3, 5)) + procedimento.duration,
  );
  if (fimHora > dia.fim) return { ok: false, error: "O procedimento termina depois do fechamento." };
  if (await isFolga(tenant, dentista.id, input.data)) {
    return { ok: false, error: "O dentista não atende neste dia." };
  }
  if (!input.permitirPassado) {
    if (isPastDateTime(input.data, input.hora, now)) {
      return { ok: false, error: "Escolha um horário no futuro." };
    }
    const antecedenciaMs = settings.antecedencia_minima_min * 60 * 1000;
    if (instanteLocal(input.data, input.hora) - now.getTime() < antecedenciaMs) {
      return { ok: false, error: `Agende com pelo menos ${settings.antecedencia_minima_min} min de antecedência.` };
    }
  }
  if (await dentistaOcupado(tenant, dentista.id, input.data, input.hora, fimHora)) {
    return { ok: false, error: "Este horário invade outra consulta do dentista." };
  }
  if (input.limite) {
    const espera = await input.limite();
    if (espera > 0) return { ok: false, espera };
  }

  let paciente = await get<{ id: number; name: string }>(
    "SELECT id, name FROM pacientes WHERE tenant_id = ? AND phone = ?",
    [tenant, telefone],
  );
  if (!paciente) {
    const numero = await nextPacienteNumero(tenant);
    const res = await run(
      "INSERT INTO pacientes (tenant_id, numero, name, email, phone) VALUES (?, ?, ?, ?, ?)",
      [tenant, numero, nome, (input.email ?? "").trim(), telefone],
    );
    paciente = { id: Number(res.lastInsertRowid), name: nome };
  } else {
    // Paciente já cadastrado. Pela agenda pública, quem digita o telefone de
    // outra pessoa não troca o nome dela nem assina o termo por ela: o
    // consentimento dela é o que já está registrado (ou o que o dono colhe).
    if (publico) termoAceito = false;
    else if (paciente.name !== nome) {
      // Só o dono corrige o nome de um paciente já cadastrado.
      await run("UPDATE pacientes SET name = ? WHERE id = ? AND tenant_id = ?", [nome, paciente.id, tenant]);
    }
  }

  const hojeISO = hojeLocal(now);
  let creditoOrigem = "avulso";
  let total = procedimento.price;
  let pacoteUsado: number = 0;
  // Crédito de pacote só pelo painel: na agenda pública, o telefone não
  // prova que é o dono do pacote. Débito atômico (só se ainda há crédito),
  // então dois pedidos ao mesmo tempo não deixam o saldo negativo.
  if (input.origem !== "retorno" && !publico) {
    const pacote = await pacoteComCredito(tenant, paciente.id, hojeISO);
    if (pacote) {
      const debito = await run(
        "UPDATE pacotes_pacientes SET creditos_restantes = creditos_restantes - 1 WHERE id = ? AND tenant_id = ? AND creditos_restantes > 0",
        [pacote.id, tenant],
      );
      if (debito.changes) {
        pacoteUsado = pacote.id;
        creditoOrigem = "pacote";
        total = 0;
      }
    }
  }

  const precisaSinal = procedimento.exige_sinal === 1 || settings.sinal_tipo !== "nenhum";
  const sinalValor = total > 0 && precisaSinal
    ? (procedimento.exige_sinal === 1 && settings.sinal_tipo === "nenhum"
      ? calcularSinal("percentual", 20, total)
      : calcularSinal(settings.sinal_tipo, settings.sinal_valor, total))
    : 0;
  const pix = sinalValor > 0 ? pixDaLoja(settings, tenant, env, await nomeDaLoja(tenant, settings, env)) : null;
  let sinalPix = "";
  let pixPayload = "";
  if (pix) {
    pixPayload = buildPixPayload({ chave: pix.chave, nome: pix.nome, cidade: pix.cidade, valor: sinalValor });
    sinalPix = pixPayload;
  }
  const sinalStatus = sinalValor <= 0 ? "isento" : pixPayload ? "pendente" : "isento";

  const identifier = await nextBookingIdentifier();
  let res: Awaited<ReturnType<typeof run>>;
  const conflito = async () => {
    // Outro pedido pegou o horário no meio: devolve o crédito.
    if (pacoteUsado) {
      await run(
        "UPDATE pacotes_pacientes SET creditos_restantes = creditos_restantes + 1 WHERE id = ? AND tenant_id = ?",
        [pacoteUsado, tenant],
      );
    }
    return { ok: false, error: "Este horário invade outra consulta do dentista." };
  };
  try {
    // Grava só se nenhuma consulta ativa do dentista invade o intervalo, na
    // mesma instrução (a conferência acima é SELECT e depois INSERT: dois
    // pedidos em paralelo, com inícios diferentes que se sobrepõem, passavam
    // os dois). O índice único idx_agendamentos_horario_unico fica de reforço.
    res = await run(
      `INSERT INTO agendamentos (tenant_id, identifier, paciente_id, procedimento_id, dentista_id, scheduled_date, start_time, end_time, status, origem, observacoes, termo_aceito, termo_aceito_em, termo_versao, total, credito_origem, pacote_paciente_id, sinal_valor, sinal_status, sinal_pix, retorno_de_id)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'agendado', ?, ?, ?, ${termoAceito ? "datetime('now')" : "''"}, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM agendamentos WHERE tenant_id = ? AND dentista_id = ? AND scheduled_date = ?
           AND status IN ('agendado', 'confirmado', 'concluido') AND start_time < ? AND end_time > ?
       )`,
      [tenant, identifier, paciente.id, procedimento.id, dentista.id, input.data, input.hora, fimHora,
       input.origem ?? "agendamento_publico", (input.observacoes ?? "").trim(),
       termoAceito ? 1 : 0, termoAceito ? TERMO_VERSAO : "", total, creditoOrigem, pacoteUsado,
       sinalValor, sinalStatus, sinalPix, input.retornoDeId ?? 0,
       tenant, dentista.id, input.data, fimHora, input.hora],
    );
  } catch (err) {
    if (/UNIQUE/i.test(String((err as Error)?.message ?? ""))) return conflito();
    if (pacoteUsado) await conflito();
    throw err;
  }
  if (!res.changes) return conflito();
  const bookingId = Number(res.lastInsertRowid);
  return {
    ok: true,
    bookingId,
    identifier,
    pacienteId: paciente.id,
    creditoOrigem,
    total,
    sinalValor,
    sinalPix,
    pixPayload,
  };
}

/**
 * O dono aplica o crédito de pacote num agendamento (ex.: um que veio da
 * agenda pública, que nunca usa crédito sozinha). Débito atômico; o sinal
 * pendente deixa de ser cobrado.
 */
export async function usarCreditoDoPacote(
  tenant: string, bookingId: number, now: Date = new Date(),
): Promise<{ ok: boolean; error?: string }> {
  const booking = await get<{ id: number; status: string; credito_origem: string; paciente_id: number }>(
    "SELECT id, status, credito_origem, paciente_id FROM agendamentos WHERE id = ? AND tenant_id = ?",
    [bookingId, tenant],
  );
  if (!booking) return { ok: false, error: "Agendamento não encontrado." };
  if (booking.status !== "agendado" && booking.status !== "confirmado") {
    return { ok: false, error: "Só dá para usar o pacote numa consulta agendada ou confirmada." };
  }
  if (booking.credito_origem === "pacote") return { ok: false, error: "Esta consulta já foi paga com o pacote." };
  const pacote = await pacoteComCredito(tenant, booking.paciente_id, hojeLocal(now));
  if (!pacote) return { ok: false, error: "O paciente não tem pacote válido com crédito." };
  const debito = await run(
    "UPDATE pacotes_pacientes SET creditos_restantes = creditos_restantes - 1 WHERE id = ? AND tenant_id = ? AND creditos_restantes > 0",
    [pacote.id, tenant],
  );
  if (!debito.changes) return { ok: false, error: "O paciente não tem pacote válido com crédito." };
  const res = await run(
    `UPDATE agendamentos SET credito_origem = 'pacote', total = 0, pacote_paciente_id = ?,
       sinal_valor = CASE WHEN sinal_status = 'pendente' THEN 0 ELSE sinal_valor END,
       sinal_pix = CASE WHEN sinal_status = 'pendente' THEN '' ELSE sinal_pix END,
       sinal_status = CASE WHEN sinal_status = 'pendente' THEN 'isento' ELSE sinal_status END,
       updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ? AND credito_origem != 'pacote'`,
    [pacote.id, bookingId, tenant],
  );
  if (!res.changes) {
    await run("UPDATE pacotes_pacientes SET creditos_restantes = creditos_restantes + 1 WHERE id = ? AND tenant_id = ?", [pacote.id, tenant]);
    return { ok: false, error: "Esta consulta já foi paga com o pacote." };
  }
  return { ok: true };
}

/** Cancela um agendamento e devolve o crédito do pacote. */
export async function cancelBooking(tenant: string, bookingId: number): Promise<boolean> {
  const booking = await get<{ id: number; status: string; credito_origem: string; paciente_id: number; pacote_paciente_id: number }>(
    "SELECT id, status, credito_origem, paciente_id, pacote_paciente_id FROM agendamentos WHERE id = ? AND tenant_id = ?",
    [bookingId, tenant],
  );
  if (!booking || booking.status === "concluido" || booking.status === "cancelado") return false;
  // Só quem de fato mudou o status estorna: cinco cancelamentos ao mesmo
  // tempo liam "agendado" e cada um devolvia um crédito ao pacote.
  const mudou = await run(
    "UPDATE agendamentos SET status = 'cancelado', updated_at = datetime('now') WHERE id = ? AND tenant_id = ? AND status IN ('agendado', 'confirmado')",
    [bookingId, tenant],
  );
  if (!mudou.changes) return false;
  if (booking.credito_origem === "pacote") {
    // Volta ao pacote que pagou. Agendamentos antigos (sem o id gravado):
    // o pacote mais recente do paciente, como antes.
    const pacote = booking.pacote_paciente_id
      ? await get<{ id: number }>(
        "SELECT id FROM pacotes_pacientes WHERE id = ? AND tenant_id = ? AND paciente_id = ?",
        [booking.pacote_paciente_id, tenant, booking.paciente_id],
      )
      : await get<{ id: number }>(
        `SELECT id FROM pacotes_pacientes WHERE tenant_id = ? AND paciente_id = ?
         ORDER BY comprado_em DESC, id DESC LIMIT 1`,
        [tenant, booking.paciente_id],
      );
    if (pacote) {
      await run(
        "UPDATE pacotes_pacientes SET creditos_restantes = creditos_restantes + 1 WHERE id = ? AND tenant_id = ?",
        [pacote.id, tenant],
      );
    }
  }
  return true;
}

/**
 * Conclui a consulta: grava forma de pagamento, comissão, entrada no
 * prontuário e, se informado, agenda o retorno.
 */
export async function concluirConsulta(
  tenant: string,
  bookingId: number,
  opts: {
    formaPagamento: string;
    denteRegiao?: string;
    observacoesProntuario?: string;
    retornoData?: string;
    retornoDias?: number;
  },
  env: Record<string, unknown> = {},
): Promise<{ ok: boolean; error?: string; retornoId?: number }> {
  const booking = await getBooking(tenant, bookingId);
  if (!booking) return { ok: false, error: "Agendamento não encontrado." };
  if (booking.status !== "confirmado") {
    return { ok: false, error: "Só dá para concluir uma consulta confirmada." };
  }
  const forma = (opts.formaPagamento ?? "").trim();
  if (!forma) return { ok: false, error: "Informe a forma de pagamento para concluir." };

  const dentista = await get<{ comissao_percent: number }>(
    "SELECT comissao_percent FROM dentistas WHERE id = ? AND tenant_id = ?",
    [booking.dentista_id, tenant],
  );
  const comissao = calcularComissao(booking.total, dentista?.comissao_percent ?? 0);
  // Condicional: dois "concluir" ao mesmo tempo não gravam dois prontuários,
  // dois retornos nem contam a consulta duas vezes no plano.
  const mudou = await run(
    "UPDATE agendamentos SET status = 'concluido', forma_pagamento = ?, comissao_valor = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ? AND status = 'confirmado'",
    [forma, comissao, bookingId, tenant],
  );
  if (!mudou.changes) return { ok: false, error: "Só dá para concluir uma consulta confirmada." };
  await registrarConsultaConcluida(tenant, bookingId);

  let retornoData = (opts.retornoData ?? "").trim();
  if (!retornoData && Number.isInteger(opts.retornoDias) && (opts.retornoDias ?? 0) > 0) {
    const base = new Date(`${booking.scheduled_date}T12:00:00`);
    base.setDate(base.getDate() + Number(opts.retornoDias));
    const p = (n: number) => String(n).padStart(2, "0");
    retornoData = `${base.getFullYear()}-${p(base.getMonth() + 1)}-${p(base.getDate())}`;
  }

  await run(
    `INSERT INTO prontuario (tenant_id, paciente_id, agendamento_id, procedimento_id, dentista_id, procedimento_nome, dentista_nome, data_atendimento, dente_regiao, observacoes, retorno_data)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tenant, booking.paciente_id, booking.id, booking.procedimento_id, booking.dentista_id,
      booking.procedimento_name, booking.dentista_name, booking.scheduled_date,
      (opts.denteRegiao ?? "").trim(),
      // Observação da agenda pública é texto de quem digitou o telefone, não
      // registro clínico: só entra no prontuário se o dono escrever.
      (opts.observacoesProntuario ?? (booking.origem === "agendamento_publico" ? "" : booking.observacoes) ?? "").trim(),
      retornoData,
    ],
  );

  let retornoId: number | undefined;
  if (retornoData && isValidDateBR(retornoData)) {
    const retorno = await createBooking(
      {
        tenant,
        nome: booking.paciente_name,
        telefone: booking.paciente_phone,
        procedimentoId: booking.procedimento_id,
        dentistaId: booking.dentista_id,
        data: retornoData,
        hora: booking.start_time,
        observacoes: `Retorno da consulta ${booking.identifier}`,
        termoAceito: false,
        origem: "retorno",
        retornoDeId: booking.id,
        permitirPassado: true,
      },
      env,
    );
    if (retorno.ok) retornoId = retorno.bookingId;
  }

  return { ok: true, retornoId };
}
