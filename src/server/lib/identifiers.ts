/**
 * Identificadores de agendamento — `AGD-N-XXXXXX` (AGD-1-K7Q2PX, ...).
 *
 * O `N` é sequencial (o dono acha a consulta pelo número); o final tem 6
 * caracteres aleatórios (30 bits, sem 0/O/1/I). É o código que o paciente
 * usa, com o telefone, para consultar, cancelar ou remarcar pela agenda
 * pública: só o número seria adivinhável (quem marca uma consulta vê o
 * último número e desce até o do vizinho). Códigos antigos, só `AGD-N`,
 * continuam no painel, mas a agenda pública não os aceita
 * (`codigoPublicoValido`).
 *
 * O número vem de um contador ÚNICO do D1 (`_meta.booking_counter`),
 * incrementado numa instrução só (UPDATE ... RETURNING), sem corrida entre
 * dois pedidos. Antes era SELECT e depois gravação: dois agendamentos ao
 * mesmo tempo pegavam o mesmo número e um deles falhava com erro 500.
 *
 * Na primeira chamada de cada isolate, o contador é alinhado ao maior número
 * já usado, para nunca repetir um identificador emitido antes.
 */
import { get, run } from "../db.ts";

let alinhado = false;

const ALFABETO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** 6 caracteres aleatórios do ALFABETO (32 símbolos: 5 bits cada, 30 bits). */
export function sufixoAleatorio(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => ALFABETO[b & 31]).join("");
}

/** Código no formato novo (`PREFIXO-N-XXXXXX`)? Os antigos, só `PREFIXO-N`, não. */
export function codigoPublicoValido(codigo: string): boolean {
  return /^[A-Z]{1,10}-\d{1,12}-[ABCDEFGHJKLMNPQRSTUVWXYZ2-9]{6}$/.test(codigo);
}

async function alinharContador(): Promise<void> {
  await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_counter', '0')");
  const maior = await get<{ n: number | null }>(
    "SELECT MAX(CAST(SUBSTR(identifier, INSTR(identifier, '-') + 1) AS INTEGER)) as n FROM agendamentos",
  );
  const n = Number(maior?.n ?? 0);
  if (Number.isFinite(n) && n > 0) {
    await run(
      "UPDATE _meta SET value = CAST(? AS TEXT) WHERE key = 'booking_counter' AND CAST(value AS INTEGER) < ?",
      [n, n],
    );
  }
  alinhado = true;
}

/** Próximo identificador de agendamento (único no D1 inteiro). */
export async function nextBookingIdentifier(): Promise<string> {
  if (!alinhado) await alinharContador();
  const incrementar = () => get<{ value: string }>(
    "UPDATE _meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'booking_counter' RETURNING value",
  );
  let row = await incrementar();
  if (!row) {
    // Banco sem a linha do contador (ex.: D1 recém-criado): cria, alinha e tenta de novo.
    await alinharContador();
    row = await incrementar();
  }
  const next = parseInt(row?.value ?? "", 10);
  if (!Number.isFinite(next)) throw new Error("Contador de agendamentos indisponível.");
  const prefix = await get<{ value: string }>("SELECT value FROM _meta WHERE key = 'booking_prefix'");
  return `${prefix?.value || "AGD"}-${next}-${sufixoAleatorio()}`;
}
