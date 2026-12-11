/** Estado do plano no painel: um fetch, compartilhado pelas telas. */
import { createContext, type ComponentChildren } from "preact";
import { useCallback, useContext, useEffect, useState } from "preact/hooks";
import { api, type SituacaoPlano } from "../api";

interface PlanoCtx {
  plano: SituacaoPlano | null;
  recarregar: () => void;
  abrirPlano: () => void;
}

const Ctx = createContext<PlanoCtx>({ plano: null, recarregar: () => {}, abrirPlano: () => {} });

export function PlanoProvider(props: { children: ComponentChildren; abrirPlano: () => void }) {
  const [plano, setPlano] = useState<SituacaoPlano | null>(null);
  const recarregar = useCallback(() => {
    api<SituacaoPlano>("GET", "/api/owner/plano").then(setPlano).catch(() => {});
  }, []);
  useEffect(() => { recarregar(); }, [recarregar]);
  return <Ctx.Provider value={{ plano, recarregar, abrirPlano: props.abrirPlano }}>{props.children}</Ctx.Provider>;
}

export function usePlano(): PlanoCtx {
  return useContext(Ctx);
}

const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

export function mesExtenso(mes: string): string {
  const m = Number(mes.slice(5, 7));
  return MESES[m - 1] ?? mes;
}

/** "2 dias e 5 horas" até o instante dado. */
export function tempoAte(iso: string | null, agora: Date = new Date()): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - agora.getTime();
  if (ms <= 0) return "0 horas";
  const horas = Math.ceil(ms / 3_600_000);
  const dias = Math.floor(horas / 24);
  const resto = horas % 24;
  const h = `${resto} ${resto === 1 ? "hora" : "horas"}`;
  if (dias === 0) return h;
  const d = `${dias} ${dias === 1 ? "dia" : "dias"}`;
  return resto === 0 ? d : `${d} e ${h}`;
}
