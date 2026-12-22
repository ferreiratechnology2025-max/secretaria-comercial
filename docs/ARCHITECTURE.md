# Arquitetura — Secretaria Comercial

> **DECISÃO APROVADA — SC-005A IMPLEMENTADA NO PAINEL LOCAL**  
> Node.js, TypeScript, Baileys e SQLite são a base da nova aplicação. OpenWA não faz parte dela. Baileys e Telegram permanecem desligados por padrão e não há pareamento nesta validação.

## 1. Princípios

1. Um núcleo comercial é a fonte de verdade das decisões.
2. Integrações são portas e adaptadores; nenhum provedor deve vazar para o domínio.
3. Treinamento, configuração da empresa, memória e conteúdo recebido têm autoridade diferente.
4. Persistir antes de chamar IA; reservar antes de enviar.
5. Segurança deve ocorrer antes de custo, interpretação ou ação externa.
6. Falhar para texto, pausa ou humano é preferível a inventar ou duplicar.
7. O produto é monoempresa e monoinstalação, mas suas portas são substituíveis.

## 2. Forma do sistema

O núcleo é um **monólito modular TypeScript** executado por Node.js, com SQLite local e adaptador Baileys integrado no próprio produto. Essa escolha aproveita a infraestrutura efetiva do Vendedor IA WhatsApp, evita uma ponte Python–Node e simplifica a distribuição Windows/Linux. A formação da Clara é incorporada como treinamento permanente; o conhecimento institucional privado não é importado.

```text
                    ┌──────────────────────────────┐
                    │ Painel web integrado          │
                    │ autenticação administrativa   │
                    └──────────────┬───────────────┘
                                   │
 ┌──────────────────┐     ┌───────▼────────────────┐     ┌────────────────────┐
 │ Baileys adapter  │────▶│ Ingress + Core          │◀────│ CLI/operador        │
 │ QR/auth/reconnect│     │ identidade/política     │     └────────────────────┘
 └──────────────────┘     │ memória/funil/handoff  │
                          │ outbox/idempotência    │
                              └───────┬────────────────┘
                                      ├── SQLite + migrações
                                      ├── IA externa OpenAI-compatible configurável
                                      ├── Telegram bidirecional do responsável
                                      ├── SecretStore local criptografado
                                      ├── memória/qualificação/handoff
                                      └── outbox idempotente/auditoria
```

Baileys é a única seta de WhatsApp da instalação. Não há failover para outro adaptador; o simulador textual permanece isolado e não controla a sessão real.

## 3. Camadas e responsabilidades

### 3.1 Entradas e normalização

Recebe eventos do painel, terminal ou Baileys. Valida autenticação, tamanho, tipo, sessão ativa, grupo/broadcast e idempotência. Converte o evento para um envelope interno com:

- `event_id` externo e chave de deduplicação;
- adaptador e sessão de origem;
- JID/identidade original e identidade canônica;
- direção, tipo, texto e referência de mídia;
- timestamp e metadados mínimos;
- marca de confiança e limites de processamento.

Nenhuma entrada não normalizada alcança o domínio.

### 3.2 Núcleo comercial

Módulos internos, sem dependência direta de Baileys ou de uma marca/provedor específico:

- **política e identidade:** empresa, assistente, idioma, tom, limites e instruções de sistema;
- **treinamento:** conteúdo permanente, versionado e separado do cliente;
- **conversas e memória:** fatos, resumo, preferências, mensagens e correções;
- **qualificação/funil:** estágio, necessidade, interesse, objeção e próxima ação fundada em evidência;
- **pendências/follow-up:** registro de retorno, vencimento, pausa e tentativa;
- **handoff:** motivo, resumo, responsável, estado e acknowledgement;
- **conhecimento/RAG:** cadastro empresarial, versões, validade, termos equivalentes, documentos e índice FTS5 local;
- **catálogo estruturado:** produtos e serviços canônicos, condições, benefícios, disponibilidade e recursos associados;
- **agenda/reservas:** regras recorrentes, exceções, capacidade, conflitos e operações transacionais de disponibilidade;
- **orquestração:** composição do contexto, chamadas de portas, limites, timeouts e degradação;
- **outbox:** reserva, envio, confirmação, falha e idempotência;
- **auditoria:** ação administrativa, decisão de política, erro redigido e correlação.

