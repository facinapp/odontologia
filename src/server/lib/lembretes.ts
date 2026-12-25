/**
 * Fila de WhatsApp MANUAL — padrão de nascimento do facin.
 *
 * NÃO há envio automático aqui: nada de Cloud API, template Meta, cron de
 * envio ou credencial. A fila é uma lista de "toques" do dono: cada linha
 * é uma mensagem pronta que ele envia com 1 toque, abrindo o wa.me no
 * WhatsApp do celular dele, pelo número do próprio consultório, sem custo.
 *
 * Tipos:
 *   - confirmacao: o agendamento acabou de ser criado; aparece na fila
 *     "Confirmar hoje" do painel. Marcar como enviada confirma o
 *     agendamento (agendado -> confirmado).
 *   - lembrete: uma janela antes do horário (padrão 1 dia e 2h antes,
 *     configurável em Configurações). `enviar_apos` é a hora em que o
 *     lembrete entra na lista "Lembretes para enviar".
 *   - retorno: lembrete de retorno marcado na conclusão da consulta.
 *
 * Idempotência: índice único (tenant, agendamento, tipo, janela) — gerar
 * a fila 2x para o mesmo agendamento não duplica nenhuma linha.
 * Anti-spam: só quem tem agendamento entra na fila; paciente com
 * `nao_receber_whatsapp` não gera linha nenhuma; cancelado/concluído
 * cancela as linhas pendentes.
 */
import { get, query, run } from "../db.ts";
import { confirmacaoDonoMessage, waMeLink } from "../../shared/mensagens.ts";
import { reminderMessage } from "./whatsapp.ts";

export type TipoFila = "confirmacao" | "lembrete" | "retorno";

export interface FilaItem {
  id: number;
  agendamento_id: number;
  identifier: string;
  paciente_id: number;
  paciente_name: string;
  paciente_phone: string;
  tipo: TipoFila;
  janela_min: number | null;
  mensagem: string;
  enviar_apos: string;
  status: string;
  whatsapp_link: string;
  scheduled_date: string;
  start_time: string;
}

