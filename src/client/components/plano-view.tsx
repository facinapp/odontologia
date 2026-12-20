/** Tela Plano: uso do mês, teto, estado do plano e o que o pago inclui. */
import { getTenant } from "../api";
import { formatBRL } from "../lib/format";
import { usePlano, mesExtenso, tempoAte } from "../lib/plano";
import { PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { AssinarThelinkpays, useThelinkpays } from "./assinar-thelinkpays";

const GRATIS_INCLUI = [
  "Página pública com procedimentos, dentistas e agendamento em 3 passos",
  "Agenda do dia por dentista",
  "Prontuário simples e histórico do paciente, sempre abertos",
  "Retorno marcado ao concluir a consulta",
  "Sinal via Pix com confirmação manual",
  "Pacotes de procedimentos do consultório",
  "Caixa do dia por forma de pagamento",
  "Confirmação e lembrete pelo seu WhatsApp, um toque por consulta",
];

const ESTADO_TEXTO: Record<string, { rotulo: string; texto: string }> = {
  livre: { rotulo: "Em dia", texto: "Agenda aberta. Bom mês de cadeira cheia." },
  aviso: { rotulo: "Perto do limite", texto: "Você passou de 80% do limite do grátis. Nada muda por enquanto." },
  carencia: { rotulo: "Em carência", texto: "Limite atingido. Tudo segue funcionando durante a carência." },
  pausado: { rotulo: "Consultas novas pausadas", texto: "Agenda já marcada, conclusão, caixa e prontuário seguem normais. Consultas novas voltam quando o mês virar ou com o plano pago." },
  pago: { rotulo: "Plano pago ativo", texto: "Consultas concluídas sem limite e todos os recursos liberados." },
};

export function PlanoView() {
  const tlp = useThelinkpays();
  const { plano, recarregar } = usePlano();

  if (!plano) {
    return (
      <div>
        <ScreenHeader title="Plano" subtitle="Uso do mês e o que cada plano inclui." />
        <PageSkeleton rows={3} label="Carregando plano" />
        <StateError message="Se demorar, confira a conexão." onRetry={recarregar} />
      </div>
    );
  }

  const mes = mesExtenso(plano.mes);
  const pago = plano.plano === "pago";
  const teto = plano.teto ?? 0;
  const pct = pago || !teto ? 0 : Math.min(100, Math.round((plano.uso / teto) * 100));
  const avisoPct = pago || !teto || !plano.aviso_em ? 0 : Math.round((plano.aviso_em / teto) * 100);
  const estado = ESTADO_TEXTO[plano.estado] ?? ESTADO_TEXTO.livre;
  const tenant = getTenant() || "default";
  const assunto = encodeURIComponent(`Plano pago do consultório ${tenant}`);

  return (
    <div>
      <ScreenHeader title="Plano" subtitle="Uso do mês e o que cada plano inclui." />

      <section class={`plano-hero plano-hero-${plano.estado}`} aria-label="Uso do mês">
        <div class="plano-hero-topo">
          <span class="plano-selo">{pago ? "Plano pago" : "Plano grátis"}</span>
          <span class="plano-estado">{estado.rotulo}</span>
        </div>
        {pago ? (
          <>
            <p class="plano-numero font-mono">{plano.uso}</p>
            <p class="plano-legenda">consultas concluídas em {mes}, sem limite</p>
          </>
        ) : (
          <>
            <p class="plano-numero font-mono">
              {plano.uso}<span class="plano-numero-teto"> de {teto}</span>
            </p>
            <p class="plano-legenda">consultas concluídas em {mes}</p>
            <div
              class="plano-barra"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={teto}
              aria-valuenow={plano.uso}
              aria-label="Consultas concluídas no mês"
            >
              <div class="plano-barra-uso" style={{ width: `${pct}%` }} />
              {avisoPct > 0 && <div class="plano-barra-marca" style={{ left: `${avisoPct}%` }} />}
            </div>
            <p class="plano-barra-rotulo">
              {plano.uso >= teto
                ? "Limite do mês atingido"
                : `Faltam ${teto - plano.uso} para o limite. A contagem recomeça no dia 1º.`}
            </p>
          </>
        )}
        <p class="plano-estado-texto">{estado.texto}</p>
        {plano.estado === "carencia" && (
          <p class="plano-carencia">
            Carência termina em <strong>{tempoAte(plano.carencia_ate)}</strong>
          </p>
        )}
        {pago && plano.ativado_em && (
          <p class="plano-ativado">Ativado em {new Date(plano.ativado_em).toLocaleDateString("pt-BR")}</p>
        )}
      </section>

      <div class="card plano-regra">
        <p class="plano-regra-titulo">O que conta no limite</p>
        <p class="plano-regra-texto">
          Só a consulta concluída, com a forma de pagamento, conta uma vez. Paciente cadastrado,
          prontuário, histórico, retorno marcado e sessão de pacote nunca contam e nunca travam.
        </p>
        {!pago && (
          <p class="plano-regra-texto" style={{ marginTop: 8 }}>
            Ao bater o limite, você tem {plano.carencia_horas} horas com tudo funcionando. Depois, só a
            marcação de consultas novas pausa até o mês virar.
          </p>
        )}
      </div>

      <div class="plano-colunas">
        <div class="plano-coluna">
          <p class="plano-coluna-titulo">Grátis</p>
          <p class="plano-coluna-sub">
            Até {teto || 30} consultas concluídas por mês, {plano.usuarios_inclusos ?? 2} acessos no painel
            (dentista e auxiliar ou secretária)
          </p>
          <ul class="plano-lista">
            {GRATIS_INCLUI.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
        <div class="plano-coluna plano-coluna-pago">
          <p class="plano-coluna-titulo">Plano pago</p>
          <p class="plano-coluna-sub">Consultas concluídas sem limite, mais:</p>
          <ul class="plano-lista">
            {Object.entries(plano.recursos_pagos).map(([id, nome]) => (
              <li key={id} class={plano.recursos[id] ? "is-on" : undefined}>{nome}</li>
            ))}
          </ul>
        </div>
      </div>

      <AssinarThelinkpays estado={tlp} />
      {!tlp?.ligado && (<>
      {!pago && (
        <div class="plano-proposta">
          <p class="plano-proposta-selo">Valores em estudo</p>
          <p class="plano-proposta-aviso">{plano.proposta.aviso}</p>
          <div class="plano-proposta-linha">
            <span>Plano pago</span>
            <span class="font-mono">{formatBRL(plano.proposta.planoPagoMensal)} por mês</span>
          </div>
          <div class="plano-proposta-linha">
            <span>No plano anual</span>
            <span class="font-mono">{formatBRL(plano.proposta.planoPagoMensalNoAnual)} por mês</span>
          </div>
          {plano.proposta.addOns.map((a) => (
            <div key={a.id} class="plano-proposta-linha">
              <span>{a.nome}</span>
              <span class="font-mono">{formatBRL(a.preco)} {a.periodo}</span>
            </div>
          ))}
          <a
            class="btn-primary"
            style={{ textDecoration: "none", marginTop: 16 }}
            href={`mailto:suporte@facin.app?subject=${assunto}`}
          >
            Falar com o suporte do facin.app
          </a>
          <p class="plano-proposta-rodape">
            A ativação é manual, feita pelo suporte. Nenhum pagamento é pedido por aqui.
          </p>
        </div>
      )}
      </>)}
    </div>
  );
}
