/**
 * Retenção — sinal via Pix e lista "Hora de voltar".
 *
 * Tudo manual e sem cobrança automática: o sinal é confirmado à mão pelo
 * dono e o lembrete de retorno é uma mensagem pronta via wa.me.
 */
import { get, query } from "../db.ts";
import type { SinalTipo } from "./settings.ts";

/** Arredonda reais para centavos, sem erro de ponto flutuante. */
export function arredondarCentavos(valor: number): number {
  return Math.round(valor * 100) / 100;
}

/**
 * Valor do sinal para um total: fixo (R$) ou percentual do total, limitado
 * ao total. Tipo "nenhum" ou total zerado (crédito de pacote) -> 0.
 */
export function calcularSinal(tipo: SinalTipo, valorConfig: number, total: number): number {
  if (total <= 0) return 0;
  if (tipo === "fixo") return Math.min(arredondarCentavos(valorConfig), total);
  if (tipo === "percentual") return Math.min(arredondarCentavos((total * valorConfig) / 100), total);
  return 0;
}

/** Mês AAAA-MM de uma data AAAA-MM-DD. */
export function mesDe(dataISO: string): string {
  return (dataISO ?? "").slice(0, 7);
}

/** Última visita concluída de cada paciente — base da lista "Hora de voltar". */
export interface RetornoRow {
  paciente_id: number;
  paciente_name: string;
  paciente_phone: string;
  ultima_visita: string;
  dias_sem_visita: number;
}

export async function listarRetorno(tenant: string, retornoDias: number, hojeISO: string): Promise<RetornoRow[]> {
  const rows = await query<{
    paciente_id: number; paciente_name: string; paciente_phone: string; ultima_visita: string;
  }>(
    `SELECT a.paciente_id, al.name as paciente_name, al.phone as paciente_phone,
            MAX(a.scheduled_date) as ultima_visita
     FROM agendamentos a
     JOIN pacientes al ON al.id = a.paciente_id AND al.tenant_id = a.tenant_id
     WHERE a.tenant_id = ? AND a.status = 'concluido'
       AND COALESCE(al.nao_receber_whatsapp, 0) = 0
     GROUP BY a.paciente_id`,
    [tenant],
  );
  const hoje = new Date(`${hojeISO}T12:00:00`);
  const out: RetornoRow[] = [];
  for (const r of rows) {
    const ultima = new Date(`${r.ultima_visita}T12:00:00`);
    const dias = Math.floor((hoje.getTime() - ultima.getTime()) / (1000 * 60 * 60 * 24));
    if (dias < retornoDias) continue;
    const futuro = await get<{ count: number }>(
      `SELECT COUNT(*) as count FROM agendamentos
       WHERE tenant_id = ? AND paciente_id = ? AND status IN ('agendado', 'confirmado')
         AND scheduled_date >= ?`,
      [tenant, r.paciente_id, hojeISO],
    );
    if ((futuro?.count ?? 0) > 0) continue;
    out.push({
      paciente_id: r.paciente_id,
      paciente_name: r.paciente_name,
      paciente_phone: r.paciente_phone,
      ultima_visita: r.ultima_visita,
      dias_sem_visita: dias,
    });
  }
  return out.sort((a, b) => b.dias_sem_visita - a.dias_sem_visita);
}
