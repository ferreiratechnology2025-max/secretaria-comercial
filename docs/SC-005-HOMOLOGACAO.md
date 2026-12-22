# SC-005 — Homologação comercial e voz

**Data da execução:** 17/12/2026  
**Escopo:** validação offline/fictícia do núcleo, prova Edge TTS e avaliação de STT.  
**Limite:** nenhum WhatsApp/Telegram real, nenhuma sessão, nenhum cliente real, nenhum modelo não autorizado e nenhum motor promovido para produção. O único download foi o Faster Whisper `base`, autorizado nesta etapa e isolado em `artifacts/sc005/stt`.

## Resultado executivo

- A suíte vigente passou integralmente, incluindo a regressão SC-005.
- Foram corrigidos dois problemas comprovados: resumo Telegram truncado acima de 4.000 caracteres e encaminhamento sem resposta determinística quando o pedido humano também continha pergunta comercial.
- O contrato TypeScript de voz está em `src/voice.ts`, separado do núcleo e sem provedor acoplado.
- Edge TTS gerou amostras reais para Francisca, Antonio, Thalita e Thalita Multilingual. As amostras são apenas para aprovação humana.
- Faster Whisper `base` em CTranslate2 foi homologado em CPU/int8 com VAD, carregamento lazy, reutilização e fallback textual; o modelo `small` não foi necessário.
- Recomendação: não promover Edge TTS para produção ainda. A biblioteca é Python/LGPLv3 e o endpoint Edge usado por `edge-tts` não comprovou, nesta missão, os direitos comerciais do tier pago Azure.

## Decisão final do proprietário — 17/12/2026

- `pt-BR-ThalitaNeural` fica registrada como voz preferencial experimental, aprovada quanto à naturalidade e qualidade vocal.
- `pt-BR-FranciscaNeural` permanece como alternativa técnica.
- `pt-BR-ThalitaMultilingualNeural` não será promovida como voz padrão.
- Ferreira Voice e o contrato de provedores independentes permanecem preservados; nenhuma implementação foi acoplada a um motor.
- A geração de voz continua opcional, com atendimento por texto quando TTS ou STT estiver indisponível.
- A aprovação vocal não autoriza uso comercial do endpoint Edge. Produção permanece bloqueada até resolver termos comerciais e disponibilidade da voz selecionada.
- A investigação de qualidade vocal está encerrada; não serão iniciados novos ciclos de comparação.

## Encerramento SC-004D

Os cenários solicitados foram verificados pelos testes existentes e pela nova regressão:

| Ponto | Evidência | Resultado |
|---|---|---|
| Nome informado pelo cliente | memória explícita vence `pushName`/perfil | PASS |
| Intenção condicionada x confirmada | estados `conditional` e `confirmed` + handoff controlado | PASS |
| Pergunta comercial antes do humano | guarda determinística para preço + pedido humano | PASS |
| Preço/desconto | cálculo em centavos, fontes vigentes e desconto único | PASS |
| Três situações de handoff | pedido humano, compra confirmada e intervenção `fromMe` | PASS |
| Resumo Telegram | mensagens longas divididas em partes completas, sem `slice` destrutivo | PASS |
| Digitação e presença | fila/timeout advisory; falha não interrompe o núcleo | PASS |
| Notificações espontâneas | somente `opportunity_ready` e `document_received` | PASS |

## Edge TTS

O catálogo retornado durante a execução listou `pt-BR-FranciscaNeural`, `pt-BR-AntonioNeural` e `pt-BR-ThalitaMultilingualNeural`. O identificador pedido `pt-BR-ThalitaNeural` não apareceu na listagem, mas duas gerações diretas foram aceitas pelo serviço. Isso é uma inconsistência de catálogo/compatibilidade e precisa de aprovação antes de ser tratado como contrato estável.

Texto fictício comum às amostras: nome, `R$ 1.200,00`, `10%` de desconto, `R$ 1.080,00`, horário `14h30` e envio de link por texto.

| Voz | Geração 1 / 2 | Duração | Formato | Observação |
|---|---:|---:|---|---|
| FranciscaNeural | 6,69 s / 2,39 s | 20,160 s | MP3 mono, 24 kHz, 48 kbps | candidata feminina principal para audição |
| AntonioNeural | 5,16 s / 2,50 s | 23,712 s | MP3 mono, 24 kHz, 48 kbps | alternativa masculina |
| ThalitaNeural | 30,34 s / 2,42 s | 21,024 s | MP3 mono, 24 kHz, 48 kbps | alias aceito, mas ausente do catálogo |
| ThalitaMultilingualNeural | 21,78 s / 2,35 s | 21,288 s | MP3 mono, 24 kHz, 48 kbps | nome listado; variante multilíngue |

