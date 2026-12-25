// Política de Privacidade pública do facin.app — GET /privacidade.
//
// 100% pública por construção: vive fora de /api/*, e o guarda do dono em
// index.ts só cobre /api/*. Servida pelo Worker (HTML no corpo da
// resposta, sem JS do SPA) — por isso o wrangler.toml inclui
// "/privacidade" no run_worker_first; sem isso o SPA fallback serviria o
// index.html e a política não estaria no HTML. É a URL que o Google pede
// na tela de consentimento OAuth.

export const PRIVACIDADE_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Política de Privacidade</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #F4F1EA;
    color: #181715;
    font-family: Outfit, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    line-height: 1.6;
  }
  main { max-width: 40rem; margin: 0 auto; padding: 2.5rem 1.25rem 3rem; }
  .marca {
    font-size: 1.5rem;
    font-weight: 800;
    letter-spacing: -0.02em;
    color: #12663D;
    margin: 0;
  }
  h1 { font-size: 1.75rem; line-height: 1.25; letter-spacing: -0.02em; margin: 1.5rem 0 0.5rem; }
  h2 { font-size: 1.125rem; margin: 2rem 0 0.5rem; color: #12663D; }
  p, li { margin: 0.5rem 0; }
  ul { padding-left: 1.25rem; }
  a { color: #12663D; }
  .voltar { display: inline-block; margin-top: 2.5rem; font-weight: 600; text-decoration: none; }
  footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid #D4CEC2; color: #57534C; font-size: 0.875rem; }
</style>
</head>
<body>
<main>
  <p class="marca">facin.app</p>
  <h1>Política de Privacidade</h1>
  <p>odontologia.facin.app é a plataforma de agendamento e gestão para consultórios odontológicos.</p>

  <h2>Quem é quem (LGPD)</h2>
  <ul>
    <li><strong>Controlador:</strong> o consultório odontológico onde você agenda. É ele quem decide quais dados do paciente guardar e para quê, e quem responde pelo prontuário.</li>
    <li><strong>Operador:</strong> o facin.app, que fornece o sistema e trata os dados só em nome do consultório e conforme as instruções dele. Não usamos os dados dos pacientes para nenhuma finalidade própria.</li>
  </ul>

  <h2>Dados que coletamos</h2>
  <ul>
    <li><strong>Do paciente</strong>, que agenda um procedimento: nome, telefone, e-mail (se informado), agendamentos, procedimentos escolhidos e o que o dentista registra no prontuário (dente ou região, observações clínicas, alergias, retorno). Dado de saúde é dado pessoal sensível (LGPD, art. 5º, II, e art. 11).</li>
    <li><strong>Do consentimento:</strong> quando o paciente marca o termo na agenda online, guardamos a data, a hora e a versão do termo aceito. O termo nunca vem marcado e o consultório não pode marcá-lo pelo paciente.</li>
    <li><strong>Do dono do consultório:</strong> quando ele entra com a conta Google, nome e e-mail da conta Google; quando cria a conta com e-mail e senha, o e-mail informado.</li>
  </ul>

  <h2>Para que usamos os dados</h2>
  <p>Usamos os dados para o agendamento, a agenda do dia, o prontuário, o histórico do paciente e os lembretes. A base legal é o consentimento do paciente e a tutela da saúde em procedimento feito por profissional de saúde (LGPD, art. 11, II, "a" e "f").</p>

  <h2>Quem vê os dados</h2>
  <p>Só o consultório, depois de entrar com a conta ou o PIN dele. A agenda online mostra ao paciente apenas data, hora, procedimento, dentista e situação do agendamento, nunca o prontuário ou dados de outros pacientes.</p>

  <h2>Compartilhamento</h2>
  <p>Não vendemos os seus dados nem os compartilhamos com terceiros. Só o necessário para o aplicativo funcionar, a hospedagem na Cloudflare e o login via Google.</p>

  <h2>Seus direitos como titular</h2>
  <p>Você pode pedir ao consultório a confirmação do tratamento, acesso, cópia (o consultório exporta todos os seus dados num arquivo), correção ou exclusão dos seus dados, inclusive do prontuário, e revogar o consentimento (LGPD, art. 18). A exclusão pode ser limitada quando a lei obriga o consultório a guardar o prontuário.</p>

  <h2>Contato do titular</h2>
  <p>Fale primeiro com o consultório onde você agendou (telefone e endereço estão na página de agendamento dele). Se não tiver resposta, ou para falar com o operador, escreva para <a href="mailto:usefacin@gmail.com">usefacin@gmail.com</a>, que encaminhamos ao consultório responsável.</p>

  <p><a class="voltar" href="/">← Voltar para o agendamento</a></p>
  <footer>odontologia.facin.app. Agendamento e gestão para consultórios odontológicos.</footer>
</main>
</body>
</html>`;

export function registerPrivacidadeRoute(app: {
  get: (path: string, handler: (c: { html: (body: string) => Response }) => Response) => void;
}): void {
  app.get("/privacidade", (c) => c.html(PRIVACIDADE_HTML));
}
