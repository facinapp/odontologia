/** Tela Caixa — receita do dia por forma e por dentista. */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { formatBRL, hojeISO } from "../lib/format";
import { DateInput, parseDateInput, formatDateInput } from "./date-input";
import { EmptyState, PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { RecursoPago } from "./recurso-pago";
import { usePlano } from "../lib/plano";

export function CaixaView() {
  const [data, setData] = useState(hojeISO());
  const [caixa, setCaixa] = useState<null | {
    total: number; por_forma: Record<string, number>;
    recebimento_por_dentista: Array<{ dentista_id: number; dentista_name: string; total: number; comissao: number; atendimentos: number }>;
    procedimentos: number; sinais: number;
    recursos_bloqueados?: string[];
  }>(null);
  const { abrirPlano } = usePlano();
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar(d: string) {
    setCarregando(true);
    setErro("");
    try {
      const c = await api<typeof caixa>("GET", `/api/owner/caixa?data=${d}`);
      setCaixa(c);
    } catch (e) {
      setErro((e as Error).message);
      setCaixa(null);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  const porDentistaBloqueado = Boolean(caixa?.recursos_bloqueados?.includes("caixa_por_dentista"));
  const semMovimento = Boolean(
    caixa && caixa.total === 0 && Object.keys(caixa.por_forma).length === 0 && caixa.recebimento_por_dentista.length === 0,
  );

  return (
    <div>
      <ScreenHeader
        title="Caixa"
        subtitle="Receita do dia, formas de pagamento e comissões."
      />
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) setData(iso);
          }}
        />
      </div>
      {carregando && <PageSkeleton rows={4} label="Carregando caixa" />}
      {erro && !carregando && <StateError message={erro} onRetry={() => carregar(data)} />}
      {caixa && !carregando && (
        <div>
          <div class="card" style={{ textAlign: "center", marginBottom: 12 }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 32, fontWeight: 700 }}>{formatBRL(caixa.total)}</p>
            <p style={{ margin: 0, color: "#57534C", fontSize: 14 }}>
              {caixa.procedimentos} procedimentos concluídos
            </p>
          </div>

          {semMovimento ? (
            <EmptyState
              title="Sem movimento neste dia"
              description="Conclua consultas em Hoje para alimentar o caixa."
            />
          ) : (
            <>
              <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Por forma de pagamento</h2>
              {Object.keys(caixa.por_forma).length === 0 && (
                <p style={{ color: "#57534C" }}>Nenhum pagamento registrado.</p>
              )}
              {Object.entries(caixa.por_forma).map(([forma, valor]) => (
                <div key={forma} class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between", minHeight: 48, alignItems: "center" }}>
                  <span style={{ textTransform: "capitalize" }}>{forma}</span>
                  <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(valor)}</span>
                </div>
              ))}
              {caixa.sinais > 0 && (
                <div class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between", minHeight: 48, alignItems: "center" }}>
                  <span>Sinais confirmados</span>
                  <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(caixa.sinais)}</span>
                </div>
              )}
              <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Recebimento por dentista</h2>
              {porDentistaBloqueado && (
                <RecursoPago
                  titulo="Quanto cada dentista atendeu e a comissão"
                  descricao="O total do dia e as formas de pagamento seguem aqui no grátis. O detalhe por dentista, com comissão, faz parte do plano pago."
                  onVerPlano={abrirPlano}
                />
              )}
              {!porDentistaBloqueado && caixa.recebimento_por_dentista.length === 0 && <p style={{ color: "#57534C" }}>Nenhum recebimento neste dia.</p>}
              {caixa.recebimento_por_dentista.map((c) => (
                <div key={c.dentista_id} class="card" style={{ marginBottom: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span>{c.dentista_name}</span>
                    <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(c.total)}</span>
                  </div>
                  <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>
                    {c.atendimentos} {c.atendimentos === 1 ? "procedimento" : "procedimentos"}
                    {c.comissao > 0 ? ` · comissão ${formatBRL(c.comissao)}` : ""}
                  </p>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
