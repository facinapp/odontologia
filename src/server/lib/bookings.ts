/**
 * Agendamentos — máquina de status, caixa do dia e comissões.
 *
 * Status: agendado -> confirmado -> concluido.
 *          agendado/confirmado -> cancelado.
 * Concluir exige forma de pagamento e trava a comissão do dentista.
 * Cancelar devolve o crédito do pacote.
 */
import { get, query, run } from "../db.ts";
import { formatBRL } from "../../shared/format.ts";
import { parseLocalISO, janelaVencida } from "./lembretes.ts";

export interface BookingRow {
  id: number;
  identifier: string;
  paciente_id: number;
  procedimento_id: number;
  dentista_id: number;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  status: string;
  origem: string;
  observacoes: string;
  termo_aceito: number;
  total: number;
  forma_pagamento: string;
  comissao_valor: number;
  credito_origem: string;
  sinal_valor: number;
  sinal_status: string;
  retorno_de_id: number;
  paciente_name: string;
  paciente_phone: string;
  procedimento_name: string;
  dentista_name: string;
}

export const BOOKING_STATUSES = [
  "agendado", "confirmado", "concluido", "cancelado",
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const STATUS_LABELS: Record<BookingStatus, string> = {
  agendado: "Agendado",
  confirmado: "Confirmado",
  concluido: "Concluído",
  cancelado: "Cancelado",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as BookingStatus] ?? status;
}

/** Transições permitidas de status. */
export const ALLOWED_TRANSITIONS: Record<BookingStatus, BookingStatus[]> = {
  agendado: ["confirmado", "cancelado"],
  confirmado: ["concluido", "cancelado"],
  concluido: [],
  cancelado: [],
};

export function canTransition(from: string, to: string): boolean {
  const allowed = ALLOWED_TRANSITIONS[from as BookingStatus];
  return allowed ? (allowed as string[]).includes(to) : false;
}

const BOOKING_SELECT = `
  SELECT b.*, c.name as paciente_name, c.phone as paciente_phone,
         s.name as procedimento_name, st.name as dentista_name
  FROM agendamentos b
  LEFT JOIN pacientes c ON c.id = b.paciente_id AND c.tenant_id = b.tenant_id
  LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id
  LEFT JOIN dentistas st ON st.id = b.dentista_id AND st.tenant_id = b.tenant_id
`;

export async function getBooking(tenant: string, id: number): Promise<BookingRow | null> {
  const row = await get<BookingRow>(
    `${BOOKING_SELECT} WHERE b.id = ? AND b.tenant_id = ?`,
    [id, tenant],
  );
  return row ?? null;
}

export async function getBookingByIdentifier(tenant: string, identifier: string): Promise<BookingRow | null> {
  const row = await get<BookingRow>(
    `${BOOKING_SELECT} WHERE b.identifier = ? AND b.tenant_id = ?`,
    [identifier, tenant],
  );
  return row ?? null;
}

export async function listBookingsForDate(tenant: string, dateISO: string): Promise<BookingRow[]> {
  return query<BookingRow>(
    `${BOOKING_SELECT} WHERE b.tenant_id = ? AND b.scheduled_date = ? ORDER BY b.start_time, b.id`,
    [tenant, dateISO],
  );
}

export async function listBookingsForPaciente(tenant: string, pacienteId: number): Promise<BookingRow[]> {
  return query<BookingRow>(
    `${BOOKING_SELECT} WHERE b.tenant_id = ? AND b.paciente_id = ? ORDER BY b.scheduled_date DESC, b.start_time DESC`,
    [tenant, pacienteId],
  );
}

export interface CaixaRow {
  date: string;
  total: number;
  por_forma: Record<string, number>;
  recebimento_por_dentista: Array<{ dentista_id: number; dentista_name: string; total: number; comissao: number; atendimentos: number }>;
  procedimentos: number;
  sinais: number;
}

