# Política de segurança

## Como relatar uma vulnerabilidade

Não abra issue pública para um problema de segurança. Escreva para
[usefacin@gmail.com](mailto:usefacin@gmail.com) com o que você encontrou, como
reproduzir e o que um atacante consegue com isso. Respondemos em até uma semana.

Nunca inclua dado real de paciente (prontuário, alergias, telefone) no relato.

## O que está em escopo

O facin odontologia é um app multi-consultório (Cloudflare Workers + D1). Está em
escopo qualquer coisa que:

- deixe um consultório ler ou alterar dados de outro;
- exponha dado de paciente (prontuário, alergias, observações, telefone) por uma
  rota aberta;
- permita entrar no painel sem o token do próprio consultório, ou contornar o
  limite de tentativas de PIN, senha ou cadastro;
- permita marcar o plano pago sem passar pelo thelinkpays ou pelo suporte.

Fora de escopo: o que exige já controlar a conta Cloudflare ou o banco D1.