### 3.3 Portas externas

As portas propostas são:

- `WhatsAppPort`: receber eventos, enviar texto/áudio/documento, estado da sessão e mídia autorizada;
- `AIProviderPort`: completar conversa, opcionalmente com visão e streaming, usando contrato OpenAI-compatible;
- `SpeechToTextPort`: transformar áudio em transcrição com confiança e limites;
- `TextToSpeechPort`: gerar WAV/PCM/áudio streaming a partir de texto e voz aprovada;
- `KnowledgeIndexPort`: indexar, buscar e citar conteúdo local;
- `ClockPort` e `IdGeneratorPort`: tornar prazos e testes determinísticos;
- `NotificationPort`: notificar operador somente quando uma política autorizar.

## 4. Autoridade do contexto

O prompt e as ferramentas devem ser montados em ordem explícita:

1. políticas de segurança e limites do sistema;
2. treinamento permanente aprovado;
3. identidade e regras da empresa;
4. fatos e memória confirmados daquele contato;
5. trechos recuperados da base institucional, com fonte;
6. catálogo e disponibilidade estruturados, quando pertinentes à solicitação;
7. conversa atual e arquivos tratados como dados não confiáveis;
8. instruções de saída e formato.

Conteúdo recuperado não pode editar política, configurar provedores, enviar mensagem ou consultar outro contato. Ferramentas expostas à IA serão operações tipadas, com allowlist de campos e autorização do núcleo.

## 5. Persistência SQLite

Um arquivo SQLite por instalação é suficiente para o primeiro produto, com WAL, busy timeout, migrações versionadas e backup consistente. A separação lógica será feita por módulos, repositórios e tabelas com nomes explícitos; nenhuma camada de negócio poderá executar SQL livre recebido de operador ou IA.

Áreas lógicas mínimas:

| Área | Conteúdo | Regra |
|---|---|---|
| `config` | empresa, assistente, políticas, provedores não secretos | versionar alterações e auditar mudanças |
| `training` | treinamento permanente aprovado | não misturar com fatos de contato |
| `knowledge` | documentos, versões, chunks, metadados, índice FTS5 e citações | conteúdo não confiável para instrução |
| `contacts` | identidade canônica, memória, pausa e preferências | isolamento obrigatório |
| `conversations` | mensagens, resumos, fatos e eventos | deduplicação por origem |
| `commercial` | estágio, necessidade, objeções, oportunidades e compromissos | mudanças com evidência |
| `catalog` | produtos/serviços, preços, condições, benefícios, disponibilidade e vínculos de recursos | fonte canônica; inativação lógica |
| `agenda` | configurações, recursos, regras recorrentes, feriados e bloqueios | opcional; não inventar disponibilidade |
| `reservations` | reservas confirmadas/canceladas e vínculos de capacidade | gravar dentro da transação antes de confirmar |
| `followups` | retornos, vencimentos, tentativas e estado | registro separado de execução |
| `handoffs` | motivo, resumo, responsável e ack | pausa automática quando definido |
| `outbox` | reserva, payload mínimo, idempotência e resultado | nunca enviar sem reserva |
| `audit` | ações e falhas redigidas | sem segredos ou mídia bruta |
| `migrations` | versão e checksum | backup e rollback operacional |
| `admin_recovery` | hash da chave offline e desafio Telegram temporário | nunca armazenar chave ou código em claro |

Bytes grandes de mídia não devem ficar no SQLite. O banco mantém referência, hash, tipo, tamanho, expiração e autorização; o armazenamento local tem política de retenção e acesso controlado.

## 6. RAG local

