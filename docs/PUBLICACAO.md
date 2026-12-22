# SC-008 — Publicação e atualização

## Estado

SC-008 em implementação para a versão `v0.1.0-alpha`. O código próprio está
licenciado sob MIT, com autoria Ferreira Technology. O repositório local foi
inicializado e a triagem pública deve ser executada por `npm run audit:public`
antes de cada commit/release.

## Gate antes de tornar público

1. Confirmar a conta `ferreiratechnology2025-max` e o nome
   `secretaria-comercial`.
2. Registrar a licença MIT do produto; preservar avisos das dependências e
   revisar a matriz em [`THIRD_PARTY-LICENSES.md`](THIRD_PARTY-LICENSES.md).
3. Inicializar o Git somente com fonte, testes, documentação, configurações de
   exemplo, scripts de distribuição e workflows públicos.
4. Excluir bancos SQLite, WAL/SHM, sessões Baileys, segredos, logs, artefatos
   gerados, caches, documentos privados, conhecimento empresarial e modelos ou
   vozes sem autorização de redistribuição.
5. Auditar o histórico completo antes de mudar a visibilidade ou enviar o
   primeiro commit.
6. Validar instalação e atualização em ambientes isolados Windows e Linux/VPS.

## Releases

As versões seguem SemVer. Releases estáveis usam GitHub Releases e publicam:

- instalador Windows;
- pacote Linux/VPS;
- manifesto com versão, canal, plataforma, migração mínima e SHA-256;
- mecanismo de autenticidade definido e documentado antes da primeira release.

Versões experimentais não aparecem no canal estável. O repositório oficial e
o canal configurado são valores fixos do produto, não dados fornecidos pela IA.

## Atualização única

Windows e Linux/VPS devem consultar o mesmo manifesto de release estável. O
administrador controla a habilitação da atualização automática. O fluxo deve:

1. verificar versão, canal, plataforma, assinatura/autenticidade e checksum;
2. aguardar drenagem segura, sem interromper negociação em andamento;
3. criar backup SQLite antes de qualquer migração;
4. trocar somente os arquivos da aplicação;
5. preservar banco, credenciais, conhecimento, configuração, sessões WhatsApp
   e modelos opcionais;
6. executar health check e migrações compatíveis;
7. restaurar a versão anterior e o backup quando a atualização falhar;
8. expor no painel versão instalada, versão disponível, estado, erro e última
   verificação.

O atendimento humano assumido mantém a Secretária pausada até liberação
explícita do responsável; não há encerramento automático por tempo.

O núcleo implementa a consulta e o download verificado em `src/updater.ts`.
No Linux/VPS, `secretaria-comercial-update.timer` executa o mesmo núcleo como
serviço privilegiado, chama o backup existente e só mantém a troca quando o
health check do serviço passa. No Windows, `distribution/windows/update.ps1`
prepara o instalador verificado e inicia a instalação silenciosa fora do
processo do backend; o instalador preserva o diretório de dados da aplicação.
O painel exibe a versão, o canal, a última verificação e permite habilitar ou
desabilitar a preferência automática.

## O que não será distribuído

Clara original, dados de produção, credenciais, sessões WhatsApp, documentos
particulares, conhecimento empresarial confidencial e modelos/vozes não
autorizados permanecem fora do repositório e das releases.
