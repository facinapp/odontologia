/** Landing do consultório — vitrine pública + entrada do agendamento. */
import { useEffect, useState } from "preact/hooks";
import { api, type Procedimento, type Dentista } from "../api";
import { LoadBusy, LoadError } from "../components/load-state";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function Landing() {
  const [nome, setNome] = useState("");
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [dentistas, setDentistas] = useState<Dentista[]>([]);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    setCarregando(true);
    setErro("");
    try {
      const [loja, procs, dents] = await Promise.all([
        api<{ nome: string }>("GET", "/api/public/loja"),
        api<{ procedimentos: Procedimento[] }>("GET", "/api/public/procedimentos"),
        api<{ dentistas: Dentista[] }>("GET", "/api/public/dentistas"),
      ]);
      setNome(loja.nome || "");
      setProcedimentos(procs.procedimentos);
      setDentistas(dents.dentistas);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar a página.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
      <header style={{ padding: "24px 0 8px" }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 28, color: "#12663D", letterSpacing: "-0.02em" }}>facin</p>
        <h1 style={{ margin: "12px 0 8px", fontSize: 32, lineHeight: 1.15, letterSpacing: "-0.02em" }}>
          {nome || "Agende seu procedimento"}
        </h1>
        <p style={{ margin: 0, color: "#4A4640", fontSize: 17 }}>
          Escolha o procedimento, o dentista e o horário. Sem aplicativo, sem cadastro longo.
        </p>
      </header>

      <a href="/agendar" class="btn-primary" style={{ textDecoration: "none", margin: "20px 0" }}>
        Agendar consulta
      </a>
      <a href="/agendar?ver=1" class="btn-secondary" style={{ textDecoration: "none", marginBottom: 12 }}>
        Ver ou cancelar consulta
      </a>

      {carregando && <LoadBusy>Carregando...</LoadBusy>}
      {erro && !carregando && <LoadError mensagem={erro} onRetry={carregar} />}

      <h2 style={{ fontSize: 20, margin: "28px 0 12px" }}>Procedimentos</h2>
      {!carregando && !erro && procedimentos.length === 0 && (
        <p style={{ color: "#57534C" }}>Nenhum procedimento cadastrado ainda.</p>
      )}
      {procedimentos.map((proc) => (
        <div key={proc.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 17 }}>{proc.name}</p>
              {proc.description && (
                <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{proc.description}</p>
              )}
              <p style={{ margin: "8px 0 0", color: "#57534C", fontSize: 14 }}>
                {proc.duration} min
              </p>
            </div>
            <p class="font-mono" style={{ margin: 0, fontWeight: 700, whiteSpace: "nowrap" }}>
              {formatBRL(proc.price)}
            </p>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 20, margin: "28px 0 12px" }}>Dentistas</h2>
      {!carregando && !erro && dentistas.length === 0 && (
        <p style={{ color: "#57534C" }}>Equipe em cadastro.</p>
      )}
      {dentistas.map((dent) => (
        <div key={dent.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{dent.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
            {dent.title}{dent.cro ? ` · CRO ${dent.cro}` : ""}
          </p>
        </div>
      ))}

      <div class="card" style={{ marginTop: 28, background: "#E3F1EA", border: "none" }}>
        <p style={{ margin: 0, fontWeight: 600 }}>O preço já está na tela.</p>
        <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 15 }}>
          Cada procedimento mostra o valor. Você agenda sabendo quanto custa.
        </p>
      </div>

      <footer style={{ marginTop: 32, paddingTop: 16, borderTop: "1px solid #D4CEC2", color: "#57534C", fontSize: 14 }}>
        <p style={{ margin: 0 }}>
          odontologia.facin.app é a plataforma de agendamento e gestão para consultórios odontológicos.
        </p>
        <p style={{ margin: "8px 0 0" }}>
          <a href="/privacidade" style={{ color: "#12663D" }}>Política de Privacidade</a>
          {" · "}
          <a href="/painel" style={{ color: "#12663D" }}>Painel do dono</a>
        </p>
      </footer>
    </div>
  );
}