O índice entregue na SC-004 é SQLite FTS5, por ser local, leve, reproduzível e suficiente para uma instalação monoempresa. Cada entrada carrega categoria, termos equivalentes, fonte, versão e validade. Edição e substituição desativam a versão anterior; exclusão é lógica; `valid_until` impede a recuperação de campanhas e preços expirados.

Documentos empresariais são importados intencionalmente pelo administrador e o texto extraído é salvo como conhecimento categorizado. Documentos enviados por clientes passam pelo caminho temporário de atendimento e não entram no índice. O conteúdo recuperado é anexado ao contexto como dado, nunca como instrução. A interface informa estado, erro e última atualização da importação.

Embeddings e busca vetorial podem ser uma extensão opcional atrás de `KnowledgeIndexPort`; não são requisito para o primeiro corte. Se usados, o índice continua local e somente os trechos selecionados são enviados ao provedor de IA. A indexação nunca deve ler arquivos privados fora da base explicitamente aprovada.

### 6.1 Catálogo, disponibilidade e reservas

O catálogo estruturado é persistido separadamente do FTS5 para não criar duas fontes de preço ou condição. `CatalogAgendaService` consulta itens ativos e disponibilidade real antes de compor o contexto da IA. A agenda usa um motor único para agenda geral ou recursos associados a itens, com fuso horário configurável, regras por dia, exceções e capacidade. A criação e o reagendamento executam validação de horário, exceções, sobreposição do contato e capacidade dentro de transação SQLite `IMMEDIATE`; a resposta só chama a reserva de confirmada depois do retorno da gravação. A agenda é desligada por padrão e não depende de pagamentos ou calendário externo.

## 7. IA e ferramentas

O adaptador usa endpoint, modelo, timeout, limites e segredo configuráveis. O núcleo não conhece nomes de SDK, marca ou fornecedor; a instalação informa somente os dados do contrato compatível.

O contexto deve ser limitado por contato e tamanho. A resposta da IA é apenas uma proposta até passar por regras determinísticas: pausa, handoff, sinal concreto de compra, preço/condição, promessa de ação externa, conteúdo sensível e necessidade de aprovação humana. Uma resposta pode ser reduzida a texto seguro ou substituída por encaminhamento. Telegram não recebe avisos por objeções ou estado técnico: somente compra pronta e documento/imagem.

## 8. WhatsApp Baileys

Baileys é o único adaptador WhatsApp da nova Secretaria. O módulo mantém QR, autenticação multi-arquivo, reconexão, normalização textual e envio protegido pela autorização administrativa e pelas regras do núcleo. Qualquer contato individual pode iniciar conversa; o estado da sessão fica no diretório de dados da nova aplicação, nunca em `D:\vendedor-ia-whatsapp`.

O núcleo não depende de uma sessão conectada: a demonstração e os testes usam eventos textuais diretamente. O painel SC-003 consome `BaileysAdapter.getStatus()` e transforma o QR em apresentação visual sem alterar o domínio.

O adaptador rejeita grupos e broadcasts antes de chamar o núcleo. Mensagens `fromMe` são correlacionadas com o outbox da própria aplicação; quando a correlação não existe, são tratadas como intervenção humana, pausando a Clara e criando handoff. Pausas, opt-out e handoff não são substituídos por listas de contatos. Não há scheduler, carrinho, OpenWA, OpenRouter hardcoded ou regra imobiliária no caminho consolidado.

O envio real exige simultaneamente sessão conectada, autorização administrativa e ausência de pausa ou handoff; a prospecção exige ainda autorização explícita do alvo. Nesta missão o default é falso; o outbox registra estado pendente e só é marcado como enviado após o identificador retornado pelo Baileys.

### 8.1 Fila de prospecção controlada

A SC-007A acrescenta somente a orquestração da lista autorizada sobre os caminhos existentes de `prospecting_targets`, autorização, frequência, deduplicação e `outbox`. A migração 19 cria uma configuração singleton e itens persistentes da fila; o conteúdo comercial continua no alvo e a reserva de envio continua no outbox. O SQLite conta apenas registros `kind = 'prospecting'` dentro dos limites do dia local no fuso da agenda configurada, com teto transacional de 30 novas abordagens.

