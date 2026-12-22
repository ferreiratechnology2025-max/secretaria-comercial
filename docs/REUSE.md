# Auditoria de reutilização e licenciamento

**Missões:** SC-001, SC-002, SC-003, SC-003A e SC-005A  
**Regra:** reutilizar contratos e comportamento comprovado; copiar código somente depois de revisão técnica e jurídica do componente específico.

## 1. Resumo executivo

| Projeto auditado | Melhor uso | Disposição |
|---|---|---|
| `D:\secretaria` | fonte da formação profissional não confidencial da Clara | incorporada como treinamento; não é dependência de runtime |
| `D:\vendedor-ia-whatsapp` | fonte principal de Baileys, SQLite, sessão, reconexão e observabilidade | base tecnológica seletiva da SC-002; JavaScript legado e domínio imobiliário excluídos |
| `D:\ferreira-voice` | possibilidade futura de TTS local por API | opcional; não instalar nem escolher motor nesta missão |
| `D:\OpenWA` | auditoria histórica da SC-001 | não utilizado na nova aplicação; não é dependência nem adaptador |

Nenhum projeto foi modificado e nenhum dado operacional foi importado.

## 2. `D:\secretaria`

### Reutilização recomendada

- `voice_agent/skills/*.md`: treinamento permanente de comunicação, persuasão, relacionamento, secretariado, arquitetura cognitiva e vendas consultivas.
- Os arquivos de formação foram condensados em `src/training.ts`; nenhum conhecimento institucional ou dado comercial particular foi importado.

### Adaptações necessárias

- manter `Clara` como formação, mas empresa, assistente e provedor como configuração; o atendimento receptivo individual permanece aberto;
- preservar a separação entre treinamento permanente, identidade e memória operacional;
- manter follow-up como registro até existir decisão explícita sobre executor automático;
- evoluir o núcleo TypeScript com backups e RAG em missões posteriores.

### Não reutilizar como está

- qualquer caminho, segredo, allowlist, sessão, banco ou arquivo de dados;
- roteamento hardcoded para uma instalação específica;
- execução de serviço ou comandos operacionais durante a fundação;
- prova isolada de Vocode como runtime principal: `vocode_eval` é evidência experimental, não integração aprovada.

## 3. `D:\vendedor-ia-whatsapp`

### Componentes úteis

- `src/whatsapp/baileys-client.ts`: criação de socket, QR, `useMultiFileAuthState`, persistência de credenciais, reconexão e envio básico.
- `src/services/whatsapp.js`: referências de recebimento, health check, rate limit e mídia.
- `src/database/schema.sql` e `src/database/db.js`: evidência de SQLite e entidades de mensagens/clientes, mas não uma base para copiar diretamente.

### Restrições técnicas encontradas

- o repositório está híbrido entre JS legado e TS novo, com contratos e entrada desalinhados;
- a persistência TS e a persistência efetivamente usada pelo entrypoint não são a mesma modelagem;
- mídia sem texto é ignorada em partes do fluxo;
- o scheduler inclui reengajamento, carrinho abandonado e mensagens proativas, incompatíveis com a política inicial da Secretaria;
- existem regras de produtos, carrinho, pontos, Telegram e provedores específicos que não pertencem ao núcleo comercial;
- não há framework de migração e não foram encontrados testes formais suficientes para tratar o projeto como base pronta.

### Disposição

SC-002 consolidou um adaptador Baileys próprio no diretório novo, usando somente a infraestrutura necessária de QR, autenticação, reconexão, recebimento e envio protegido. O JavaScript legado, `scheduler.js`, handoff acoplado a Telegram, OpenRouter hardcoded e lógica de carrinho não entram no runtime da Secretaria.

## 4. `D:\ferreira-voice`

### Reutilização recomendada

- consumir `POST /v1/audio/speech`, `GET /health`, `GET /metrics` e `GET /v1/voices` pelo contrato OpenAI-compatible;
- respeitar a fila serial, o modelo único carregado e o catálogo de vozes aprovado;
- manter o núcleo independente de GPU: se o serviço não estiver saudável, responder em texto ou usar TTS externo;
- tratar `regional_instruction`/`instruct`, streaming, WAV/PCM e limites como capacidades verificadas, não como garantias universais.

Na SC-007, Ferreira Voice foi retirado das opções da Secretária Comercial. O
projeto continua preservado como referência independente e não é copiado,
iniciado, modificado ou distribuído por esta aplicação.

### Não distribuir automaticamente

- pesos do Qwen, venv, caches e arquivos de referência de voz;
- caminhos de `D:\secretaria` ou `D:\voicestudio`;
- vozes ICL/x-vector sem aprovação de origem, direitos e pacote de distribuição;
- a aplicação Ferreira Voice como componente redistribuível antes de existir licença própria clara.

## 5. `D:\OpenWA` — excluído da nova aplicação

### Registro da auditoria anterior

- ciclo de sessão (`create`, `start`, `stop`, `logout`, `qr`, pairing) protegido por capacidades;
- webhooks com HMAC sobre o corpo bruto, headers `X-OpenWA-*` e deduplicação por `idempotencyKey`;
- endpoints de mensagens, mídia, histórico e recibos;
- `Idempotency-Key` para envio;
- chaves com escopo de sessões/chats, capacidades e default-deny para chaves restritas;
- proteção SSRF, fanout/retry de webhook, outbox e lifecycle com fences de concorrência.

### Disposição

OpenWA permanece somente como referência histórica da SC-001 e da Clara existente. A nova Secretária não importa pacote, URL, credencial, sessão, webhook ou código OpenWA.