O primeiro pedido de cada voz teve latência variável; as chamadas consecutivas ficaram próximas de 2,35–2,50 s. No probe assíncrono aquecido, o processo ficou entre 40,1 MB e 43,2 MB de RSS, com incremento observado de 0–2,6 MB por geração. As medições são deste Windows e deste serviço online, não uma garantia de SLA.

O QC encontrou `max_volume` entre -3,5 dB e -6,9 dB e nenhum `histogram_0db`; não houve clipping nos arquivos gerados. O Whisper `base.pt` já existente reconheceu corretamente o nome, o idioma pt, os valores principais e `14 horas e 30` como proxy de inteligibilidade. A avaliação subjetiva de naturalidade, cadência e preferência permanece com o proprietário.

### Teste complementar — Thalita Multilingual (histórico)

Na etapa anterior, a qualidade vocal da Thalita Multilingual havia sido aprovada como candidata principal. A decisão final posterior do proprietário substitui essa preferência e mantém a voz somente como resultado histórico, sem promoção a padrão. O teste adicional usou o identificador listado `pt-BR-ThalitaMultilingualNeural`:

| Idioma | Repetições | Primeira / seguintes | Duração | Idioma detectado pelo Whisper |
|---|---:|---:|---:|---|
| Português | 3 | 8,26 s / 2,39 s / 2,24 s | 14,784 s | `pt` em todas |
| Inglês | 2 | 26,18 s / 2,30 s | 11,712 s | `en` em todas |
| Espanhol | 2 | 9,41 s / 2,33 s | 13,152 s | `es` em todas |

As três amostras em português iniciaram no primeiro caption, em 50 ms, com: “Olá, Patrícia. Seja bem-vinda ao nosso estúdio de Pilates”. As amostras em inglês e espanhol também começaram com as saudações esperadas. Os arquivos permaneceram em MP3 mono, 24 kHz, 48 kbps, sem clipping; a transcrição local confirmou o idioma e o conteúdo principal como verificação de inteligibilidade, não como avaliação subjetiva de naturalidade.

Amostras do teste complementar:

- Português: [01](../artifacts/sc005/edge-tts/thalita-multilingual/pt-01.mp3), [02](../artifacts/sc005/edge-tts/thalita-multilingual/pt-02.mp3), [03](../artifacts/sc005/edge-tts/thalita-multilingual/pt-03.mp3)
- Inglês: [01](../artifacts/sc005/edge-tts/thalita-multilingual/en-01.mp3), [02](../artifacts/sc005/edge-tts/thalita-multilingual/en-02.mp3)
- Espanhol: [01](../artifacts/sc005/edge-tts/thalita-multilingual/es-01.mp3), [02](../artifacts/sc005/edge-tts/thalita-multilingual/es-02.mp3)

### Amostras

Os arquivos estão em [`artifacts/sc005/edge-tts`](../artifacts/sc005/edge-tts/):

- [Francisca — geração 1](../artifacts/sc005/edge-tts/pt-BR-FranciscaNeural-1.mp3) · [legenda](../artifacts/sc005/edge-tts/pt-BR-FranciscaNeural-1.srt)
- [Antonio — geração 1](../artifacts/sc005/edge-tts/pt-BR-AntonioNeural-1.mp3) · [legenda](../artifacts/sc005/edge-tts/pt-BR-AntonioNeural-1.srt)
- [Thalita — identificador pedido, geração 1](../artifacts/sc005/edge-tts/pt-BR-ThalitaNeural-1.mp3) · [legenda](../artifacts/sc005/edge-tts/pt-BR-ThalitaNeural-1.srt)
- [Thalita Multilingual — geração 1](../artifacts/sc005/edge-tts/pt-BR-ThalitaMultilingualNeural-1.mp3) · [legenda](../artifacts/sc005/edge-tts/pt-BR-ThalitaMultilingualNeural-1.srt)

### Ajuste final de seleção vocal — Thalita Neural x Multilingual

