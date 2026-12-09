/**
 * Seed do piloto odontologia — dados de exemplo em PT-BR, sem dado real.
 *
 * Dentistas com CRO de piloto, procedimentos com preço e duração, pacientes
 * e pacotes de sessões. O seed só insere quando a tabela está vazia no D1
 * inteiro (piloto) ou quando o tenant novo não tem dentistas (seedTenant).
 * Sample data must never fail a request; retry on the next one.
 */
import { get, query, run } from "./db.ts";

/** [id, name, email, title, cro, color, comissao_percent] — CRO fictício de piloto. */
const DENTISTAS: ReadonlyArray<readonly [number, string, string, string, string, string, number]> = [
  [1, "Marina Oliveira", "", "Clínica geral", "CRO-PE 00001-P", "#12663D", 30],
  [2, "Pedro Henrique Costa", "", "Ortodontia", "CRO-PE 00002-P", "#0D4F2F", 30],
  [3, "Juliana Ribeiro", "", "Endodontia", "CRO-PE 00003-P", "#78440A", 25],
];

/** [id, name, description, duration, price, color, category, exige_sinal] */
const PROCEDIMENTOS: ReadonlyArray<readonly [number, string, string, number, number, string, string, number]> = [
  [1, "Avaliação", "Consulta de avaliação odontológica com exame clínico.", 30, 50, "#12663D", "consulta", 0],
  [2, "Limpeza", "Profilaxia e remoção de tártaro.", 45, 150, "#12663D", "prevencao", 0],
  [3, "Restauração", "Restauração em resina de um elemento.", 60, 250, "#0D4F2F", "restauracao", 0],
  [4, "Clareamento", "Sessão de clareamento em consultório.", 60, 600, "#78440A", "estetico", 1],
  [5, "Canal", "Tratamento endodôntico de um elemento.", 90, 800, "#8B1D1D", "endodontia", 1],
  [6, "Extração", "Extração simples de um elemento.", 45, 300, "#57534C", "cirurgia", 0],
  [7, "Manutenção de aparelho", "Ajuste e manutenção do aparelho ortodôntico.", 30, 120, "#0D4F2F", "ortodontia", 0],
];

/** [id, numero, name, email, phone, alergias, observacoes] */
const PACIENTES: ReadonlyArray<readonly [number, number, string, string, string, string, string]> = [
  [1, 1, "Ana Souza", "", "(81) 99911-2233", "Penicilina", "Prefere manhã"],
  [2, 2, "Bruno Almeida", "", "(81) 98822-3344", "", ""],
  [3, 3, "Carla Mendes", "", "(81) 97733-4455", "Látex", "Usa aparelho"],
  [4, 4, "Diego Ferreira", "", "(81) 96644-5566", "", ""],
];

/** [id, nome, sessoes_inclusas, preco, validade_dias, ativo] */
const PACOTES: ReadonlyArray<readonly [number, string, number, number, number, number]> = [
  [1, "Pacote clareamento 3 sessões", 3, 1500, 90, 1],
  [2, "Manutenção mensal de aparelho", 4, 400, 45, 1],
];

async function seedIfEmpty(
  table: string,
  cols: string[],
  rows: ReadonlyArray<readonly unknown[]>,
): Promise<void> {
  const row = await get<{ count: number }>(`SELECT COUNT(*) as count FROM ${table}`);
  if ((row?.count ?? 0) > 0) return;
  const placeholders = cols.map(() => "?").join(", ");
  for (const values of rows) {
    await run(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`, [...values]);
  }
}

export async function ensureSeeded(): Promise<void> {
  try {
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_counter', '0')");
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_prefix', 'AGD')");
    await seedIfEmpty(
      "dentistas",
      ["id", "name", "email", "title", "cro", "color", "comissao_percent"],
      DENTISTAS,
    );
    await seedIfEmpty(
      "procedimentos",
      ["id", "name", "description", "duration", "price", "color", "category", "exige_sinal"],
      PROCEDIMENTOS,
    );
    await seedIfEmpty(
      "pacientes",
      ["id", "numero", "name", "email", "phone", "alergias", "observacoes"],
      PACIENTES,
    );
    await seedIfEmpty(
      "pacotes",
      ["id", "nome", "sessoes_inclusas", "preco", "validade_dias", "ativo"],
      PACOTES,
    );
  } catch {
    // Sample data must never fail a request; retry on the next one.
  }
}

/**
 * Seed de um tenant novo (cadastro): os mesmos dentistas, procedimentos e
 * pacotes de exemplo do piloto, com o tenant_id do novo tenant e ids
 * próprios (autoincremento). Idempotente: se o tenant já tem dentistas,
 * não faz nada.
 */
export async function seedTenant(tenant: string): Promise<void> {
  const existing = await get<{ count: number }>(
    "SELECT COUNT(*) as count FROM dentistas WHERE tenant_id = ?", [tenant],
  );
  if ((existing?.count ?? 0) > 0) return;
  for (const [, name, email, title, cro, color, comissao] of DENTISTAS) {
    await run(
      "INSERT INTO dentistas (tenant_id, name, email, title, cro, color, comissao_percent) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [tenant, name, email, title, cro, color, comissao],
    );
  }
  for (const [, name, description, duration, price, color, category, exigeSinal] of PROCEDIMENTOS) {
    await run(
      "INSERT INTO procedimentos (tenant_id, name, description, duration, price, color, category, exige_sinal) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [tenant, name, description, duration, price, color, category, exigeSinal],
    );
  }
  for (const [, nome, sessoes, preco, validadeDias, ativo] of PACOTES) {
    await run(
      "INSERT INTO pacotes (tenant_id, nome, sessoes_inclusas, preco, validade_dias, ativo) VALUES (?, ?, ?, ?, ?, ?)",
      [tenant, nome, sessoes, preco, validadeDias, ativo],
    );
  }
  await run(
    "INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) VALUES (?, '', '')",
    [tenant],
  );
}

export async function listDentistas(tenant: string): Promise<unknown[]> {
  return query("SELECT * FROM dentistas WHERE tenant_id = ? ORDER BY name", [tenant]);
}

export async function nextPacienteNumero(tenant: string): Promise<number> {
  const row = await get<{ max_num: number | null }>(
    "SELECT MAX(numero) as max_num FROM pacientes WHERE tenant_id = ?", [tenant],
  );
  return (row?.max_num ?? 0) + 1;
}
