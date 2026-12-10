/** Tela Procedimentos — lista, criação, edição e remoção. */
import { useEffect, useState } from "preact/hooks";
import { api, type Procedimento } from "../api";
import { formatBRL } from "../lib/format";
import { EmptyState, PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { FeedbackOk } from "./feedback";

export function ProcedimentosView() {
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [editProc, setEditProc] = useState<null | Procedimento>(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [novoProc, setNovoProc] = useState({
    name: "", description: "", duration: 45, price: 120, exige_sinal: 0,
  });

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const a = await api<{ procedimentos: Procedimento[] }>("GET", "/api/owner/procedimentos");
      setProcedimentos(a.procedimentos);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function criarProcedimento() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/procedimentos", {
        ...novoProc,
        color: "#12663D",
        category: "odontologia",
      });
      setNovoProc({ name: "", description: "", duration: 45, price: 120, exige_sinal: 0 });
      setMostrarForm(false);
      setOk("Procedimento criado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarProcedimento() {
    if (!editProc) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/procedimentos/${editProc.id}`, editProc);
      setEditProc(null);
      setOk("Procedimento atualizado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function removerProcedimento(id: number) {
    setErro("");
    setOk("");
    try {
      await api("DELETE", `/api/owner/procedimentos/${id}`);
      setOk("Procedimento removido.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  if (carregando && procedimentos.length === 0 && !erro) {
    return <PageSkeleton rows={4} label="Carregando procedimentos" />;
  }

  return (
    <div>
      <ScreenHeader
        title="Procedimentos"
        subtitle="O que o consultório oferece, com preço e duração."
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
          <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo procedimento</p>
          <label class="label">Nome</label>
          <input class="field" placeholder="Ex.: Limpeza" value={novoProc.name} onInput={(e) => setNovoProc({ ...novoProc, name: (e.target as HTMLInputElement).value })} />
          <div style={{ marginTop: 12 }}>
            <label class="label">Descrição</label>
            <input class="field" placeholder="O que inclui" value={novoProc.description} onInput={(e) => setNovoProc({ ...novoProc, description: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
            <div style={{ flex: 1 }}>
              <label class="label">Duração (min)</label>
              <input class="field" type="number" value={novoProc.duration} onInput={(e) => setNovoProc({ ...novoProc, duration: Number((e.target as HTMLInputElement).value) })} />
            </div>
            <div style={{ flex: 1 }}>
              <label class="label">Preço (R$)</label>
              <input class="field" type="number" value={novoProc.price} onInput={(e) => setNovoProc({ ...novoProc, price: Number((e.target as HTMLInputElement).value) })} />
            </div>
          </div>
          <button class="btn-primary" style={{ marginTop: 16 }} disabled={!novoProc.name} onClick={criarProcedimento}>
            Criar procedimento
          </button>
        </div>
      )}

      {!carregando && !erro && procedimentos.length === 0 && (
        <EmptyState
          title="Nenhum procedimento cadastrado"
          description="Cadastre limpeza, restauração e o que mais o consultório faz. O preço aparece na página pública."
          action={<button class="btn-primary" onClick={() => setMostrarForm(true)}>Criar procedimento</button>}
        />
      )}

      {procedimentos.map((a) => (
        <div key={a.id} class="card" style={{ marginBottom: 12 }}>
          {editProc?.id === a.id ? (
            <div>
              <label class="label">Nome</label>
              <input class="field" value={editProc.name} onInput={(e) => setEditProc({ ...editProc, name: (e.target as HTMLInputElement).value })} />
              <div style={{ marginTop: 8 }}>
                <label class="label">Descrição</label>
                <input class="field" value={editProc.description} onInput={(e) => setEditProc({ ...editProc, description: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <div style={{ flex: 1 }}>
                  <label class="label">Duração</label>
                  <input class="field" type="number" value={editProc.duration} onInput={(e) => setEditProc({ ...editProc, duration: Number((e.target as HTMLInputElement).value) })} />
                </div>
                <div style={{ flex: 1 }}>
                  <label class="label">Preço</label>
                  <input class="field" type="number" value={editProc.price} onInput={(e) => setEditProc({ ...editProc, price: Number((e.target as HTMLInputElement).value) })} />
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-primary" style={{ height: 48 }} onClick={salvarProcedimento}>Salvar</button>
                <button class="btn-secondary" style={{ height: 48 }} onClick={() => setEditProc(null)}>Cancelar</button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <p style={{ margin: 0, fontWeight: 600 }}>{a.name}</p>
                <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(a.price)}</p>
              </div>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                {a.duration} min{a.exige_sinal ? " · exige sinal" : ""}
              </p>
              {a.description && <p style={{ margin: "4px 0 0", color: "#4A4640", fontSize: 14 }}>{a.description}</p>}
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => setEditProc(a)}>Editar</button>
                <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => removerProcedimento(a.id)}>Remover</button>
              </div>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
