-- Segurança antes da venda no thelinkpays (25/12/2026).
-- Em bancos novos, schema.sql já traz tudo. Em bancos existentes, aplicar
-- ANTES do deploy:
--   npx wrangler d1 execute db-odontologia --remote --file=src/server/migrations/005-seguranca.sql
-- O erro "duplicate column name" num ALTER significa que ele já foi
-- aplicado; a tabela usa IF NOT EXISTS.
--
-- O que muda:
--  - Pix por consultório (antes vinha de FACIN_PIX_* do Worker, igual para
--    todos). O tenant piloto `default` continua com o Pix do Worker até
--    cadastrar o próprio; os outros consultórios cadastram o deles em Ajustes.
--  - Troca de endereço registrada (só uma vez, antes do plano pago).
--  - Consentimento do paciente com data/hora e versão do termo (LGPD art. 11).
--    Agendamentos antigos criados pelo painel tinham termo_aceito=1 gravado
--    pelo sistema, não pelo paciente: passam a 0.
--  - Tabela de tentativas para o limite de login, cadastro e rotas públicas.
--  - Consultórios antigos criados só pelo PIN (linha em owner_auth, sem linha
--    em tenants) ganham a linha em tenants: sem ela, o endereço deles
--    parecia livre para um cadastro novo ou para a troca de endereço.
--  - Conta no thelinkpays (tenants.conta_id): os existentes ficam com o
--    próprio tenant_id (a conta que já usam lá); os novos nascem com um id
--    aleatório, que não muda na troca de endereço.
--  - Telefone do paciente só com dígitos (o painel gravava "(81) 9...", e a
--    agenda pública, que procura pelos dígitos, criava um segundo cadastro).
--  - Agendamento guarda o pacote que pagou (estorno volta ao mesmo pacote).
--  - Endereços trocados ficam reservados (tabela slugs_antigos).
--  - Índice único de horário por dentista, só para consultas ativas
--    (agendado/confirmado). É a ÚLTIMA instrução e a única que pode falhar:
--    se o banco já tiver duas consultas ativas no mesmo início com o mesmo
--    dentista. ANTES de aplicar, rode a consulta só de leitura abaixo; ela
--    tem de voltar vazia.
--
-- [duplicados] consulta só de leitura: grupos de horário repetido
--   SELECT a.tenant_id, a.dentista_id, a.scheduled_date, a.start_time, a.id, a.identifier, a.status, a.credito_origem, a.created_at
--   FROM agendamentos a
--   WHERE a.status IN ('agendado', 'confirmado') AND EXISTS (
--     SELECT 1 FROM agendamentos b WHERE b.tenant_id = a.tenant_id AND b.dentista_id = a.dentista_id
--       AND b.scheduled_date = a.scheduled_date AND b.start_time = a.start_time
--       AND b.status IN ('agendado', 'confirmado') AND b.id != a.id)
--   ORDER BY a.tenant_id, a.scheduled_date, a.start_time, a.id;
-- [/duplicados]
--
-- Se voltar alguma linha, resolva antes de aplicar, sem apagar nada:
--   1. Consulta de hoje em diante: o consultório escolhe qual fica e cancela
--      (ou remarca com o paciente) a outra no painel, que ainda está no ar.
--      O cancelamento pelo painel devolve o crédito do pacote.
--   2. Consulta de data passada que ficou "agendado"/"confirmado" (nunca
--      concluída) e não foi paga com pacote: depois do backup, esta
--      instrução cancela só as repetidas (fica a mais antiga de cada grupo)
--      e anota o motivo na observação:
-- [resolver-passados]
--   UPDATE agendamentos SET status = 'cancelado', updated_at = datetime('now'),
--     observacoes = TRIM(observacoes || ' [cancelado na migração 005: horário repetido]')
--   WHERE status IN ('agendado', 'confirmado') AND credito_origem != 'pacote'
--     AND scheduled_date < date('now', '-3 hours')
--     AND EXISTS (
--       SELECT 1 FROM agendamentos b WHERE b.tenant_id = agendamentos.tenant_id AND b.dentista_id = agendamentos.dentista_id
--         AND b.scheduled_date = agendamentos.scheduled_date AND b.start_time = agendamentos.start_time
--         AND b.status IN ('agendado', 'confirmado') AND b.id < agendamentos.id);
-- [/resolver-passados]
--   3. Rode a consulta [duplicados] de novo: só aplique com ela vazia. Se o
--      índice falhar mesmo assim (alguém agendou no meio), confira com
--      SELECT name FROM sqlite_master WHERE name IN ('tentativas_login', 'slugs_antigos', 'idx_agendamentos_horario_unico');
--      o que já entrou, resolva o novo repetido e rode só as instruções
--      que faltaram (um ALTER repetido para o arquivo com "duplicate column").
ALTER TABLE configuracoes ADD COLUMN pix_chave TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_nome TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_cidade TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN slug_trocado_em TEXT NOT NULL DEFAULT '';
ALTER TABLE agendamentos ADD COLUMN termo_aceito_em TEXT NOT NULL DEFAULT '';
ALTER TABLE agendamentos ADD COLUMN termo_versao TEXT NOT NULL DEFAULT '';
UPDATE agendamentos SET termo_aceito = 0 WHERE origem != 'agendamento_publico';
CREATE TABLE IF NOT EXISTS tentativas_login (chave TEXT PRIMARY KEY, tentativas INTEGER NOT NULL DEFAULT 0, janela_inicio INTEGER NOT NULL DEFAULT 0, bloqueado_ate INTEGER NOT NULL DEFAULT 0);
ALTER TABLE tenants ADD COLUMN conta_id TEXT NOT NULL DEFAULT '';
ALTER TABLE agendamentos ADD COLUMN pacote_paciente_id INTEGER NOT NULL DEFAULT 0;
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp, conta_id) SELECT tenant_id, '', '', tenant_id FROM owner_auth WHERE tenant_id != 'default' AND tenant_id NOT IN (SELECT tenant_id FROM tenants);
UPDATE tenants SET conta_id = tenant_id WHERE conta_id = '';
UPDATE pacientes SET phone = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone, '(', ''), ')', ''), '-', ''), ' ', ''), '+', ''), '.', '') WHERE phone GLOB '*[^0-9]*';
CREATE TABLE IF NOT EXISTS slugs_antigos (slug TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, trocado_em TEXT DEFAULT (datetime('now')));
CREATE UNIQUE INDEX IF NOT EXISTS idx_agendamentos_horario_unico ON agendamentos(tenant_id, dentista_id, scheduled_date, start_time) WHERE status IN ('agendado', 'confirmado');