O pacote auditado é `private: true` e declara MIT; isso não elimina a necessidade de preservar avisos, revisar dependências e validar a versão antes de empacotar. A API da Secretaria deve continuar compatível apenas com o subconjunto homologado.

## 6. Matriz de licenças

| Componente | Evidência auditada | Estado para distribuição |
|---|---|---|
| OpenWA | `D:\OpenWA\LICENSE` e `package.json` declaram MIT | confirmada para o código auditado, sujeita a avisos de terceiros e revisão de versão |
| Qwen3-TTS código/modelo | README local declara `apache-2.0`; repositório oficial mantém Apache-2.0 | confirmada para código/modelo publicado; preservar NOTICE/atribuição e revisar proveniência das vozes |
| `faster-qwen3-tts` | `D:\secretaria\faster-qwen3-tts\LICENSE` e metadados locais declaram MIT | confirmada para o pacote auditado; validar conjunto final de dependências |
| Faster Whisper | metadado local declara MIT | confirmada no ambiente auditado; fixar versão e avisos |
| Baileys | pacote local v6.7.24 declara MIT; upstream oficial declara MIT | licença confirmada, mas a versão deve ser homologada; não fixar a versão antiga sem revisão de segurança |
| `@hapi/boom` | metadado local: BSD-3-Clause | confirmada no ambiente auditado |
| `better-sqlite3` | metadado local: MIT | confirmada no ambiente auditado |
| `axios` | metadado local: MIT | confirmada no ambiente auditado |
| `openai` | metadado local: Apache-2.0 | confirmada no ambiente auditado |
| `qrcode-terminal` | pacote local não expôs licença no `package.json`; repositório oficial informa Apache 2.0 | utilizar somente com aviso Apache 2.0 preservado |
| FastAPI/Uvicorn e runtime Python | metadados locais indicam licenças permissivas; inventário final ainda não fechado | confirmar em SBOM do pacote final |
| FFmpeg | fonte oficial: LGPL 2.1+ por padrão, com partes opcionais GPL e possíveis implicações de codecs | pendente: fixar build, flags, fonte correspondente e avisos antes de distribuir |
| Ferreira Voice | não foi encontrado arquivo de licença próprio no diretório do serviço | pendente: licença/autorização de distribuição do serviço e das vozes |
| `edge-tts` | upstream declara LGPLv3 para os arquivos principais e MIT para `srt_composer.py`; o cliente acessa um serviço online do Edge | somente opção experimental desativada por padrão; termos do endpoint e autorização comercial continuam pendentes |
| Azure Speech REST | documentação oficial usa o endpoint de TTS e a chave `Ocp-Apim-Subscription-Key` | alternativa configurável; exige recurso, credencial e termos próprios do proprietário |
| `vendedor-ia-whatsapp` | README afirma MIT, mas não foi encontrado `LICENSE` no inventário auditado e o pacote não declara licença | não tratar como MIT confirmado; obter licença e autorização antes de copiar código |
| Agnes, OpenRouter e APIs externas | termos do provedor não fazem parte desta auditoria local | contrato/termos devem ser avaliados antes de uso comercial ou chamadas pagas |

Fontes oficiais consultadas para esta matriz: [Qwen3-TTS/LICENSE](https://github.com/QwenLM/Qwen3-TTS/blob/main/LICENSE), [Baileys](https://github.com/WhiskeySockets/Baileys), [qrcode-terminal/LICENSE](https://github.com/gtanner/qrcode-terminal/blob/master/LICENSE) e [FFmpeg — License and Legal Considerations](https://ffmpeg.org/legal.html).

O upstream de Baileys também informa que a faixa `7.1.1`–`7.2.1` requer revisão de segurança e recomenda versão posterior; a dependência declarada no OpenWA auditado deve ser checada antes da homologação. Licença permissiva não substitui autorização de uso do WhatsApp, conformidade operacional ou direitos sobre contatos e vozes.

## 7. Critérios para copiar código

Antes de incorporar qualquer arquivo de projeto externo:

1. confirmar licença no arquivo e na versão exata;
2. gerar inventário de dependências e avisos;
3. remover credenciais, dados, caminhos locais e regras específicas;
4. manter copyright/NOTICE exigidos;
5. adaptar para portas e testes do núcleo;
6. revisar segurança, idempotência, concorrência e retenção;
7. registrar origem e decisão no histórico do novo projeto.

## 8. Estado após SC-005A

O núcleo TypeScript, as migrações SQLite, a formação profissional original adaptada da Clara, a IA externa OpenAI-compatible configurável, o SecretStore criptografado, a recuperação administrativa por chave offline e Telegram verificado, o outbox, a deduplicação, as pausas, o handoff, a prospecção autorizada, o canal Telegram do responsável, o processamento local de documentos, o conhecimento empresarial em FTS5, o painel local e o adaptador Baileys foram implementados em `D:\secretaria-comercial`.

Os testes permanecem offline e fictícios. Não houve pareamento, chamada paga, chamada real ao Telegram, importação de dados ou modificação dos projetos de referência. O download do Faster Whisper `base` foi autorizado para a homologação anterior e ficou isolado em `artifacts/sc005/stt`; a integração usa carregamento lazy e nenhum download automático. A SC-005 encerrou a qualidade vocal e homologou tecnicamente o STT: Thalita Neural é preferência experimental, Francisca é alternativa técnica, Ferreira Voice e o contrato de provedores independentes permanecem preservados, e a geração continua opcional com fallback textual. A SC-005A acrescenta catálogo estruturado canônico, agenda opcional, capacidade, conflitos e reservas transacionais, sem pagamentos, ERP ou calendário externo; os cenários de loja, clínica e Pilates usam somente dados fictícios. Permanecem pendentes somente os termos comerciais do Edge, a disponibilidade da voz e a futura produção.

