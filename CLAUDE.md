# facin.app · odontologia

Agenda, pacientes, prontuário e caixa para consultórios de dentista. **App de saúde**: guarda dado sensível (prontuário, alergias, procedimento, observações). Um dos 20 apps da facin, vendido por assinatura no thelinkpays. Worker `facin-odontologia`, D1 `db-odontologia`. O `wrangler.toml` não declara rota de domínio e ainda se descreve como staging em workers.dev.

## Comandos

```bash
npm ci
npm test         # node --test com SQLite em memória; 70 testes em ~2 s
npm run build    # vite build, gera dist/
```

Não existe lint nem typecheck: `npx tsc --noEmit` falha no código atual (205 erros, quase todos TS5097 e TS2345), então não serve de verificação. A prova de que uma mudança funciona é `npm test` e `npm run build` passando. O CI (`.github/workflows/ci.yml`) roda só `npm ci` e `npm test` em todo PR; **o build não é coberto pelo CI**, rode à mão.

## Mapa

A parte viva é o Worker (`wrangler.toml`: `main = "src/server/index.ts"`, assets em `dist/`).

- `src/server/index.ts`: monta o app Hono e a guarda de `/api/*`. A lista `ABERTO` são as rotas de API sem login, junto com `/api/public/*` e `/api/suporte/*`.
- `src/server/routes/`: uma rota por área (`public`, `owner`, `auth`, `settings`, `lembretes`, `retencao`, `mensagens`, `suporte`, `thelinkpays`, `privacidade`). O prontuário está em `owner.ts`.
- `src/server/lib/`: regras de negócio. `tenancy.ts` resolve o consultório do pedido (contexto, `?tenant=`, header `x-facin-tenant`, `FACIN_TENANT_ID`, `default`), `auth.ts` valida o dono (Cloudflare Access, token da conta ou PIN), `thelinkpays.ts` e `plano*.ts` cuidam do plano e dos limites.
- `src/server/schema.sql`: o schema inteiro. Os testes sobem este arquivo num SQLite em memória (`test-db.ts`).
- `src/server/migrations/`: SQL para o D1 que já existe. O `wrangler.toml` não tem `migrations_dir`, então a aplicação é manual.
- `src/client/`: painel em Preact e Tailwind 4. `public/` são as telas sem login (landing, vitrine, agendar). `src/shared/`: código dos dois lados.

**Código morto** (molde Express "Studio OS", estúdio de yoga em inglês): `src/app.js`, `src/server.js`, `src/routes/`, `src/services/`, `src/db/`, `src/lib/`, `views/`, `scripts/`, `test/*.js`, `Dockerfile`, `docker-compose.yml`, `SPEC.md`, `.env.example`, `SECURITY.md` e a maior parte do `README.md`. O `package.json` não tem `express` nem script que o rode, e `npm test` só pega `src/**/*.test.ts`. Não edite nem use como referência.

## Regras que não podem quebrar

1. **Toda query filtra `tenant_id`.** Cada consultório é um tenant dentro do mesmo D1. Um id que chega no corpo ou na URL (`paciente_id`, `dentista_id`, `procedimento_id`, `pacote_id`) é conferido contra o tenant antes de usar, e todo JOIN repete o filtro.
   Estado atual: o remarcar público (`routes/public.ts`) grava o `dentista_id` do corpo sem conferir o tenant, e o `BOOKING_SELECT` de `lib/bookings.ts` junta paciente, procedimento e dentista só pelo id.
2. **Sem credencial válida, `/api/*` responde 401.** Não existe modo aberto. Rota nova de API nasce protegida; só entra em `ABERTO` ou em `/api/public/` com motivo escrito no PR.
   Estado atual: ainda não cumpre. (a) `lib/auth.ts` (`verifyOwner` e `requireOwnerStrict`) libera sem credencial quando o Access não está configurado e o tenant não tem PIN (modo piloto); (b) `/api/owner/setup` está em `ABERTO` e cria o PIN de qualquer tenant sem PIN; (c) `routes/auth.ts` aceita o `id_token` do Google sem verificar assinatura, `aud` nem `exp`; (d) `FACIN_OWNER_PIN`, se definido, vale para todos os tenants; (e) PIN e senha usam SHA-256 com sal, sem limite de tentativas.