/** "2027-01-15" + "10:00" menos `minutos` -> "2027-01-14T10:00" (hora local). */
export function dueISO(dateISO: string, startTime: string, minutos: number): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  const [hh, mm] = startTime.split(":").map(Number);
  const dt = new Date(y, m - 1, d, hh, mm - minutos, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}`;
}

/** "2027-01-15T10:00" (hora local) -> Date. */
export function parseLocalISO(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value ?? "");
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

/** A janela já venceu? (enviar_apos <= agora, comparando como texto ISO local). */
export function janelaVencida(enviarApos: string, agora: Date): boolean {
  const p = (n: number) => String(n).padStart(2, "0");
  const agoraISO = `${agora.getFullYear()}-${p(agora.getMonth() + 1)}-${p(agora.getDate())}T${p(agora.getHours())}:${p(agora.getMinutes())}`;
  return enviarApos <= agoraISO;
}

export interface AgendamentoFila {
  id: number;
  identifier: string;
  paciente_id: number;
  paciente_name: string;
  paciente_phone: string;
  dentista_name: string;
  procedimento_name: string;
  scheduled_date: string;
  start_time: string;
  status: string;
  origem: string;
  nao_receber_whatsapp: number;
}

/** Dados do agendamento prontos para montar as mensagens da fila. */
export async function carregarAgendamentoFila(tenant: string, agendamentoId: number): Promise<AgendamentoFila | null> {
  const row = await get<Record<string, unknown>>(
    `SELECT a.id, a.identifier, a.paciente_id, al.name as paciente_name, al.phone as paciente_phone,
            COALESCE(p.name, '') as dentista_name, a.scheduled_date, a.start_time, a.status, a.origem,
            COALESCE(al.nao_receber_whatsapp, 0) as nao_receber_whatsapp,
            COALESCE(pr.name, '') as procedimento_name
     FROM agendamentos a
     LEFT JOIN pacientes al ON al.id = a.paciente_id AND al.tenant_id = a.tenant_id
     LEFT JOIN dentistas p ON p.id = a.dentista_id AND p.tenant_id = a.tenant_id
     LEFT JOIN procedimentos pr ON pr.id = a.procedimento_id AND pr.tenant_id = a.tenant_id
     WHERE a.id = ? AND a.tenant_id = ?`,
    [agendamentoId, tenant],
  );
  if (!row) return null;
  return {
    id: row.id as number,
    identifier: row.identifier as string,
    paciente_id: row.paciente_id as number,
    paciente_name: (row.paciente_name as string) || "",
    paciente_phone: (row.paciente_phone as string) || "",
    dentista_name: (row.dentista_name as string) || "",
    procedimento_name: (row.procedimento_name as string) || "",
    scheduled_date: row.scheduled_date as string,
    start_time: row.start_time as string,
    status: row.status as string,
    origem: (row.origem as string) || "",
    nao_receber_whatsapp: Number(row.nao_receber_whatsapp ?? 0),
  };
}

/**
 * Gera a fila de um agendamento: 1 confirmação + 1 lembrete por janela.
 * Idempotente (INSERT OR IGNORE no índice único) e silenciosa quando o
 * paciente optou por não receber WhatsApp ou o agendamento já foi
 * cancelado/concluído. Devolve quantas linhas a fila tem no total.
 */
export async function gerarFilaParaAgendamento(
  tenant: string, shopName: string, apt: AgendamentoFila, janelasMin: number[],
): Promise<number> {
  if (apt.nao_receber_whatsapp === 1) return 0;
  if (apt.status === "cancelado" || apt.status === "concluido") return 0;
  const base = {
    shopName,
    clientName: apt.paciente_name,
    className: apt.procedimento_name || "procedimento",
    professorName: apt.dentista_name || "a equipe",
    date: apt.scheduled_date,
    startTime: apt.start_time,
  };
  const tipoConfirmacao = apt.origem === "retorno" ? "retorno" : "confirmacao";
  const confirmacao = confirmacaoDonoMessage(base);
  await run(
    `INSERT OR IGNORE INTO lembretes_fila (tenant_id, agendamento_id, tipo, janela_min, mensagem, enviar_apos)
     VALUES (?, ?, ?, 0, ?, datetime('now'))`,
    [tenant, apt.id, tipoConfirmacao, confirmacao],
  );
  for (const janela of janelasMin) {
    const texto = reminderMessage(base);
    await run(
      `INSERT OR IGNORE INTO lembretes_fila (tenant_id, agendamento_id, tipo, janela_min, mensagem, enviar_apos)
       VALUES (?, ?, 'lembrete', ?, ?, ?)`,
      [tenant, apt.id, janela, texto, dueISO(apt.scheduled_date, apt.start_time, janela)],
    );
  }
  const count = await get<{ count: number }>(
    "SELECT COUNT(*) as count FROM lembretes_fila WHERE tenant_id = ? AND agendamento_id = ?",
    [tenant, apt.id],
  );
  return count?.count ?? 0;
}

/** Apaga as linhas pendentes de um agendamento (remarcação: regera depois). */
export async function limparFilaPendente(tenant: string, agendamentoId: number): Promise<void> {
  await run(
    "DELETE FROM lembretes_fila WHERE tenant_id = ? AND agendamento_id = ? AND status = 'pendente'",
    [tenant, agendamentoId],
  );
}

/** Cancela as linhas pendentes (agendamento cancelado ou concluído). */
export async function cancelarFilaPendente(tenant: string, agendamentoId: number): Promise<void> {
  await run(
    "UPDATE lembretes_fila SET status = 'cancelado' WHERE tenant_id = ? AND agendamento_id = ? AND status = 'pendente'",
    [tenant, agendamentoId],
  );
}

/** A fila do tenant, com o link wa.me pronto por item. */
export async function listarFila(tenant: string): Promise<FilaItem[]> {
  const rows = await query<Record<string, unknown>>(
    `SELECT f.id, f.agendamento_id, f.tipo, f.janela_min, f.mensagem, f.enviar_apos, f.status,
            a.identifier, a.paciente_id, a.scheduled_date, a.start_time,
            al.name as paciente_name, al.phone as paciente_phone
     FROM lembretes_fila f
     JOIN agendamentos a ON a.id = f.agendamento_id AND a.tenant_id = f.tenant_id
     LEFT JOIN pacientes al ON al.id = a.paciente_id AND al.tenant_id = a.tenant_id
     WHERE f.tenant_id = ? AND f.status IN ('pendente', 'enviado')
     ORDER BY f.enviar_apos ASC, f.id ASC`,
    [tenant],
  );
  return rows.map((r) => {
    const mensagem = (r.mensagem as string) || "";
    return {
      id: r.id as number,
      agendamento_id: r.agendamento_id as number,
      identifier: (r.identifier as string) || "",
      paciente_id: (r.paciente_id as number) ?? 0,
      paciente_name: (r.paciente_name as string) || "",
      paciente_phone: (r.paciente_phone as string) || "",
      tipo: (r.tipo as TipoFila) || "lembrete",
      janela_min: (r.janela_min as number | null) ?? null,
      mensagem,
      enviar_apos: (r.enviar_apos as string) || "",
      status: (r.status as string) || "pendente",
      whatsapp_link: waMeLink((r.paciente_phone as string) || "", mensagem),
      scheduled_date: (r.scheduled_date as string) || "",
      start_time: (r.start_time as string) || "",
    };
  });
}

/**
 * Marca um item como enviado pelo dono (ele tocou "Enviar no WhatsApp" e o
 * WhatsApp abriu no celular dele). Confirmação/retorno enviado confirma
 * também o agendamento. Devolve false quando o item não existe neste tenant.
 */
export async function marcarFilaEnviada(tenant: string, filaId: number): Promise<boolean> {
  const row = await get<{ id: number; agendamento_id: number; tipo: string }>(
    "SELECT id, agendamento_id, tipo FROM lembretes_fila WHERE id = ? AND tenant_id = ?",
    [filaId, tenant],
  );
  if (!row) return false;
  await run(
    "UPDATE lembretes_fila SET status = 'enviado', enviado_em = datetime('now') WHERE id = ? AND tenant_id = ?",
    [filaId, tenant],
  );
  if (row.tipo === "confirmacao" || row.tipo === "retorno") {
    await run(
      "UPDATE agendamentos SET status = 'confirmado', updated_at = datetime('now') WHERE id = ? AND tenant_id = ? AND status = 'agendado'",
      [row.agendamento_id, tenant],
    );
  }
  return true;
}
