/**
 * Onda 3 — o painel deixa de ser monolítico: cada módulo em seu arquivo,
 * app.tsx só navega, e as primitivas de estado existem.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const componentsDir = join(here, "components");

const TELAS = [
  "hoje-view.tsx",
  "agenda-view.tsx",
  "pacientes-view.tsx",
  "procedimentos-view.tsx",
  "dentistas-view.tsx",
  "pacotes-view.tsx",
  "caixa-view.tsx",
  "lembretes-view.tsx",
  "messages-view.tsx",
  "settings-view.tsx",
  "login-view.tsx",
  "mais-menu.tsx",
  "page-states.tsx",
  "screen-header.tsx",
];

test("cada tela do painel vive em components/ com nome próprio", () => {
  for (const arquivo of TELAS) {
    assert.ok(existsSync(join(componentsDir, arquivo)), `falta ${arquivo}`);
  }
});

test("app.tsx é casca de navegação e importa as telas", () => {
  const app = readFileSync(join(here, "app.tsx"), "utf8");
  assert.ok(!app.includes("function Hoje("), "Hoje não deve ficar inline no app");
  assert.ok(!app.includes("function AgendaTab("), "Agenda não deve ficar inline no app");
  assert.ok(!app.includes("function PacientesTab("), "Pacientes não deve ficar inline no app");
  assert.ok(!app.includes("function CaixaTab("), "Caixa não deve ficar inline no app");
  assert.match(app, /from "\.\/components\/hoje-view"/);
  assert.match(app, /from "\.\/components\/agenda-view"/);
  assert.match(app, /from "\.\/components\/pacientes-view"/);
  assert.match(app, /from "\.\/components\/procedimentos-view"/);
  assert.match(app, /from "\.\/components\/dentistas-view"/);
  assert.match(app, /from "\.\/components\/pacotes-view"/);
  assert.match(app, /from "\.\/components\/caixa-view"/);
  assert.match(app, /from "\.\/components\/lembretes-view"/);
  assert.match(app, /from "\.\/components\/mais-menu"/);
  assert.match(app, /MaisMenu/);
  assert.ok(app.length < 8_000, `app.tsx ainda está grande (${app.length} chars)`);
});

test("page-states expõe vazio, esqueleto e erro com retry", () => {
  const src = readFileSync(join(componentsDir, "page-states.tsx"), "utf8");
  assert.match(src, /export function EmptyState/);
  assert.match(src, /export function PageSkeleton/);
  assert.match(src, /export function StateError/);
  assert.match(src, /Tentar de novo/);
});

test("menu Mais lista todos os módulos com nome próprio", () => {
  const src = readFileSync(join(componentsDir, "mais-menu.tsx"), "utf8");
  for (const nome of [
    "Hoje", "Agenda", "Pacientes", "Procedimentos", "Dentistas",
    "Pacotes", "Caixa", "Lembretes", "Mensagens", "Ajustes",
  ]) {
    assert.ok(src.includes(`nome: "${nome}"`), `Mais deve listar ${nome}`);
  }
});

test("login mostra marca, conta/PIN e recuperação de senha", () => {
  const src = readFileSync(join(componentsDir, "login-view.tsx"), "utf8");
  assert.match(src, /login-brand-mark|facin/);
  assert.match(src, /Esqueci a senha/);
  assert.match(src, /suporte@facin\.app/);
  assert.match(src, /\/api\/public\/loja/);
  assert.ok(src.includes("Conta") && src.includes("PIN"));
});

test("landing usa dados do negócio e imagem real", () => {
  const src = readFileSync(join(here, "public/landing.tsx"), "utf8");
  assert.match(src, /landing-hero/);
  assert.match(src, /endereco/);
  assert.match(src, /horarios/);
  assert.match(src, /unsplash|images\./i);
  assert.ok(!/plataforma|micro SaaS|CRM|dashboard|sistema de gestão/i.test(src));
});

test("components/ tem profundidade além do monolito antigo", () => {
  const arquivos = readdirSync(componentsDir).filter((f) => f.endsWith(".tsx"));
  assert.ok(arquivos.length >= 14, `esperava >=14 componentes, veio ${arquivos.length}`);
});

test("plano: tela, aviso e recurso pago existem e o Mais lista Plano", () => {
  for (const arquivo of ["plano-view.tsx", "plano-aviso.tsx", "recurso-pago.tsx", "marca-facin.tsx"]) {
    assert.ok(existsSync(join(componentsDir, arquivo)), `falta ${arquivo}`);
  }
  const mais = readFileSync(join(componentsDir, "mais-menu.tsx"), "utf8");
  assert.match(mais, /nome: "Plano"/);
  const app = readFileSync(join(here, "app.tsx"), "utf8");
  assert.match(app, /PlanoProvider/);
  assert.match(app, /PlanoAviso/);
});

test("plano: valores aparecem como proposta, nunca como cobrança ativa", () => {
  const tela = readFileSync(join(componentsDir, "plano-view.tsx"), "utf8");
  assert.match(tela, /Valores em estudo/);
  assert.match(tela, /Nenhum pagamento é pedido por aqui/);
  assert.ok(!/assinar agora|pagar agora|checkout/i.test(tela));
});

test("plano: páginas públicas mostram a marca só quando o servidor manda", () => {
  for (const arquivo of ["agendar.tsx", "landing.tsx", "vitrine.tsx"]) {
    const src = readFileSync(join(here, "public", arquivo), "utf8");
    assert.match(src, /marca_atribuicao/, `${arquivo} não lê marca_atribuicao`);
    assert.match(src, /<MarcaFacin texto=\{marca\}/, `${arquivo} não mostra MarcaFacin`);
  }
});

test("plano: textos novos sem travessão nem jargão", () => {
  const arquivos = ["plano-view.tsx", "plano-aviso.tsx", "recurso-pago.tsx", "marca-facin.tsx"];
  for (const arquivo of arquivos) {
    const src = readFileSync(join(componentsDir, arquivo), "utf8");
    assert.ok(!src.includes("\u2014"), `${arquivo} tem travessão`);
    assert.ok(!/dashboard|trial|onboarding|micro saas|plataforma|crm\b/i.test(src), `${arquivo} tem jargão`);
  }
});