Foi feita uma nova bateria em 17/12/2026, sem alterar serviço de referência ou configuração de produção. O pacote instalado continuou sendo `edge-tts` 7.4.2; nenhum pacote foi instalado ou atualizado nessa bateria vocal. O download do modelo STT ocorreu somente depois, sob autorização específica.

#### Identificador efetivamente solicitado

`python -m edge_tts --list-voices` continuou listando `pt-BR-FranciscaNeural`, `pt-BR-AntonioNeural` e `pt-BR-ThalitaMultilingualNeural`, mas não `pt-BR-ThalitaNeural`.

No cliente local, o identificador curto é convertido pelo `TTSConfig` e enviado no SSML como o nome correspondente. Não existe alias local entre as duas Thalitas:

| Entrada solicitada | Nome enviado no SSML |
|---|---|
| `pt-BR-ThalitaNeural` | `Microsoft Server Speech Text to Speech Voice (pt-BR, ThalitaNeural)` |
| `pt-BR-ThalitaMultilingualNeural` | `Microsoft Server Speech Text to Speech Voice (pt-BR, ThalitaMultilingualNeural)` |
| `pt-BR-FranciscaNeural` | `Microsoft Server Speech Text to Speech Voice (pt-BR, FranciscaNeural)` |

As respostas de áudio não trouxeram metadado de voz. Portanto, é possível confirmar a entrada e o nome enviados pelo cliente, mas não provar, somente pelo endpoint, se `ThalitaNeural` é uma voz backend distinta ou uma substituição feita pelo serviço. A diferença de comportamento abaixo torna a hipótese de saída distinta plausível, mas não substitui uma confirmação oficial do provedor.

#### Mesmo texto em português brasileiro

Texto: “Olá, Patrícia. Seja bem-vinda ao nosso estúdio de Pilates. O Plano Essencial custa R$ 1.200,00 por mês, com 10% de desconto à vista. Posso reservar sua avaliação para hoje às 18h30?”

| Voz | Geração | Duração | Latência | Verificação local |
|---|---:|---:|---:|---|
| Thalita Neural | [MP3](../artifacts/sc005/edge-tts/selection-final/comparison/pt-thalita-neural.mp3) | 14,376 s | 21,17 s | Whisper detectou `pt` e reconheceu saudação, preço, desconto e horário |
| Thalita Multilingual | [MP3](../artifacts/sc005/edge-tts/selection-final/comparison/pt-thalita-multilingual.mp3) | 14,352 s | 10,27 s | Whisper detectou `pt` e reconheceu o conteúdo comercial |
| Francisca | [MP3](../artifacts/sc005/edge-tts/selection-final/comparison/pt-francisca.mp3) | 14,448 s | 3,18 s | Whisper detectou `pt` e reconheceu o conteúdo comercial |

Todos os arquivos são MP3 mono, 24 kHz, 48 kbps, sem clipping observado. A latência é a desta execução, não um SLA.

#### Português inicial e espanhol

Na saudação curta “Olá, Patrícia. Seja bem-vinda ao nosso estúdio de Pilates.”, três repetições tiveram o seguinte resultado no Whisper local, usado apenas como proxy acústico:

- Thalita Neural: 3/3 iniciaram como “Olá, Patricia”; idioma detectado `pt`.
- Thalita Multilingual: 3/3 iniciaram como “Hola, Patricia”, embora o texto enviado fosse integralmente português; a segunda frase permaneceu reconhecida como português.

Amostras repetidas: [Neural 1](../artifacts/sc005/edge-tts/selection-final/repetition/thalita-neural-1.mp3), [Neural 2](../artifacts/sc005/edge-tts/selection-final/repetition/thalita-neural-2.mp3), [Neural 3](../artifacts/sc005/edge-tts/selection-final/repetition/thalita-neural-3.mp3), [Multilingual 1](../artifacts/sc005/edge-tts/selection-final/repetition/thalita-multilingual-1.mp3), [Multilingual 2](../artifacts/sc005/edge-tts/selection-final/repetition/thalita-multilingual-2.mp3) e [Multilingual 3](../artifacts/sc005/edge-tts/selection-final/repetition/thalita-multilingual-3.mp3).

No texto integral em espanhol “Hola, Patricia. Bienvenida a nuestro estudio de Pilates. El Plan Esencial cuesta mil doscientos reales al mes, con un diez por ciento de descuento al contado. ¿Puedo reservar tu evaluación para hoy a las seis y media de la tarde?”:

