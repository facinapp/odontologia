/**
 * Hora do consultório (America/Sao_Paulo) no Worker, que roda em UTC.
 *
 * Os horários da agenda ("09:00" de "2026-12-28") são hora de Brasília. Com
 * `new Date(y, m, d, hh, mm)` o Worker lia como UTC: a antecedência mínima e o
 * "no passado" erravam em 3 h, e o "hoje" (validade do pacote, painel) virava
 * o dia seguinte entre 21h e 24h. O Brasil não tem horário de verão desde
 * 2019, então a diferença é fixa: UTC-3.
 */
import { PLANO_CONFIG } from "./plano-config.ts";

const DESLOCAMENTO_H = 3;

/** Instante (ms desde 1970) de uma data e hora de Brasília. */
export function instanteLocal(dataISO: string, horaHHMM: string): number {
  const [y, m, d] = dataISO.split("-").map(Number);
  const [hh, mm] = horaHHMM.split(":").map(Number);
  return Date.UTC(y, m - 1, d, hh + DESLOCAMENTO_H, mm, 0, 0);
}

/** "AAAA-MM-DD" de hoje em Brasília. */
export function hojeLocal(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: PLANO_CONFIG.fusoHorario, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}