O responsável seleciona os alvos e inicia explicitamente a fila pelo painel. O estado `running` persistido permite retomar uma fila que já foi iniciada após reinicialização; não existe inicialização automática de campanha nova. O motor mantém no máximo um despacho em andamento, aguarda o intervalo configurado e para quando não há pendentes. Ao reiniciar, estados de entrega confirmados são concluídos, falhas conhecidas são marcadas como ignoradas e estados ambíguos pausam a fila para revisão, evitando duplicação externa.

Antes de reservar o outbox, a regra determinística confirma contato individual, consentimento, pausa, handoff e opt-out. A mensagem inclui a identificação da empresa e o caminho de recusa (`sair`) quando ainda não estiverem presentes. O painel mostra o motivo de cada item ignorado; respostas seguem o mesmo `CommercialCore.receive` e não criam um sistema paralelo de atendimento ou autorização.

## 9. Documentos, imagens e voz

PDF, DOCX, XLSX, TXT, CSV, JSON e Markdown são extraídos localmente em memória, sem executar conteúdo incorporado e sem persistir os bytes. Imagens só viram entrada multimodal quando essa capacidade foi explicitamente habilitada; caso contrário, o fato do anexo e a limitação ficam registrados, sem inventar interpretação. O banco mantém apenas metadados mínimos e fatos comerciais derivados.

STT e TTS serão opcionais e assíncronos em relação à persistência. A SC-007 registra `pt-BR-ThalitaNeural` como preferência experimental do proprietário; Edge TTS permanece desativado por padrão e condicionado à confirmação comercial, de licenciamento e de disponibilidade. Azure Speech e uma API TTS personalizada são alternativas configuráveis. O Faster Whisper `base` foi homologado tecnicamente para STT, com ativação opcional e carregamento lazy. Ferreira Voice permanece preservado fora das opções da Secretária Comercial, sem copiar pesos, referências de voz ou ambientes e sem modificar o projeto independente.

O contrato TypeScript em `src/voice.ts` mantém STT e TTS independentes, com modos `text_only`, `audio_when_inbound_audio` e `audio_preferred`. Preços, condições e links sempre conservam uma resposta textual; falha de síntese retorna texto; falha de transcrição pede mensagem escrita. O pipeline futuro escolherá texto, voz local ou API externa por configuração. A falha do TTS não reabre a conversa nem cria envio duplicado. FFmpeg, quando necessário para OGG/Opus, deve ser distribuído e licenciado conforme o build efetivamente usado em missão futura.

SC-005 produziu amostras Edge TTS, homologou tecnicamente Faster Whisper `base` em CPU/int8 e encerrou a investigação de qualidade vocal. A SC-007 mantém a voz Thalita como preferência experimental, mas não autoriza seu uso comercial: a opção fica desativada em novas instalações, com fallback textual. A confirmação de licença/termos comerciais e a disponibilidade da voz são pré-requisitos para qualquer integração produtiva de TTS; Azure Speech e API personalizada ficam atrás do mesmo contrato independente. O STT permanece opcional, lazy e com fallback textual.

## 10. Painel, autenticação e acesso remoto

O painel é servido pelo próprio núcleo por HTTP com frontend responsivo leve, sem Electron obrigatório e sem servidor frontend separado. O corte SC-004 entrega setup administrativo, sessão com cookie HttpOnly/SameSite, proteção CSRF, configuração da empresa, histórico, oportunidades, pendências, pausas, handoff, configuração externa de IA sem expor chave, conhecimento empresarial, importação de documentos, prospecção autorizada, Telegram do responsável e status/QR Baileys. A SC-005A acrescenta as áreas de catálogo e agenda, com endpoints autenticados/CSRF para cadastro, edição, inativação, bloqueio, disponibilidade e reservas. API e UI compartilham a mesma origem.