/** Caixa do dia: agendamentos concluídos por forma de pagamento e por dentista. */
export async function caixaDoDia(tenant: string, dateISO: string): Promise<CaixaRow> {
  const concluidos = await query<{ total: number; forma_pagamento: string; dentista_id: number; dentista_name: string; comissao_valor: number }>(
    `SELECT b.total, b.forma_pagamento, b.dentista_id, COALESCE(st.name, '') as dentista_name, b.comissao_valor
     FROM agendamentos b LEFT JOIN dentistas st ON st.id = b.dentista_id AND st.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.scheduled_date = ? AND b.status = 'concluido'`,
    [tenant, dateISO],
  );
  const sinais = await query<{ valor: number }>(
    `SELECT sinal_valor as valor FROM agendamentos
     WHERE tenant_id = ? AND scheduled_date = ? AND sinal_status = 'confirmado'`,
    [tenant, dateISO],
  );
  const porForma: Record<string, number> = {};
  const dentistaMap = new Map<number, { dentista_name: string; total: number; comissao: number; atendimentos: number }>();
  let total = 0;
  let procedimentos = 0;
  for (const row of concluidos) {
    const forma = row.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + row.total;
    total += row.total;
    procedimentos += 1;
    const entry = dentistaMap.get(row.dentista_id) ?? {
      dentista_name: row.dentista_name, total: 0, comissao: 0, atendimentos: 0,
    };
    entry.total += row.total;
    entry.comissao += row.comissao_valor;
    entry.atendimentos += 1;
    dentistaMap.set(row.dentista_id, entry);
  }
  let sinaisTotal = 0;
  for (const row of sinais) sinaisTotal += row.valor;
  return {
    date: dateISO,
    total: Math.round(total * 100) / 100,
    por_forma: Object.fromEntries(
      Object.entries(porForma).map(([k, v]) => [k, Math.round(v * 100) / 100]),
    ),
    recebimento_por_dentista: [...dentistaMap.entries()].map(([id, v]) => ({
      dentista_id: id,
      dentista_name: v.dentista_name,
      total: Math.round(v.total * 100) / 100,
      comissao: Math.round(v.comissao * 100) / 100,
      atendimentos: v.atendimentos,
    })),
    procedimentos,
    sinais: Math.round(sinaisTotal * 100) / 100,
  };
}

/** Comissão do dentista sobre o valor do procedimento, travada na conclusão. */
export function calcularComissao(total: number, comissaoPercent: number): number {
  return Math.round(total * (comissaoPercent / 100) * 100) / 100;
}

/** Resumo do dia para o painel: contagem por status + receita do dia. */
export async function resumoDoDia(tenant: string, dateISO: string): Promise<{
  date: string;
  total: number;
  por_status: Record<string, number>;
  receita: number;
  proximos: BookingRow[];
}> {
  const rows = await listBookingsForDate(tenant, dateISO);
  const porStatus: Record<string, number> = {};
  for (const row of rows) {
    porStatus[row.status] = (porStatus[row.status] ?? 0) + 1;
  }
  const caixa = await caixaDoDia(tenant, dateISO);
  return {
    date: dateISO,
    total: rows.length,
    por_status: porStatus,
    receita: Math.round(caixa.total * 100) / 100,
    proximos: rows.filter((r) => r.status === "agendado" || r.status === "confirmado"),
  };
}

/**
 * O dentista já tem consulta que invade o intervalo [start, end) neste dia?
 * A disponibilidade respeita a duração do procedimento: não oferece horário
 * que invada a consulta seguinte do mesmo dentista.
 */
export async function dentistaOcupado(
  tenant: string,
  dentistaId: number,
  dateISO: string,
  startTime: string,
  endTime: string,
  ignoreBookingId = 0,
): Promise<boolean> {
  const row = await get<{ count: number }>(
    `SELECT COUNT(*) as count FROM agendamentos
     WHERE tenant_id = ? AND dentista_id = ? AND scheduled_date = ?
       AND status IN ('agendado', 'confirmado', 'concluido')
       AND start_time < ? AND end_time > ?
       AND id != ?`,
    [tenant, dentistaId, dateISO, endTime, startTime, ignoreBookingId],
  );
  return (row?.count ?? 0) > 0;
}

/** Formata o caixa do dia em texto (para o painel). */
export function caixaResumoTexto(caixa: CaixaRow): string {
  const formas = Object.entries(caixa.por_forma)
    .map(([forma, valor]) => `${forma}: ${formatBRL(valor)}`)
    .join(", ");
  return `Caixa de ${caixa.date}: ${formatBRL(caixa.total)} (${caixa.procedimentos} procedimentos). ${formas}`;
}

export { parseLocalISO, janelaVencida };
