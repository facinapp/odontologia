/**
 * Casca do painel: autenticação, navegação principal e menu Mais.
 * Cada módulo vive em seu próprio componente em components/.
 */
import { useEffect, useState } from "preact/hooks";
import { api, getToken, setToken } from "./api";
import { LoginView } from "./components/login-view";
import { SettingsView } from "./components/settings-view";
import { MessagesView } from "./components/messages-view";
import { HojeView } from "./components/hoje-view";
import { AgendaView } from "./components/agenda-view";
import { PacientesView } from "./components/pacientes-view";
import { ProcedimentosView } from "./components/procedimentos-view";
import { DentistasView } from "./components/dentistas-view";
import { PacotesView } from "./components/pacotes-view";
import { CaixaView } from "./components/caixa-view";
import { LembretesView } from "./components/lembretes-view";
import { MaisMenu, type AbaPainel } from "./components/mais-menu";
import { PageSkeleton, StateError } from "./components/page-states";
import { PlanoView } from "./components/plano-view";
import { PlanoAviso } from "./components/plano-aviso";
import { PlanoProvider } from "./lib/plano";

const NAV_PRINCIPAL: Array<{ id: AbaPainel | "mais"; label: string }> = [
  { id: "hoje", label: "Hoje" },
  { id: "agenda", label: "Agenda" },
  { id: "pacientes", label: "Pacientes" },
  { id: "mais", label: "Mais" },
];

export function App() {
  const [logado, setLogado] = useState(false);
  const [checando, setChecando] = useState(true);
  const [erroSessao, setErroSessao] = useState("");
  const [aba, setAba] = useState<AbaPainel>("hoje");
  const [maisAberto, setMaisAberto] = useState(false);
  const [nomeConsultorio, setNomeConsultorio] = useState("");

  function checarSessao() {
    setChecando(true);
    setErroSessao("");
    const token = getToken();
    if (!token) {
      api<{ hasPin: boolean; accessConfigured?: boolean }>("GET", "/api/owner/status")
        .then((s) => {
          if (!s.hasPin && !s.accessConfigured) setLogado(true);
          setChecando(false);
        })
        .catch((e) => {
          setErroSessao((e as Error).message || "Não foi possível verificar a sessão.");
          setChecando(false);
        });
    } else {
      setLogado(true);
      setChecando(false);
    }
  }

  useEffect(() => { checarSessao(); }, []);

  useEffect(() => {
    if (!logado) return;
    api<{ nome?: string }>("GET", "/api/settings")
      .then((s) => setNomeConsultorio(s.nome || ""))
      .catch(() => setNomeConsultorio(""));
  }, [logado]);

  if (checando) {
    return (
      <div class="app-shell">
        <PageSkeleton rows={3} label="Carregando painel" />
      </div>
    );
  }
  if (erroSessao && !logado) {
    return (
      <div class="app-shell">
        <StateError message={erroSessao} onRetry={checarSessao} />
      </div>
    );
  }
  if (!logado) {
    return (
      <LoginView
        onLogin={() => setLogado(true)}
      />
    );
  }

  const primaria = aba === "hoje" || aba === "agenda" || aba === "pacientes";

  const abrirPlano = () => { setMaisAberto(false); setAba("plano"); };

  return (
    <PlanoProvider abrirPlano={abrirPlano}>
    <div class="app-shell">
      <header class="app-topbar">
        <div>
          <p class="app-brand">facin</p>
          {nomeConsultorio && (
            <p style={{ margin: "2px 0 0", color: "#57534C", fontSize: 13 }}>{nomeConsultorio}</p>
          )}
        </div>
        <div class="app-topbar-actions">
          <button
            class="btn-secondary"
            style={{ width: "auto", height: 48, padding: "0 14px" }}
            onClick={() => setMaisAberto(true)}
          >
            Mais
          </button>
        </div>
      </header>

      {aba !== "plano" && <PlanoAviso onAbrir={abrirPlano} />}

      {aba === "hoje" && <HojeView />}
      {aba === "agenda" && <AgendaView />}
      {aba === "pacientes" && <PacientesView />}
      {aba === "procedimentos" && <ProcedimentosView />}
      {aba === "dentistas" && <DentistasView />}
      {aba === "pacotes" && <PacotesView />}
      {aba === "caixa" && <CaixaView />}
      {aba === "lembretes" && <LembretesView />}
      {aba === "mensagens" && <MessagesView />}
      {aba === "ajustes" && <SettingsView />}
      {aba === "plano" && <PlanoView />}

      <nav class="bottom-nav" aria-label="Navegação principal">
        {NAV_PRINCIPAL.map((t) => {
          const ativa = t.id === "mais"
            ? maisAberto || !primaria
            : primaria && aba === t.id && !maisAberto;
          return (
            <button
              key={t.id}
              type="button"
              class={ativa ? "is-active" : undefined}
              onClick={() => {
                if (t.id === "mais") {
                  setMaisAberto(true);
                  return;
                }
                setMaisAberto(false);
                setAba(t.id as AbaPainel);
              }}
            >
              {t.label}
            </button>
          );
        })}
      </nav>

      <MaisMenu
        open={maisAberto}
        onClose={() => setMaisAberto(false)}
        onSelect={(id) => setAba(id)}
        onSair={() => { setToken(null); setLogado(false); }}
      />
    </div>
    </PlanoProvider>
  );
}
