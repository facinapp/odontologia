# facin.app — odontologia

Agendamento e gestão para consultórios odontológicos: agenda pública,
painel do dono, pacientes, prontuário, pacotes, caixa, lembretes e plano
pago pelo thelinkpays.

## Stack

Hono no Cloudflare Workers + D1 + Preact + Tailwind 4 + Vite + TypeScript.
O Worker é `src/server/index.ts` (`wrangler.toml`); o painel e a agenda
pública são `src/client/`, servidos de `dist/`.

## Comandos

```sh
npm ci
npm test
npm run build
```

## Banco

`src/server/schema.sql` cria um banco novo. Bancos que já existem recebem as
migrações de `src/server/migrations/`, na ordem, com
`npx wrangler d1 execute db-odontologia --remote --file=<arquivo>`.

## Licença

MIT

## Plano pago pelo thelinkpays

O plano pago deste app é vendido como assinatura no [thelinkpays](https://thelinkpays.com).
O app conta o uso no plano grátis e, quando o dono quer mais, o botão
"Assinar o plano pago" abre o checkout no thelinkpays. Ao voltar, o app
confere o plano e libera o pago.

- `THELINKPAYS_URL` fica em `wrangler.toml` (`[vars]`).
- `THELINKPAYS_SECRET` (chave `tlp_sk_…`) é segredo do Worker: no painel da
  Cloudflare, em Settings › Variables and secrets, tipo Secret. A chave sai do
  Studio do thelinkpays, em Apps, e aparece uma vez só.
- Sem a chave, o plano pago só é ativado pelo suporte (`POST /api/suporte/plano`
  com o header `x-facin-suporte: <FACIN_SUPORTE_TOKEN>`).
- Publicação: cada merge no branch principal publica pelo Workers Builds.

## Segurança

O que o app garante, para que um consultório que se cadastra nunca alcance os
dados de outro:

- **Painel só com token do próprio consultório.** Toda rota do dono exige o token assinado com o segredo do consultório (`owner_auth.jwt_secret`) e com o consultório do pedido no token. Não existe modo piloto aberto, Cloudflare Access nem PIN/segredo global (`FACIN_OWNER_PIN`, `FACIN_JWT_SECRET`, `CF_ACCESS_*` foram removidos).
- **PIN.** PIN novo tem 6 a 8 dígitos (os antigos de 4 continuam entrando até o dono trocar). Criar ou trocar o PIN é em Ajustes › PIN do painel (`POST /api/owner/pin`): pede o token E o PIN atual ou a senha da conta, e troca o segredo dos tokens (quem estava logado em outro aparelho sai). `/api/owner/setup` sem login só cria o primeiro PIN do piloto (`default`), e só com o header `x-facin-suporte` igual a `FACIN_SUPORTE_TOKEN`; sem ele, 404. Quem ficou sem acesso recebe o PIN pelo suporte (`POST /api/suporte/acesso`, mesmo header).
- **Google** só entra numa conta pelo `google_sub` se o e-mail conferido pelo Google for o da conta (um id plantado pelo código antigo não abre a conta de outra pessoa).
- **Login com Google** confere o ID token no Google (`aud`, `iss`, `exp`, e-mail verificado). Sem `GOOGLE_CLIENT_ID`, a rota responde 503. Entra pela conta do `google_sub`; um e-mail que já tem conta com senha não entra nem é ligado pelo Google (409: entre com a senha), para quem cadastrou o e-mail de outra pessoa não ficar com o consultório dela.
- **Limite de tentativas** (`core/limite.ts`, `tentar`: conta antes de conferir, numa instrução só, então uma rajada em paralelo não passa): PIN e senha bloqueiam depois de 5 tentativas por consultório/e-mail ou 20 por IP em 15 minutos, e cada bloqueio seguido dobra (até 24 h); cadastro (e-mail ou Google), no máximo 5 por IP por hora; agendar pela agenda pública, 30 por hora por IP e consultório, contando só pedido válido; consultar, cancelar e remarcar, 20 em 15 minutos por IP e consultório (os dois sem bloqueio que dobra). Login também tem teto por dia (20 por consultório/e-mail, 100 por IP). PIN e senha usam PBKDF2 (o hash antigo é refeito no próximo login certo).
- **Plano pago** só vem do thelinkpays ou do suporte; o dono não marca o pago pelo painel.
- **Isolamento**: todo id que chega no pedido é conferido no consultório do pedido, e todo JOIN entre tabelas de consultório compara o `tenant_id`.
- **Dado de saúde nunca sai por rota aberta (LGPD art. 11).** Não existe lista de consultas pelo telefone: ver, cancelar e remarcar pedem o código do agendamento E o telefone, e devolvem só código, data, hora, procedimento, dentista e status. Prontuário, alergias, observações, nome e telefone do paciente ficam só no painel. Consultório que não existe responde 404 nas rotas abertas.
- **Agenda pública não age pelo paciente.** Com o telefone de um paciente já cadastrado, ela não troca os dados dele, não grava consentimento em nome dele e nunca usa crédito de pacote: o dono aplica o crédito no painel ("Usar crédito do pacote"). A observação digitada ali não entra no prontuário sozinha.
- **Consentimento do paciente.** O termo vem desmarcado na agenda pública e só vale marcado pelo próprio paciente; fica gravado com data/hora e versão (`agendamentos.termo_aceito_em`, `termo_versao`). Agendamento feito pelo painel ou retorno nunca grava o termo como aceito.
- **Direitos do titular.** Na ficha do paciente, o dono baixa todos os dados dele em JSON (`GET /api/owner/pacientes/:id/exportar`) e exclui o paciente com todos os registros, inclusive o prontuário (`DELETE /api/owner/pacientes/:id`).
- **Política de privacidade** (`/privacidade`): o consultório é o controlador, o facin é o operador, com os direitos e o contato do titular.
- **Pix por consultório**: cada consultório cadastra a própria chave em Ajustes. `FACIN_PIX_*` e `FACIN_SHOP_NAME` do Worker só valem para o piloto `default`.
- **Código do agendamento** (`AGD-N-XXXXXX`): número de um contador único e atômico, mais 6 caracteres aleatórios (30 bits). A agenda pública só aceita esse formato; um código antigo (`AGD-N`, adivinhável) recebe "fale com o consultório", e o dono continua vendo e mexendo nele no painel.
- **Troca de endereço** uma vez só, antes do plano pago, levando todas as tabelas do consultório, inclusive o prontuário. Endereço em uso (linha em `tenants` ou em qualquer tabela do consultório, como os antigos criados só pelo PIN) dá 409 e nada é apagado; o cadastro nunca reaproveita um endereço em uso. O endereço antigo fica reservado para sempre (`slugs_antigos`): ninguém se cadastra nele, e as rotas públicas nele dão 404.
- **Conta no thelinkpays** é `tenants.conta_id` (id aleatório do cadastro; os antigos ficam com o próprio endereço), que não muda na troca de endereço.
- **Horário** da agenda é hora de Brasília também no Worker (UTC). Agendar e remarcar só gravam se nenhuma consulta ativa do dentista se sobrepõe, na mesma instrução (pedidos em paralelo não entram os dois), com o índice único de início por dentista de reforço. Cancelar devolve o crédito do pacote uma vez só, e concluir duas vezes ao mesmo tempo grava um prontuário só.

Bancos que já existem precisam da migração `src/server/migrations/005-seguranca.sql` antes do deploy (ela também cria a linha em `tenants` dos consultórios antigos que só tinham PIN). Antes de aplicar, rode a consulta `[duplicados]` do cabeçalho dela: tem de voltar vazia, senão o índice único de horário falha (o cabeçalho diz como resolver sem apagar nada):

```sh
npx wrangler d1 execute db-odontologia --remote --file=src/server/migrations/005-seguranca.sql
```

O núcleo comum (`src/server/core/`) é igual nos apps facin; não edite aqui (veja `src/server/core/README.md`).