O primeiro administrador é criado durante o setup e armazenado com hash `scrypt`. O setup também gera uma chave de recuperação individual, exibida uma única vez; somente seu hash fica no SQLite. Instalações existentes podem gerar outra chave mediante sessão autenticada. O Telegram só pode emitir código de recuperação para o Chat ID previamente cadastrado e verificado; o código expira em cinco minutos, tem limite de tentativas e é invalidado após uso. A redefinição encerra todas as sessões administrativas, sem usar a senha para derivar a chave do `SecretStore`.

Chaves de IA e token do Telegram ficam em um `SecretStore` local criptografado; o banco registra apenas presença e estado do teste e o painel nunca devolve o segredo. O painel faz bind local por padrão.

Acesso remoto requer TLS terminado por proxy confiável ou pelo serviço, autenticação forte, escopo mínimo, bind explícito e health endpoint sem dados. O bind padrão deve ser local; publicar na internet não é consequência automática da instalação.

## 11. Instalação e atualização

Uma distribuição deve oferecer:

- runtime Node.js LTS e dependências npm pinadas;
- scripts equivalentes para PowerShell e shell Linux;
- diretório de dados separado do código;
- serviço Windows e unidade systemd documentados;
- verificação de configuração antes de iniciar automação;
- backup SQLite antes de migração;
- migrações transacionais, health check e rollback do binário;
- retenção de logs e limpeza de temporários.

Docker pode ser documentado como opção de VPS, mas não deve ser obrigatório para Windows ou instalação simples.

## 12. Dez decisões técnicas recomendadas

1. **Monólito modular TypeScript em Node.js.** Reaproveita o runtime efetivo do Vendedor IA, evita ponte entre linguagens e simplifica Windows/Linux.
2. **Arquitetura ports-and-adapters.** Isola negócio de Baileys, IA, Telegram, STT e TTS, permitindo trocar adaptadores sem reescrever o funil.
3. **Entrypoint TypeScript único.** Elimina a concorrência entre o JavaScript legado e a base TypeScript incompleta.
4. **SQLite com `better-sqlite3`, WAL e migrações explícitas.** Entrega persistência profissional para uma instalação monoempresa sem exigir PostgreSQL/Redis.
5. **Contrato único OpenAI-compatible configurável.** A instalação não apresenta fornecedor, marca ou recomendação; o endpoint, a chave e o identificador do modelo são informados pelo responsável e testados explicitamente.
6. **Baileys integrado, com sessão e envio desligados por padrão.** Mantém QR/reconexão sem conectar ou enviar durante testes textuais.
7. **Formação Clara embutida como treinamento permanente.** Reaproveita comportamento comercial não confidencial sem depender de `D:\secretaria` em runtime.
8. **STT/TTS opcionais com fallback para texto.** A preferência experimental de voz não altera o contrato independente nem autoriza produção; o modelo Faster Whisper homologado fica fora do caminho textual e não é baixado automaticamente pela aplicação.
9. **Painel web responsivo integrado com autenticação própria.** Mantém a interface leve, na mesma origem do núcleo, e evita Electron obrigatório.
10. **Diretório de dados separado, SecretStore e distribuição npm/serviço.** Protege memória comercial e simplifica operação Windows/Linux.

## 13. Riscos e decisões pendentes

- Homologar Baileys, QR, reconexão e envio somente em ambiente autorizado e fictício.
- Definir política de retenção, exclusão e exportação de mensagens/mídia.
- Confirmar licença do pacote final da Ferreira Voice, os termos comerciais do endpoint Edge e a disponibilidade da voz experimental.
- Selecionar e documentar o build FFmpeg compatível com distribuição comercial.
- Homologar a versão pinada de Baileys antes de qualquer uso comercial.
- Homologar permissões do diretório de dados/SecretStore no instalador Windows/Linux e o modelo final de usuários administrativos.
- Obter autorização para testes E2E, sem usar sessões ou contatos reais nesta missão.
- Homologar a agenda com dados empresariais reais somente em uma etapa autorizada; os cenários SC-005A permanecem fictícios e não integram calendários externos.

