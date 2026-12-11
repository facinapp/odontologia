-- Onda PLG: plano por tenant (grátis ou pago, ativação manual) e uso
-- mensal de consultas concluídas (uma linha por agendamento concluído,
-- mês em America/Sao_Paulo).
--
-- Para bancos NOVOS, schema.sql já cria tudo. Para bancos EXISTENTES
-- (staging/produção), aplicar estas instruções na ordem.
CREATE TABLE IF NOT EXISTS tenant_plano (
  tenant_id TEXT PRIMARY KEY,
  plano TEXT NOT NULL DEFAULT 'gratis' CHECK (plano IN ('gratis', 'pago')),
  ativado_em TEXT NOT NULL DEFAULT '',
  origem TEXT NOT NULL DEFAULT '',
  carencia_mes TEXT NOT NULL DEFAULT '',
  carencia_inicio TEXT NOT NULL DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS uso_mensal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  mes TEXT NOT NULL,
  agendamento_id INTEGER NOT NULL,
  concluido_em TEXT NOT NULL,
  UNIQUE (tenant_id, agendamento_id)
);
CREATE INDEX IF NOT EXISTS idx_uso_mensal_tenant_mes ON uso_mensal(tenant_id, mes);