3. **Rota pública não devolve dado pessoal só com o telefone** e não dispara chamada ao thelinkpays.
4. **Nenhuma rota pública devolve dado clínico** (procedimento, observações, prontuário, alergias).
   Estado atual (regras 3 e 4): `GET /api/public/meus-agendamentos?telefone=` devolve a linha inteira das consultas do paciente (procedimento, dentista, observações) só com o telefone.
5. **Consentimento do paciente nunca é marcado sozinho.** Só vale o aceite que o próprio paciente deu.
   Estado atual: o agendamento público exige `termo_aceito === true`, mas o agendamento criado pelo painel (`routes/owner.ts`) e o retorno automático (`lib/create-booking.ts`) gravam `termoAceito: true` sem o paciente. Não há texto, versão nem data do aceite, nem exportação ou exclusão dos dados do paciente.
6. **O plano só muda pelo thelinkpays ou pelo suporte** (`/api/suporte/plano` com `FACIN_SUPORTE_TOKEN`). Não há rota do dono que troque o plano.
   Estado atual: a troca de slug (`/api/auth/slug`) não leva `tenant_plano` nem `uso_mensal`, então zera o uso do grátis e derruba o pago.
7. **Segredos nunca entram no git**: `THELINKPAYS_SECRET`, `FACIN_JWT_SECRET`, `FACIN_SUPORTE_TOKEN` e PINs são secrets do Worker. `wrangler.toml` só leva vars públicas.

Mudança que encosta em auth, tenancy, cobrança, rota pública ou prontuário vem com teste que prova a regra (por exemplo, o consultório B tentando ler o paciente do A e recebendo 404 ou 401). Nunca use dado real de paciente em teste, seed, log ou PR.

## Testes

Não há `makeClient` compartilhado. Cada arquivo de teste monta o seu `setup()`: `makeTestDb()` de `src/server/test-db.ts` + `createApp()` + `app.request(path, init, { DB: db, ...env })`. Para testar como dono, faça cadastro ou login na própria rota e mande o `Authorization: Bearer`; sem header o pedido é anônimo e, num tenant sem PIN, hoje cai no modo piloto da regra 2. Os testes ficam em `src/**/*.test.ts`. A pasta `test/` é do código morto e não roda.

## Entrega

- Branch padrão: `main`. O README diz que cada merge nela publica pelo Workers Builds, então **trate todo merge como publicação**. O trabalho termina em PR aberto com CI verde; merge e deploy são do Tales.
- Nunca rodar `wrangler deploy`, `wrangler d1 execute --remote` nem `wrangler secret` sem pedido explícito.
- Mudança de schema: `schema.sql` sozinho não altera o D1 que já tem dados. Inclua a migração em `src/server/migrations/` e diga no PR qual comando o Tales precisa rodar.
- Os workflows `ci.yml` e `guards.yml` vieram do molde e chamam actions e pacotes de terceiros (`Booyaka101/*@v1`, `npm-script-lens@latest`). Não altere workflow sem pedido.
- Faça o que foi pedido. Não corrija, otimize nem estenda nada fora do pedido, a menos que o pedido não funcione sem isso; o que encontrar pelo caminho vai como nota no PR.
- Antes de dizer que terminou, rode `npm test` e `npm run build` e relate o resultado real.

## Os outros 19 apps

Os repositórios `facinapp/*` nasceram do mesmo molde e repetem `lib/auth.ts`, `lib/tenancy.ts`, `lib/owner-crypto.ts` e a camada do thelinkpays. Uma correção nesses arquivos quase sempre vale para os outros, então avise no PR quando for o caso em vez de corrigir só aqui em silêncio.
