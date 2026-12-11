/** Tela Lembretes — fila completa de WhatsApp manual. */
import { useEffect, useState } from "preact/hooks";
import { api, type FilaItem } from "../api";
import { formatDateInput } from "./date-input";
import { EmptyState, PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { FeedbackOk } from "./feedback";
import { RecursoPago } from "./recurso-pago";
import { usePlano } from "../lib/plano";

export function LembretesView() {
  const { plano, abrirPlano } = usePlano();
  if (plano && !plano.recursos.fila_mensagens) {
    return (
      <div>
        <ScreenHeader title="Lembretes" subtitle="Fila de WhatsApp para confirmação e retorno." />
        <RecursoPago
          titulo="Todas as mensagens do dia em uma lista só"
          descricao="No grátis, as confirmações e lembretes de cada consulta ficam em Hoje, com o botão para enviar no seu WhatsApp. A fila completa, com histórico do que já foi enviado, faz parte do plano pago."
          onVerPlano={abrirPlano}
        />
      </div>
    );
  }
  return <FilaLembretes />;
}

function FilaLembretes() {
  const [fila, setFila] = useState<FilaItem[]>([]);
  const [filtro, setFiltro] = useState<"pendente" | "todos">("pendente");
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const f = await api<{ fila: FilaItem[] }>("GET", "/api/lembretes");
      setFila(f.fila);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function marcarEnviado(id: number) {
    setErro("");
    setOk("");
    try {
      await api("POST", `/api/lembretes/${id}/enviado`);
      setOk("Marcado como enviado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  const lista = filtro === "pendente"
    ? fila.filter((f) => f.status === "pendente")
    : fila;

  if (carregando && fila.length === 0 && !erro) {
    return <PageSkeleton rows={4} label="Carregando lembretes" />;
  }

  return (
    <div>
      <ScreenHeader
        title="Lembretes"
        subtitle="Fila de WhatsApp para confirmação e retorno."
      />

      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <button
          class="btn-secondary"
          style={{ height: 48, background: filtro === "pendente" ? "#E3F1EA" : undefined, borderColor: filtro === "pendente" ? "#12663D" : undefined }}
          onClick={() => setFiltro("pendente")}
        >
          Pendentes
        </button>
        <button
          class="btn-secondary"
          style={{ height: 48, background: filtro === "todos" ? "#E3F1EA" : undefined, borderColor: filtro === "todos" ? "#12663D" : undefined }}
          onClick={() => setFiltro("todos")}
        >
          Todos
        </button>
      </div>

      {erro && <StateError message={erro} onRetry={carregar} />}
      <FeedbackOk message={ok} />

      {!carregando && !erro && lista.length === 0 && (
        <EmptyState
          title={filtro === "pendente" ? "Nada pendente na fila" : "Fila vazia"}
          description="Quando houver consultas, a fila gera textos prontos para enviar no WhatsApp."
        />
      )}

      {lista.map((f) => (
        <div key={f.id} class="card" style={{ marginBottom: 12, opacity: f.status === "pendente" ? 1 : 0.7 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{f.paciente_name}</p>
            <span class="pill" style={{ background: f.status === "pendente" ? "#FBF0D9" : "#E3F1EA", color: f.status === "pendente" ? "#78440A" : "#0D4F2F" }}>
              {f.status === "pendente" ? "Pendente" : "Enviado"}
            </span>
          </div>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>
            {f.tipo === "confirmacao" ? "Confirmação" : "Lembrete"}
            {" · "}
            {formatDateInput(f.scheduled_date)} às {f.start_time}
            {" · "}
            {f.identifier}
          </p>
          <p style={{ margin: "8px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
          {f.status === "pendente" && (
            <div style={{ display: "flex", gap: 8 }}>
              <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 48, flex: 1 }}>
                Enviar no WhatsApp
              </a>
              <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
                Marcar enviado
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