| Voz | Duração | Latência | Idioma/transcrição local |
|---|---:|---:|---|
| Thalita Neural | 15,192 s | 21,02 s | detectou `pt`; misturou espanhol e português e perdeu naturalidade |
| Thalita Multilingual | 13,944 s | 9,92 s | detectou `es`; reconheceu praticamente todo o texto em espanhol |

O resultado confirma a vantagem multilíngue da variante Multilingual, mas também reproduz o desvio inicial em português curto. As legendas retornadas pelo serviço refletem o texto enviado; não foram usadas como prova da pronúncia.

#### Correções simples testadas

Foram testadas normalização Unicode NFC com `trim`, parâmetros neutros documentados (`rate=+0%`, `volume=+0%`, `pitch=+0Hz`) e pontuação com frase inicial separada. Aplicados diretamente à saudação curta da Multilingual, texto original, `trim`/NFC e parâmetros neutros mantiveram o início reconhecido como “Hola, Patricia”; o controle com vírgula após “Patrícia” foi o único que o proxy reconheceu como “Olá, Patricia”, mas reduziu a pausa natural e a duração. Nos testes longos, as variantes com ponto, normalização e parâmetros neutros conservaram a mesma duração de 14,352 s. A vírgula alterou a cadência e reduziu a duração para 13,848 s, mas não é uma correção recomendada sem aprovação auditiva específica.

Conclusão: manter a pontuação natural com ponto após a saudação e a normalização de entrada, sem inserir palavras, idioma falso, silêncio artificial ou conteúdo comercial adicional. Nenhuma dessas medidas autoriza promoção do motor.

#### Três amostras curtas para aprovação humana

- [Thalita Neural](../artifacts/sc005/edge-tts/selection-final/greetings/thalita-neural.mp3)
- [Thalita Multilingual](../artifacts/sc005/edge-tts/selection-final/greetings/thalita-multilingual.mp3)
- [Francisca](../artifacts/sc005/edge-tts/selection-final/greetings/francisca.mp3)

Recomendação histórica atualizada pela decisão final: `pt-BR-ThalitaNeural` é a preferência experimental do proprietário, apesar de a disponibilidade não estar confirmada no catálogo; Francisca permanece alternativa técnica. A Multilingual não é voz padrão. O modo de produção permanece texto até decisão comercial/licenciamento e confirmação de disponibilidade.

## Licença e distribuição

O pacote instalado localmente é `edge-tts` 7.4.2; o metadado local não informou licença. O `LICENSE` do upstream declara LGPLv3 para os arquivos restantes e MIT apenas para o compositor SRT. Isso exige avisos e revisão jurídica antes de empacotar uma aplicação TypeScript com esse componente.

O cliente é uma biblioteca Python para o serviço online de TTS do Edge, não uma API TypeScript oficial. O contrato Microsoft consultado concede uso comercial de saída de vozes neurais pré-construídas a clientes do tier pago de TTS Azure; não foi demonstrado que o endpoint acessado por `edge-tts` seja esse tier. Portanto, a prova de áudio não é autorização de distribuição comercial.

