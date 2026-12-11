/** Faixa de aviso do plano no topo do painel: 80%, carência e pausa. */
import { usePlano, mesExtenso, tempoAte } from "../lib/plano";

export function PlanoAviso(props: { onAbrir: () => void }) {
  const { plano } = usePlano();
  if (!plano || plano.estado === "pago" || plano.estado === "livre") return null;
  const mes = mesExtenso(plano.mes);

  let tom = "aviso";
  let titulo = "";
  let texto = "";
  if (plano.estado === "aviso") {
    titulo = `${plano.uso} de ${plano.teto} consultas concluídas em ${mes}`;
    texto = "Você está perto do limite do plano grátis. Nada muda por enquanto.";
  } else if (plano.estado === "carencia") {
    tom = "carencia";
    titulo = `Limite de ${mes} atingido. Faltam ${tempoAte(plano.carencia_ate)} de carência`;
    texto = "Tudo segue funcionando. Depois da carência, só a marcação de consultas novas pausa até o mês virar.";
  } else {
    tom = "pausado";
    titulo = "Consultas novas pausadas até o mês virar";
    texto = "Agenda já marcada, conclusão, caixa e prontuário seguem normais.";
  }

  return (
    <button type="button" class={`plano-aviso plano-aviso-${tom}`} onClick={props.onAbrir}>
      <span class="plano-aviso-titulo">{titulo}</span>
      <span class="plano-aviso-texto">{texto}</span>
      <span class="plano-aviso-link">Ver plano</span>
    </button>
  );
}
