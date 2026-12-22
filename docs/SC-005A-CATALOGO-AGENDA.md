# SC-005A — Homologação de catálogo, agenda e reservas

## Resultado

Implementação concluída em `D:\secretaria-comercial`, preservando o núcleo comercial, SQLite, Baileys, Telegram, recuperação administrativa, STT, contrato independente de voz e histórico existente. A agenda permanece opcional e começa desativada.

## Catálogo

- Itens estruturados para produtos e serviços: nome, descrição, categoria, preço em centavos, moeda, condições, benefícios, disponibilidade, duração, referência opcional de imagem, situação e recursos vinculados.
- A tabela estruturada é a fonte canônica de preço e condição. Ela não é copiada para o FTS5; o núcleo consulta itens ativos e os injeta como contexto operacional da IA.
- Inativação é lógica e preserva histórico. Duplicidade ativa por nome/categoria é rejeitada.
- O painel permite cadastrar, editar e inativar itens.

## Agenda e reservas

- Um único motor atende agenda geral, indivíduos, profissionais, turmas, espaços e recursos.
- Configurações: fuso horário, duração padrão, intervalo, capacidade, regras por dia, feriados e bloqueios.
- Disponibilidade é calculada no fuso configurado e considera regras, exceções, item de catálogo, recurso, reservas confirmadas e capacidade restante.
- Agendamento e reagendamento usam transação SQLite `IMMEDIATE`, validam sobreposição do contato, horário, exceções e capacidade, e só retornam confirmação depois da gravação.
- Cancelamento é lógico (`cancelled`); reservas e auditoria não são apagadas.
- A secretária só executa `book`, `reschedule` ou `cancel` com autorização explícita do cliente; consulta (`check`) não grava reserva.
- Não há pagamentos, cobranças, ERP, calendário externo ou novas notificações Telegram.

## Painel

Foram adicionadas áreas autenticadas e protegidas por CSRF para:

- catálogo, recursos associados e inativação;
- configuração da agenda;
- regras recorrentes editáveis;
- feriados e bloqueios editáveis;
- disponibilidade;
- reservas administrativas, reagendamento e cancelamento.

Os endpoints permanecem na mesma origem do painel e não permitem edição direta do SQLite.

## Homologação fictícia

| Cenário | Verificações | Resultado |
|---|---|---|
| Loja de móveis | preço/condições no catálogo, contexto entregue à IA, duplicidade e inativação | aprovado |
| Clínica | profissional individual, autorização antes da gravação, conflito, feriado, reagendamento e cancelamento | aprovado |
| Estúdio de Pilates | turma com capacidade 10, oito participantes, duas vagas restantes e rejeição de excesso | aprovado |

Também foram exercitados os endpoints do painel para cadastro, configuração, regra, reserva confirmada, conflito `409` e cancelamento.

## Verificação automatizada

Comando executado:

```text
npm test
```

Resultado: suíte completa aprovada — SC-002, painel SC-003, SC-003A, SC-004, integração de IA SC-004B, contratos SC-005 e `SC-005A tests: PASS`.

A migração vigente passou a ser `17`. Nenhum modelo adicional foi baixado nesta missão; o Faster Whisper e a configuração de voz existentes não foram alterados.

## Limites preservados

Os cenários usaram dados fictícios e banco temporário. Não houve pareamento, envio real a clientes, chamada externa paga, alteração de credenciais/sessões, mudança de projeto de referência ou acesso a `D:\Romel` e `D:\Romel-Arquivo`. Edge TTS continua fora de produção enquanto a condição comercial permanecer pendente.