Fontes consultadas: [licença upstream do edge-tts](https://github.com/rany2/edge-tts/blob/master/LICENSE), [repositório e uso do edge-tts](https://github.com/rany2/edge-tts) e [Microsoft Product Terms — TTS](https://www.microsoft.com/licensing/terms/product/MicrosoftAzure/all#foundry-tools-and-content-safety).

## Homologação final — transcrição de áudio

O proprietário autorizou o download e o teste do `faster-whisper/base` multilíngue em formato CTranslate2. A execução usou CPU, `int8`, idioma padrão `pt`, detecção automática opcional, carregamento sob demanda, reutilização da instância e VAD com `min_silence_duration_ms=500`.

| Medição | Resultado observado |
|---|---:|
| Download + primeiro carregamento | 20,725 s |
| Recarregamento local sem download | 0,992 s |
| Modelo em disco | 282,1 MB |
| RSS após carregamento | aproximadamente 192 MB |
| Pico RSS durante a bateria | aproximadamente 338 MB |
| Fator de tempo real | 0,077–0,183 |

Os áudios são fictícios e controlados, sem dados de clientes. A gravação principal cobre saudação, nome próprio, identificação da empresa, data, horário, preço, desconto e solicitação comercial. O ruído é uma camada rosa leve produzida localmente; não representa um ambiente real específico.

| Entrada | Duração | Transcrição CPU/int8 | Idioma | WER* |
|---|---:|---:|---|---:|
| MP3 limpo | 19,008 s | 1,724 s | `pt` | 9,8% |
| OGG/Opus limpo | 19,008 s | 1,487 s | `pt` | 12,2% |
| OGG/Opus com ruído leve | 19,008 s | 1,461 s | `pt` | 9,8% |
| OGG/Opus comercial já homologado | 14,376 s | 1,284 s | `pt` | 11,1% |
| Saudação curta OGG/Opus | 4,728 s | 0,866 s | `pt` | 0% |

Nome, identificação, data, horário, preço, desconto e pedido comercial foram preservados semanticamente nas três variantes da gravação principal. Valores foram transcritos como “1.200 reais” e o horário como “18 horas e 30”, sem perda do conteúdo. Na detecção automática, o idioma foi `pt` com probabilidade 0,9993 no áudio limpo e 0,9987 no áudio com ruído. No teste com um segundo de silêncio antes e depois, o VAD reduziu 21,008 s para 19,392 s e manteve a transcrição correta.

\* WER é uma comparação token a token contra o texto fictício conhecido; serve como medida objetiva deste conjunto, não como garantia para toda gravação humana.

Artefatos: [resultados completos](../artifacts/sc005/stt/benchmark-results.json), [áudio OGG/Opus limpo](../artifacts/sc005/stt/test-inputs/commercial-pt-date-clean.ogg), [áudio OGG/Opus com ruído](../artifacts/sc005/stt/test-inputs/commercial-pt-date-noisy.ogg) e [áudio com silêncio para VAD](../artifacts/sc005/stt/test-inputs/commercial-pt-date-silence.ogg).

O modelo `small` não foi baixado: o `base` não apresentou deficiência relevante nesta bateria.

### Integração técnica entregue

- `src/voice.ts` agora possui um gerenciador STT independente, com ativação/desativação por configuração e provedor externo preservado.
- `src/faster-whisper.ts` usa um worker Python persistente, carregado somente no primeiro áudio; `tools/faster_whisper_worker.py` usa arquivos locais, CPU/int8 e VAD, sem download automático.
- O adaptador Baileys reconhece áudio, transcreve quando habilitado e remove os bytes antes da persistência ou da chamada de IA.
- O painel expõe `/api/config/voice` e o formulário de voz/transcrição; a homologação de voz recebeu a migração `16` para configuração, sem tocar no histórico existente. A migração `17` posterior pertence exclusivamente ao catálogo e à agenda da SC-005A.
- O caminho real TypeScript → worker foi exercitado com o OGG/Opus limpo: status `faster-whisper` disponível, primeira solicitação em 3,386 s incluindo processo/modelo e transcrição reportada pelo worker em 1,745 s.
- Com STT desativado, modelo ausente, timeout ou falha de decodificação, a resposta determinística solicita que o cliente envie a informação por escrito.
- O modo padrão continua `text_only`; atendimento exclusivamente textual não carrega nem exige o modelo.

Decisão técnica: Faster Whisper `base` está aprovado para a integração local CPU/int8. A API externa permanece alternativa configurável e não foi chamada nesta missão.

## Contrato funcional entregue

`src/voice.ts` define portas independentes para STT/TTS, configuração de `text_only`, `audio_when_inbound_audio` e `audio_preferred`, preservação textual obrigatória de preço/link e a resposta para solicitar texto quando a transcrição falhar. O contrato não altera persistência, funil, handoff ou envio Baileys.

Não foram modificados Melo One, Ferreira Voice ou qualquer outro projeto de referência. A busca local não encontrou um diretório/implementação Melo One com referências Edge TTS nos caminhos conhecidos; a prova foi executada com o pacote `edge-tts` já instalado, sem instalação ou atualização.

## Encerramento da SC-005

A qualidade vocal e a homologação técnica do STT foram encerradas. Thalita Neural continua preferência experimental, Francisca é alternativa técnica e Faster Whisper `base` é o STT local aprovado. Permanecem bloqueados somente o uso comercial do endpoint Edge e a produção da voz enquanto seus termos e disponibilidade não forem resolvidos. A geração de voz continua opcional e o atendimento textual permanece o fallback seguro.

