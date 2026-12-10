/** Tela Dentistas — equipe, especialidade, CRO e comissão. */
import { useEffect, useState } from "preact/hooks";
import { api, type Dentista } from "../api";
import { EmptyState, PageSkeleton, StateError } from "./page-states";
import { ScreenHeader } from "./screen-header";
import { FeedbackOk } from "./feedback";

export function DentistasView() {
  const [dentistas, setDentistas] = useState<Dentista[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [editDent, setEditDent] = useState<null | Dentista>(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [novoDent, setNovoDent] = useState({
    name: "", title: "", cro: "", comissao_percent: 0,
  });

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const p = await api<{ dentistas: Dentista[] }>("GET", "/api/owner/dentistas");
      setDentistas(p.dentistas);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function criarDentista() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/dentistas", {
        ...novoDent,
        email: "",
        color: "#12663D",
      });
      setNovoDent({ name: "", title: "", cro: "", comissao_percent: 0 });
      setMostrarForm(false);
      setOk("Dentista cadastrado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarDentista() {
    if (!editDent) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/dentistas/${editDent.id}`, editDent);
      setEditDent(null);
      setOk("Dentista atualizado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function removerDentista(id: number) {
    setErro("");
    setOk("");
    try {
      await api("DELETE", `/api/owner/dentistas/${id}`);
      setOk("Dentista removido.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  if (carregando && dentistas.length === 0 && !erro) {
    return <PageSkeleton rows={4} label="Carregando dentistas" />;
  }

  return (
    <div>
      <ScreenHeader
        title="Dentistas"
        subtitle="Quem atende no consultório."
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
          <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo dentista</p>
          <label class="label">Nome</label>
          <input class="field" placeholder="Nome do dentista" value={novoDent.name} onInput={(e) => setNovoDent({ ...novoDent, name: (e.target as HTMLInputElement).value })} />
          <div style={{ marginTop: 12 }}>
            <label class="label">Especialidade</label>
            <input class="field" placeholder="Ex.: Clínica geral" value={novoDent.title} onInput={(e) => setNovoDent({ ...novoDent, title: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
            <div style={{ flex: 1 }}>
              <label class="label">CRO</label>
              <input class="field" placeholder="00000" value={novoDent.cro} onInput={(e) => setNovoDent({ ...novoDent, cro: (e.target as HTMLInputElement).value })} />
            </div>
            <div style={{ flex: 1 }}>
              <label class="label">Comissão %</label>
              <input class="field" type="number" value={novoDent.comissao_percent} onInput={(e) => setNovoDent({ ...novoDent, comissao_percent: Number((e.target as HTMLInputElement).value) })} />
            </div>
          </div>
          <button class="btn-primary" style={{ marginTop: 16 }} disabled={!novoDent.name} onClick={criarDentista}>
            Cadastrar dentista
          </button>
        </div>
      )}

      {!carregando && !erro && dentistas.length === 0 && (
        <EmptyState
          title="Nenhum dentista cadastrado"
          description="Cadastre quem atende para liberar horários na agenda e na página pública."
          action={<button class="btn-primary" onClick={() => setMostrarForm(true)}>Cadastrar dentista</button>}
        />
      )}

      {dentistas.map((p) => (
        <div key={p.id} class="card" style={{ marginBottom: 12 }}>
          {editDent?.id === p.id ? (
            <div>
              <label class="label">Nome</label>
              <input class="field" value={editDent.name} onInput={(e) => setEditDent({ ...editDent, name: (e.target as HTMLInputElement).value })} />
              <div style={{ marginTop: 8 }}>
                <label class="label">Especialidade</label>
                <input class="field" value={editDent.title} onInput={(e) => setEditDent({ ...editDent, title: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <div style={{ flex: 1 }}>
                  <label class="label">CRO</label>
                  <input class="field" value={editDent.cro} onInput={(e) => setEditDent({ ...editDent, cro: (e.target as HTMLInputElement).value })} />
                </div>
                <div style={{ flex: 1 }}>
                  <label class="label">Comissão %</label>
                  <input class="field" type="number" value={editDent.comissao_percent ?? 0} onInput={(e) => setEditDent({ ...editDent, comissao_percent: Number((e.target as HTMLInputElement).value) })} />
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-primary" style={{ height: 48 }} onClick={salvarDentista}>Salvar</button>
                <button class="btn-secondary" style={{ height: 48 }} onClick={() => setEditDent(null)}>Cancelar</button>
              </div>
            </div>
          ) : (
            <>
              <p style={{ margin: 0, fontWeight: 600 }}>{p.name}</p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                {p.title}{p.cro ? ` · CRO ${p.cro}` : ""}
                {p.comissao_percent ? ` · comissão ${p.comissao_percent}%` : ""}
              </p>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => setEditDent(p)}>Editar</button>
                <button class="btn-secondary" style={{ height: 48, flex: 1 }} onClick={() => removerDentista(p.id)}>Remover</button>
              </div>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
