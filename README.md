# Secretaria Comercial

Fundação documental da secretária comercial de uma única empresa da Ferreira Technology.

> **Status:** SC-008A em homologação: atualização automática Windows/Linux, canais estável/alpha, assinatura de manifesto e releases imutáveis. Baileys é a única integração WhatsApp, o atendimento receptivo individual é aberto por padrão e o envio continua dependente da autorização administrativa.

## Objetivo

Construir uma secretária comercial profissional que una:

- treinamento permanente de comunicação, secretariado, persuasão e vendas consultivas;
- identidade e conhecimento configuráveis da empresa e da assistente;
- conhecimento empresarial editável com versões, validade, importação documental e RAG SQLite FTS5;
- memória individual, histórico e isolamento por contato;
- qualificação, funil, negociação, pendências, retornos e handoff humano;
- interpretação controlada de mensagens, documentos e imagens com fallback;
- IA exclusivamente compatível com o contrato OpenAI-compatible, configurada por URL da API, chave e identificador de modelo;
- prospecção individual autorizada, memória comercial e notificações ao responsável por Telegram;
- texto, voz local ou voz por API;
- painel responsivo, instalação Windows/Linux/VPS e operação segura.

## Arquivos desta fundação

- [`AGENTS.md`](AGENTS.md) — regras permanentes, limites e gate de aprovação.
- [`docs/SPEC.md`](docs/SPEC.md) — especificação funcional e não-funcional proposta.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — arquitetura, contratos e dez decisões técnicas.
- [`docs/REUSE.md`](docs/REUSE.md) — auditoria dos quatro projetos, componentes reutilizáveis e licenças.
- [`docs/SC-006-DISTRIBUICAO.md`](docs/SC-006-DISTRIBUICAO.md) — artefatos, instalação, preservação de dados e homologação da distribuição.
- [`docs/PUBLICACAO.md`](docs/PUBLICACAO.md) — gate de publicação pública, releases e atualização segura.

## Arquitetura em uma visão

```text
WhatsApp Baileys ──┐
                   ├─ adaptador ─ normalização ─ núcleo comercial TypeScript
Terminal/demo ─────┘                                  │
                                                      ├─ SQLite + migrações
                                                      ├─ IA externa OpenAI-compatible configurável
                                                      ├─ SecretStore local criptografado / Telegram
                                                      ├─ memória, qualificação e handoff
                                                      └─ outbox idempotente / auditoria
```

Baileys é a única integração WhatsApp da nova aplicação. A sessão, o QR e a reconexão estão encapsulados no adaptador e não são iniciados durante os testes textuais. O envio permanece desativado por padrão e só pode ser autorizado explicitamente pelo administrador no painel.

Qualquer contato individual pode iniciar uma conversa; o núcleo cadastra ou recupera sua memória sem exigir autorização prévia. Grupos e broadcasts são recusados. A prospecção ativa continua exigindo autorização explícita por contato, com frequência, opt-out, pausas e handoff preservados.

## O que foi auditado

1. `D:\secretaria` — formação profissional não confidencial da Clara.
2. `D:\vendedor-ia-whatsapp` — Baileys, QR, persistência de sessão, reconexão, recebimento/envio, SQLite e observabilidade.
3. `D:\ferreira-voice` — apenas referência futura de voz opcional; não é dependência desta missão.

Os projetos de referência não foram modificados. Nenhum segredo, contato, sessão, banco de produção, documento privado, áudio ou peso de modelo foi importado.

## Estado e próximo gate

SC-004 acrescenta a área **Conhecimento da empresa**, com cadastro manual, versões substituídas, validade para preços/campanhas, importação local de PDF/DOCX/XLSX/TXT/CSV/JSON/Markdown, estado de processamento e recuperação por SQLite FTS5. A formação original não confidencial da Clara foi reaproveitada e ampliada com inteligência comercial, defesa de valor, memória de relacionamento e percepção de fechamento. Telegram só recebe avisos espontâneos de compra pronta ou documento/imagem; objeções e eventos técnicos permanecem no núcleo/painel. A instalação não faz chamadas externas sem configuração explícita; Baileys, Telegram e envio permanecem desligados por padrão.

### Inteligência artificial

Na área **Configurações**, informe a URL base da API, a chave de acesso e o identificador do modelo. A URL é normalizada para o caminho `/chat/completions`, sem duplicar `/v1`, e o teste usa uma requisição mínima. A resposta externa deve seguir o contrato usual com `choices[0].message.content`; o núcleo adapta esse conteúdo para o seu objeto interno sem exigir `reply` na raiz externa.

O painel informa causas compreensíveis para falhas de URL, chave, modelo, indisponibilidade, limite, timeout e resposta incompatível. A aceitação de imagens é opcional e configurada pelo painel; quando habilitada, existe um teste separado de interpretação. Alterar URL, chave, modelo ou capacidade de imagens invalida os testes anteriores.

Comandos principais:

```text
npm install
npm test
npm run demo
npm run cli
npm start
npm run build:backend
npm run build:linux-distribution
npm run build:tauri
npm run audit:public
```

O modo `demo` usa somente clientes fictícios e diretório temporário. O modo `cli` não conecta WhatsApp. Para conexão, `SECRETARIA_ENABLE_WHATSAPP` deve ser habilitado explicitamente; o envio só pode ser autorizado pelo administrador na própria interface. A prospecção ativa continua exigindo consentimento explícito por contato.

`npm start` abre o painel em `http://127.0.0.1:8787` e mostra o setup administrativo no primeiro acesso. O diretório de dados padrão é `data/`; use `SECRETARIA_DATA_DIR` para separá-lo do código.

Para distribuição e checksums, consulte `docs/SC-006-DISTRIBUICAO.md`; para o
plano público, consulte `docs/PUBLICACAO.md`. A voz continua opcional, o texto
é o fallback seguro e Edge TTS não é ativado comercialmente.

O atualizador consulta somente o repositório oficial da Ferreira Technology,
valida a assinatura Ed25519 do manifesto e o SHA-256 do pacote e mantém o estado
no diretório de dados. Releases futuras são imutáveis no GitHub e recebem
atestado de release. No Linux/VPS, a aplicação automática é executada pelo timer
systemd; no Windows, o instalador cria o agendamento do Task Scheduler sem
configuração manual. O painel mostra a versão instalada, o canal, a última
verificação e a versão disponível.

