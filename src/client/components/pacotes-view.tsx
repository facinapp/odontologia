/** Tela Pacotes — sessões inclusas, preço e validade. */
import { useEffect, useState } from "preact/hooks";
import { api, type Pacote } from "../api";
import { formatBRL } from "../lib/format";
import { EmptyState, PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { FeedbackOk } from "./feedback";

export function PacotesView() {
  const [pacotes, setPacotes] = useState<Pacote[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [editPacote, setEditPacote] = useState<null | Pacote>(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [novoPacote, setNovoPacote] = useState({
    nome: "", sessoes_inclusas: 3, preco: 0, validade_dias: 90,
  });

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const pc = await api<{ pacotes: Pacote[] }>("GET", "/api/owner/pacotes");
      setPacotes(pc.pacotes);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function criarPacote() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/pacotes", { ...novoPacote, ativo: 1 });
      setNovoPacote({ nome: "", sessoes_inclusas: 3, preco: 0, validade_dias: 90 });
      setMostrarForm(false);
      setOk("Pacote criado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarPacote() {
    if (!editPacote) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/pacotes/${editPacote.id}`, editPacote);
      setEditPacote(null);
      setOk("Pacote atualizado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function desativarPacote(p: Pacote) {
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/pacotes/${p.id}`, { ...p, ativo: p.ativo ? 0 : 1 });
      setOk(p.ativo ? "Pacote desativado." : "Pacote reativado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  if (carregando && pacotes.length === 0 && !erro) {
    return <PageSkeleton rows={4} label="Carregando pacotes" />;
  }

  return (
    <div>
      <ScreenHeader
        title="Pacotes"
        subtitle="Créditos de sessão com validade."
        action={
          <button class="btn-primary" style={{ width: "auto", height: 48, padding: "0 16px" }} onClick={() => setMostrarForm((v) => !v)}>
            {mostrarForm ? "Fechar" : "Novo"}
          </button>
        }
      />
      {erro && <StateError message={erro} onRetry={carregar} />}
      <FeedbackOk message={ok} />

      {mostrarForm && (
        <div class="card" style={{ marginBottom: 16 }}>
          <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo pacote</p>
          <label class="label">Nome</label>
          <input class="field" placeholder="Ex.: Clareamento 3 sessões" value={novoPacote.nome} onInput={(e) => setNovoPacote({ ...novoPacote, nome: (e.target as HTMLInputElement).value })} />
          <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
            <div style={{ flex: 1 }}>
              <label class="label">Sessões</label>
              <input class="field" type="number" value={novoPacote.sessoes_inclusas} onInput={(e) => setNovoPacote({ ...novoPacote, sessoes_inclusas: Number((e.target as HTMLInputElement).value) })} />
            </div>
            <div style={{ flex: 1 }}>
              <label class="label">Preço (R$)</label>
              <input class="field" type="number" value={novoPacote.preco} onInput={(e) => setNovoPacote({ ...novoPacote, preco: Number((e.target as HTMLInputElement).value) })} />
            </div>
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Validade (dias)</label>
            <input class="field" type="number" value={novoPacote.validade_dias} onInput={(e) => setNovoPacote({ ...novoPacote, validade_dias: Number((e.target as HTMLInputElement).value) })} />
          </div>
          <button class="btn-primary" style={{ marginTop: 16 }} disabled={!novoPacote.nome} onClick={criarPacote}>
            Criar pacote
          </button>
        </div>
      )}

      {!carregando && !erro && pacotes.length === 0 && (
        <EmptyState
          title="Nenhum pacote ainda"
          description="Crie pacotes de sessões para vincular aos pacientes na ficha."
          action={<button class="btn-primary" onClick={() => setMostrarForm(true)}>Criar pacote</button>}
        />
      )}

      {pacotes.map((p) => (
        <div key={p.id} class="card" style={{ marginBottom: 12, opacity: p.ativo ? 1 : 0.6 }}>
          {editPacote?.id === p.id ? (
            <div>
              <label class="label">Nome</label>
              <input class="field" value={editPacote.nome} onInput={(e) => setEditPacote({ ...editPacote, nome: (e.target as HTMLInputElement).value })} />
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <div style={{ flex: 1 }}>
                  <label class="label">Sessões</label>
                  <input class="field" type="number" value={editPacote.sessoes_inclusas} onInput={(e) => setEditPacote({ ...editPacote, sessoes_inclusas: Number((e.target as HTMLInputElement).value) })} />
                </div>
                <div style={{ flex: 1 }}>
                  <label class="label">Preço</label>
                  <input class="field" type="number" value={editPacote.preco} onInput={(e) => setEditPacote({ ...editPacote, preco: Number((e.target as HTMLInputElement).value) })} />
                </div>
              </div>
              <div style={{ marginTop: 8 }}>
                <label class="label">Validade (dias)</label>
                <input class="field" type="number" value={editPacote.validade_dias} onInput={(e) => setEditPacote({ ...editPacote, validade_dias: Number((e.target as HTMLInputElement).value) })} />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-primary" style={{ height: 48 }} onClick={salvarPacote}>Salvar</button>
                <button class="btn-secondary" style={{ height: 48 }} onClick={() => setEditPacote(null)}>Cancelar</button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <p style={{ margin: 0, fontWeight: 600 }}>{p.nome}{p.ativo ? "" : " (inativo)"}</p>
                <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(p.preco)}</p>
              </div>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                {p.sessoes_inclusas} sessões · válido por {p.validade_dias} dias
              </p>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => setEditPacote(p)}>Editar</button>
                <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => desativarPacote(p)}>
                  {p.ativo ? "Desativar" : "Reativar"}
                </button>
              </div>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
