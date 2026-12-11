/**
 * Plano por tenant, contador mensal de consultas concluídas e
 * soft-paywall com carência.
 *
 * Regras:
 * - Conta só consulta CONCLUÍDA, uma vez por agendamento (UNIQUE).
 * - Mês calculado em America/Sao_Paulo; virada de mês zera a contagem.
 * - Ao bater o teto do grátis abre carência; durante ela tudo funciona.
 * - Depois da carência, só a criação de consulta nova pausa. Conclusão,
 *   caixa, prontuário, histórico, retorno marcado e leitura seguem livres.
 * - Plano pago: ilimitado, nunca bloqueia.
 */
import { get, run } from "../db.ts";
import { PLANO_CONFIG, RECURSOS_PAGOS, type Plano, type RecursoPago } from "./plano-config.ts";

export type EstadoPlano = "pago" | "livre" | "aviso" | "carencia" | "pausado";

export interface SituacaoPlano {
  plano: Plano;
  ativado_em: string;
  origem: string;
  mes: string;
  uso: number;
  teto: number | null;
  ilimitado: boolean;
  aviso_em: number | null;
  estado: EstadoPlano;
  carencia_inicio: string | null;
  carencia_ate: string | null;
  pode_criar_consulta: boolean;
  marca_facin: boolean;
  usuarios_inclusos: number | null;
  recursos: Record<RecursoPago, boolean>;
}

/** "AAAA-MM" do instante em America/Sao_Paulo. */
export function mesDe(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: PLANO_CONFIG.fusoHorario,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const y = parts.find((p) => p.type === "year")?.value ?? "0000";
  const m = parts.find((p) => p.type === "month")?.value ?? "00";
  return `${y}-${m}`;
}

interface PlanoRow {
  plano: string;
  ativado_em: string;
  origem: string;
  carencia_mes: string;
  carencia_inicio: string;
}

async function lerPlano(tenant: string): Promise<PlanoRow> {
  const row = await get<PlanoRow>(
    "SELECT plano, ativado_em, origem, carencia_mes, carencia_inicio FROM tenant_plano WHERE tenant_id = ?",
    [tenant],
  );
  return row ?? { plano: "gratis", ativado_em: "", origem: "", carencia_mes: "", carencia_inicio: "" };
}

async function usoDoMes(tenant: string, mes: string): Promise<number> {
  const row = await get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM uso_mensal WHERE tenant_id = ? AND mes = ?",
    [tenant, mes],
  );
  return Number(row?.n ?? 0);
}

export async function situacaoPlano(tenant: string, now: Date = new Date()): Promise<SituacaoPlano> {
  const row = await lerPlano(tenant);
  const plano: Plano = row.plano === "pago" ? "pago" : "gratis";
  const mes = mesDe(now);
  const uso = await usoDoMes(tenant, mes);
  const pago = plano === "pago";
  const teto = PLANO_CONFIG.tetoGratisConsultasMes;
  const avisoEm = Math.ceil((teto * PLANO_CONFIG.avisoPercent) / 100);

  let estado: EstadoPlano = "livre";
  let carenciaInicio: string | null = null;
  let carenciaAte: string | null = null;
  if (pago) {
    estado = "pago";
  } else if (uso >= teto) {
    carenciaInicio = row.carencia_mes === mes && row.carencia_inicio ? row.carencia_inicio : now.toISOString();
    const fim = new Date(new Date(carenciaInicio).getTime() + PLANO_CONFIG.carenciaHoras * 3_600_000);
    carenciaAte = fim.toISOString();
    estado = now.getTime() < fim.getTime() ? "carencia" : "pausado";
  } else if (uso >= avisoEm) {
    estado = "aviso";
  }

  const recursos = Object.fromEntries(
    Object.keys(RECURSOS_PAGOS).map((k) => [k, pago]),
  ) as Record<RecursoPago, boolean>;

  return {
    plano,
    ativado_em: row.ativado_em,
    origem: row.origem,
    mes,
    uso,
    teto: pago ? null : teto,
    ilimitado: pago,
    aviso_em: pago ? null : avisoEm,
    estado,
    carencia_inicio: carenciaInicio,
    carencia_ate: carenciaAte,
    pode_criar_consulta: estado !== "pausado",
    marca_facin: !pago,
    usuarios_inclusos: pago ? null : PLANO_CONFIG.usuariosGratis,
    recursos,
  };
}

/**
 * Registra a conclusão de UMA consulta no mês corrente. Idempotente pelo
 * agendamento: concluir de novo o mesmo registro não conta outra vez.
 * Ao bater o teto do grátis, grava o início da carência do mês.
 */
export async function registrarConsultaConcluida(
  tenant: string,
  agendamentoId: number,
  now: Date = new Date(),
): Promise<{ contou: boolean }> {
  const mes = mesDe(now);
  const res = await run(
    "INSERT OR IGNORE INTO uso_mensal (tenant_id, mes, agendamento_id, concluido_em) VALUES (?, ?, ?, ?)",
    [tenant, mes, agendamentoId, now.toISOString()],
  );
  const contou = Number(res.changes ?? 0) > 0;
  if (!contou) return { contou };

  const row = await lerPlano(tenant);
  if (row.plano === "pago") return { contou };
  const uso = await usoDoMes(tenant, mes);
  if (uso >= PLANO_CONFIG.tetoGratisConsultasMes && row.carencia_mes !== mes) {
    await run(
      `INSERT INTO tenant_plano (tenant_id, plano, carencia_mes, carencia_inicio, updated_at)
       VALUES (?, 'gratis', ?, ?, datetime('now'))
       ON CONFLICT(tenant_id) DO UPDATE SET carencia_mes = excluded.carencia_mes,
         carencia_inicio = excluded.carencia_inicio, updated_at = datetime('now')`,
      [tenant, mes, now.toISOString()],
    );
  }
  return { contou };
}

/** Ativação manual do plano (suporte). Fica registrada com data e origem. */
export async function definirPlano(
  tenant: string,
  plano: Plano,
  origem: string,
  now: Date = new Date(),
): Promise<void> {
  await run(
    `INSERT INTO tenant_plano (tenant_id, plano, ativado_em, origem, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(tenant_id) DO UPDATE SET plano = excluded.plano, ativado_em = excluded.ativado_em,
       origem = excluded.origem, updated_at = datetime('now')`,
    [tenant, plano, now.toISOString(), origem],
  );
}

export async function recursoLiberado(tenant: string, recurso: RecursoPago): Promise<boolean> {
  const row = await lerPlano(tenant);
  return row.plano === "pago" && recurso in RECURSOS_PAGOS;
}

export const MSG_PAUSADO_PAINEL =
  "O limite de consultas concluídas do plano grátis neste mês acabou e a carência de 72 horas terminou. As consultas já marcadas, a conclusão, o caixa e o prontuário seguem normais. Para marcar consultas novas, fale com o suporte do facin.app.";

export const MSG_PAUSADO_PUBLICO =
  "A agenda online deste consultório está cheia neste mês. Fale direto com o consultório para marcar.";

export function recursoBloqueado(recurso: RecursoPago) {
  return {
    error: `${RECURSOS_PAGOS[recurso]} faz parte do plano pago do facin.app.`,
    recurso,
    plano_necessario: "pago",
  };
}
