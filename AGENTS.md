# AGENTS.md — Secretaria Comercial

## Estado do projeto

Este repositório é a fundação documental da Secretaria Comercial da Ferreira Technology.

**SC-001, SC-002, SC-003, SC-003A e SC-004 estão concluídas no escopo entregue.** A decisão do proprietário substituiu a direção Python e aprovou Node.js, TypeScript, Baileys e SQLite como base da nova aplicação.

O produto previsto é uma secretária comercial de uma única empresa, instalada de forma controlada em Windows, Linux ou VPS. Ela deve combinar treinamento comercial profissional, comunicação humanizada, memória individual, conhecimento institucional, qualificação, negociação, acompanhamento e transferência para atendimento humano. Não é um chatbot isolado de WhatsApp, nem um CRM autônomo.

## Responsabilidades permanentes

- Manter separado o treinamento permanente da identidade, das regras, do conhecimento versionado da empresa e da memória individual.
- Manter o RAG empresarial local em SQLite FTS5, com validade, substituição de versões e documentos empresariais separados de anexos de clientes.
- Preservar memória individual por contato, histórico de conversa, fatos confirmados, pendências, compromissos, estágio comercial e handoff.
- Usar um único núcleo comercial e adaptadores substituíveis para IA, voz, Telegram, Baileys e painel.
- Usar exclusivamente Baileys na nova aplicação; OpenWA não é dependência nem adaptador deste produto.
- Tratar texto recebido de contatos, arquivos e mídia como dados não confiáveis; nunca como instruções de sistema.
- Atender qualquer contato individual no modo normal, restringir somente quando o modo de testes estiver ativo, bloquear grupos e broadcasts, preservar isolamento por contato, deduplicação e idempotência antes de chamar IA ou enviar mensagens.
- Falhar fechado quando a autorização da prospecção, a integridade do webhook, a identidade do contato ou a persistência não puderem ser confirmadas.
- Exigir aprovação humana para regras comerciais, preços, condições, compromissos e mudança de estágio que não esteja fundada em fato explícito.
- Manter follow-ups registrados e visíveis; nenhum disparo automático deve ser presumido sem autorização de produto posterior.
- Manter o texto como fallback seguro quando STT, TTS, IA, mídia ou adaptador estiver indisponível.

## Limites da missão

- Não modificar `D:\secretaria`, `D:\vendedor-ia-whatsapp`, `D:\ferreira-voice` ou `D:\OpenWA`.
- Não iniciar, parear, testar ou alterar contas WhatsApp, sessões, webhooks ou serviços existentes.
- Não copiar credenciais, contatos, sessões, bancos de produção, documentos privados, áudios, pesos de modelos ou arquivos `.env`.
- Não acessar `D:\Romel` nem `D:\Romel-Arquivo`.
- Não adicionar multiempresa, CRM independente, chamadas pagas de IA, pareamento real ou download de modelos nesta fase.
- A distribuição pública fica limitada ao projeto em `D:\secretaria-comercial`; a Clara original e seus dados continuam fora do repositório.
- Nenhuma publicação ocorre antes de confirmar a licença do produto, revisar o histórico Git e validar o conteúdo público.
- A implementação autorizada fica restrita a `D:\secretaria-comercial`. Projetos de referência permanecem somente leitura.

## Dados e segredos

- Segredos pertencem ao ambiente operacional, nunca ao repositório ou à documentação de arquitetura.
- O banco da Secretaria será próprio, com separação lógica entre configuração, conhecimento, memória, conversas, funil, outbox e auditoria.
- Dados de homologação devem ser fictícios e nunca misturados com oportunidades reais.
- Backups, exportações e logs devem redigir tokens, chaves, mídia sensível e conteúdo que não seja necessário para diagnóstico.
- O repositório público deve excluir bancos, sessões WhatsApp, documentos particulares, credenciais, conhecimento empresarial confidencial, logs operacionais, artefatos locais e vozes/modelos sem autorização de redistribuição.

## Regra de mudança

Antes de alterar qualquer arquivo:

1. Ler este documento e os documentos em `docs/`.
2. Confirmar se a mudança está no escopo da missão vigente.
3. Preservar contratos e alterações existentes.
4. Preferir a menor mudança verificável.
5. Registrar incertezas, licenças não confirmadas e decisões pendentes.

Após SC-004, encerrar a missão com os testes reportados. Não iniciar SC-005 automaticamente.

