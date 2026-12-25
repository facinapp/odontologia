/** Login do dono — marca facin, nome do consultório, conta e PIN. */
import { useEffect, useState } from "preact/hooks";
import { api, getTenant, setToken } from "../api";

export function LoginView(props: { onLogin: (tenant: string) => void }) {
  const [modo, setModo] = useState<"pin" | "conta">("conta");
  const [pin, setPin] = useState("");
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [nomeEstudio, setNomeEstudio] = useState("");
  const [cadastro, setCadastro] = useState(false);
  const [erroPin, setErroPin] = useState("");
  const [erroConta, setErroConta] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [criarPin, setCriarPin] = useState(false);
  const [nomeNegocio, setNomeNegocio] = useState("");
  const [recuperacaoAberta, setRecuperacaoAberta] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tenantHint = params.get("tenant") || getTenant() || "";
    const qs = tenantHint ? `?tenant=${encodeURIComponent(tenantHint)}` : "";
    api<{ nome?: string }>("GET", `/api/public/loja${qs}`)
      .then((loja) => setNomeNegocio(loja.nome || ""))
      .catch(() => setNomeNegocio(""));
  }, []);

  async function entrarPin() {
    setErroPin("");
    setCarregando(true);
    try {
      if (criarPin) {
        await api("POST", "/api/owner/setup", { pin });
      }
      const d = await api<{ token: string; tenant: string }>("POST", "/api/owner/login", { pin });
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.includes("Nenhum PIN criado")) {
        // O PIN se cria logado na conta (Ajustes › PIN do painel), com a senha.
        setCriarPin(false);
        setErroPin("Este consultório ainda não tem PIN. Entre com e-mail e senha e crie o PIN em Ajustes.");
      } else {
        setErroPin(msg);
      }
    } finally {
      setCarregando(false);
    }
  }

  async function entrarConta() {
    setErroConta("");
    setCarregando(true);
    try {
      const path = cadastro ? "/api/auth/cadastro" : "/api/auth/login";
      const body = cadastro
        ? { email, senha, nome_consultorio: nomeEstudio }
        : { email, senha };
      const d = await api<{ token: string; tenant: string }>("POST", path, body);
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      setErroConta((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  return (
    <div class="login-shell">
      <p class="login-brand-mark">facin</p>
      {nomeNegocio ? (
        <p class="login-shop-name">{nomeNegocio}</p>
      ) : (
        <p class="login-shop-name">Painel do consultório</p>
      )}
      <p style={{ color: "#57534C", margin: "8px 0 0", fontSize: 15, lineHeight: 1.45 }}>
        Entre com a conta do dono ou com o PIN do painel.
      </p>

      <div class="login-mode-tabs">
        <button
          type="button"
          class={`btn-secondary${modo === "conta" ? " is-active" : ""}`}
          onClick={() => { setModo("conta"); setErroPin(""); }}
        >
          Conta
        </button>
        <button
          type="button"
          class={`btn-secondary${modo === "pin" ? " is-active" : ""}`}
          onClick={() => { setModo("pin"); setErroConta(""); }}
        >
          PIN
        </button>
      </div>

      {modo === "pin" && (
        <div>
          {erroPin && (
            <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
              {erroPin}
            </p>
          )}
          <label class="label" htmlFor="pin">{criarPin ? "Crie o PIN de acesso" : "PIN de acesso"}</label>
          <input
            id="pin"
            class="field"
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="••••"
            maxLength={8}
            value={pin}
            onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 8))}
            onKeyDown={(e) => {
              if (e.key === "Enter") entrarPin();
            }}
          />
          <div class="pin-pad">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
              <button
                key={n}
                type="button"
                class="btn-secondary"
                onClick={() => setPin((p) => (p + String(n)).slice(0, 8))}
              >
                {n}
              </button>
            ))}
            <button type="button" class="btn-secondary" onClick={() => setPin("")}>Limpar</button>
            <button type="button" class="btn-secondary" onClick={() => setPin((p) => (p + "0").slice(0, 8))}>0</button>
            <button type="button" class="btn-secondary" onClick={() => setPin((p) => p.slice(0, -1))}>Apagar</button>
          </div>
          <button class="btn-primary" style={{ marginTop: 16 }} disabled={carregando || pin.length < 4} onClick={entrarPin}>
            {carregando ? "Entrando..." : criarPin ? "Criar PIN e entrar" : "Entrar com PIN"}
          </button>
        </div>
      )}

      {modo === "conta" && (
        <div>
          {erroConta && (
            <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
              {erroConta}
            </p>
          )}
          {cadastro && (
            <div style={{ marginBottom: 16 }}>
              <label class="label" htmlFor="nome-estudio">Nome do consultório</label>
              <input
                id="nome-estudio"
                class="field"
                placeholder="Ex.: Consultório Sorriso"
                value={nomeEstudio}
                onInput={(e) => setNomeEstudio((e.target as HTMLInputElement).value)}
              />
            </div>
          )}
          <label class="label" htmlFor="email">E-mail</label>
          <input
            id="email"
            class="field"
            inputMode="email"
            placeholder="você@exemplo.com"
            value={email}
            onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
          />
          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="senha">Senha</label>
            <input
              id="senha"
              class="field"
              type="password"
              placeholder="Sua senha"
              value={senha}
              onInput={(e) => setSenha((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") entrarConta();
              }}
            />
          </div>
          <button class="btn-primary" style={{ marginTop: 20 }} disabled={carregando} onClick={entrarConta}>
            {carregando ? "Entrando..." : cadastro ? "Criar conta e entrar" : "Entrar com conta"}
          </button>
          <button
            type="button"
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, marginTop: 16, cursor: "pointer", width: "100%", minHeight: 48 }}
            onClick={() => { setCadastro(!cadastro); setErroConta(""); }}
          >
            {cadastro ? "Já tenho conta" : "Criar conta do consultório"}
          </button>
          <button
            type="button"
            style={{ background: "none", border: "none", color: "#57534C", fontWeight: 500, marginTop: 4, cursor: "pointer", width: "100%", minHeight: 48, textDecoration: "underline" }}
            onClick={() => setRecuperacaoAberta((v) => !v)}
          >
            Esqueci a senha
          </button>
          {recuperacaoAberta && (
            <div class="login-recovery">
              <p style={{ margin: 0 }}>
                Para recuperar o acesso da conta, escreva para{" "}
                <a href="mailto:suporte@facin.app">suporte@facin.app</a>{" "}
                com o e-mail cadastrado. Se você entra só com PIN, use a aba PIN acima.
              </p>
            </div>
          )}
        </div>
      )}

      <p style={{ marginTop: "auto", paddingTop: 32, textAlign: "center", color: "#57534C", fontSize: 14 }}>
        <a href="/" style={{ color: "#12663D" }}>Voltar para a página do consultório</a>
      </p>
    </div>
  );
}
