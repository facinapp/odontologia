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
--  - Tabela de tentativas para o limite de login e de cadastro.
ALTER TABLE configuracoes ADD COLUMN pix_chave TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_nome TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_cidade TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN slug_trocado_em TEXT NOT NULL DEFAULT '';
ALTER TABLE agendamentos ADD COLUMN termo_aceito_em TEXT NOT NULL DEFAULT '';
ALTER TABLE agendamentos ADD COLUMN termo_versao TEXT NOT NULL DEFAULT '';
UPDATE agendamentos SET termo_aceito = 0 WHERE origem != 'agendamento_publico';
CREATE TABLE IF NOT EXISTS tentativas_login (chave TEXT PRIMARY KEY, tentativas INTEGER NOT NULL DEFAULT 0, janela_inicio INTEGER NOT NULL DEFAULT 0, bloqueado_ate INTEGER NOT NULL DEFAULT 0);
