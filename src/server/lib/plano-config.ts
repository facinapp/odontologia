/**
 * Ponto ÚNICO de configuração do plano facin para odontologia.
 *
 * Tetos e preços são PROPOSTA até a decisão do Tales. Nenhum valor daqui
 * é cobrado: não existe gateway, Pix automático nem webhook. A ativação
 * do plano pago é manual (suporte) e fica registrada no D1.
 */

export const PLANO_CONFIG = {
  /** Consultas concluídas por mês no plano grátis. */
  tetoGratisConsultasMes: 30,
  /** Aviso no painel ao chegar nesta fração do teto. */
  avisoPercent: 80,
  /** Carência depois de bater o teto, com tudo funcionando. */
  carenciaHoras: 72,
  /** Usuários no painel do grátis: o dentista e uma auxiliar ou secretária. */
  usuariosGratis: 2,
  fusoHorario: "America/Sao_Paulo",
  marcaAtribuicao: "Consulta marcada pelo facin.app",
  precoProposta: {
    planoPagoMensal: 59.9,
    planoPagoMensalNoAnual: 49.9,
    addOns: [
      { id: "dentista_extra", nome: "Dentista extra", preco: 29.9, periodo: "por mês" },
      { id: "usuario_extra", nome: "Usuário extra do painel", preco: 9.9, periodo: "por mês" },
    ],
  },
} as const;

export type Plano = "gratis" | "pago";

/** Recursos do plano pago (o prontuário e o histórico nunca entram aqui). */
export const RECURSOS_PAGOS = {
  hora_de_voltar: "Lista Hora de voltar com mensagem pronta",
  caixa_por_dentista: "Recebimento detalhado por dentista no caixa",
  fila_mensagens: "Fila de mensagens do dia em uma lista só",
  usuarios_extras: "Mais usuários no painel",
  sem_marca: "Página pública sem a marca facin",
} as const;

export type RecursoPago = keyof typeof RECURSOS_PAGOS;
