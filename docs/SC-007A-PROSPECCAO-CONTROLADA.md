# SC-007A — Prospecção controlada

**Data:** 18/12/2026  
**Projeto:** `D:\secretaria-comercial`  
**Escopo:** operação explícita de uma lista de contatos previamente autorizados, sem mensagens reais e sem alterar os instaladores durante a implementação.

## Resultado

A prospecção controlada foi integrada ao núcleo existente. Não foi criado um segundo mecanismo de autorização, frequência, deduplicação ou outbox.

- O painel permite selecionar contatos autorizados e iniciar, pausar ou cancelar a fila.
- Nenhuma nova fila começa sozinha. Uma fila já iniciada pelo responsável permanece persistida e pode retomar após reinicialização.
- O limite é transacional: no máximo 30 novas abordagens por empresa por dia, usando o fuso horário configurado da instalação.
- O padrão é uma abordagem por vez com intervalo de 15 minutos. O intervalo organiza a operação e não é tratado como proteção contra bloqueios.
- O conteúdo reservado identifica a empresa e oferece `sair` como forma simples de recusa quando isso ainda não estiver na mensagem.
- Grupos, broadcasts, contatos sem consentimento, opt-out, pausa, bloqueio ou handoff são ignorados; seus motivos ficam registrados no painel.
- Respostas continuam no atendimento individual normal, com memória e negociação já existentes.
- Falha de entrega conhecida não deixa a fila presa; estado de entrega ambíguo pausa a fila para revisão, sem repetir automaticamente.

## Persistência e painel

A migração SQLite 19 acrescenta somente `prospecting_queue_config` e `prospecting_queue_items`. A fila referencia `prospecting_targets` e `outbox`, preservando o banco e o histórico existentes. Os endpoints do painel são:

- `GET /api/prospecting` e `GET /api/prospecting/queue`;
- `POST /api/prospecting/queue/start`;
- `POST /api/prospecting/queue/pause`;
- `POST /api/prospecting/queue/cancel`.

O painel mostra pendentes, abordagens realizadas no dia, próxima execução, intervalo, estado e motivo dos itens ignorados. O fluxo antigo de abordagem individual explícita permanece compatível e também passa pelo limite diário e pela identificação/recusa obrigatórias.

## Homologação fictícia

`npm test` passou integralmente, incluindo os testes específicos `SC-007 controlled prospecting tests`.

| Verificação | Resultado |
|---|---|
| 30 abordagens e bloqueio da 31ª no mesmo dia | PASS |
| Fuso local, contagem e limite transacional | PASS |
| Uma abordagem por vez e intervalo configurável de 15 minutos | PASS |
| Idempotência e outbox existente | PASS |
| Opt-out direto e resposta `sair` | PASS |
| Rejeição de grupos/broadcasts | PASS |
| Pausa e cancelamento pelo painel | PASS |
| Reinicialização com intervalo persistido | PASS |
| Falha de envio com motivo registrado | PASS |
| Catálogo, agenda, reservas, voz, STT, handoff e regressão anterior | PASS |

Todos os dados foram fictícios. Não houve pareamento, sessão real, importação de lista, envio para cliente, chamada paga ou alteração dos projetos de referência. `D:\Romel` e `D:\Romel-Arquivo` não foram acessados.

## Distribuição

Os artefatos SC-007 foram preservados durante a alteração e regenerados somente depois da aprovação da suíte fictícia. Os testes dos artefatos finais também passaram:

- backend Windows: `npm run test:distribution` — painel e backup SQLite PASS;
- backend Linux em WSL2: `tools/test-linux-packaged.sh` — ELF x64, painel, backup e `integrity_check` PASS;
- instalador Tauri Windows: `tools/test-tauri-runtime.ps1` — instalação isolada, sidecar e painel PASS.

| Artefato final | Caminho | Tamanho | SHA-256 |
|---|---|---:|---|
| Backend Windows x64 | [`secretaria-backend-win-x64.exe`](../artifacts/sc006/backend/secretaria-backend-win-x64.exe) | 214.777.308 bytes (204,83 MiB) | `73C904B41A8CD04DB68668DCAC22B1DF709EB8B1F9FBBBF5B27DF9610DF2A606` |
| Backend Linux x64 | [`secretaria-backend-linux-x64`](../artifacts/sc006/backend/secretaria-backend-linux-x64) | 195.731.112 bytes (186,66 MiB) | `D10DA8DCA8308AB5FCC6AB87713A59D548638B9F713CB2F8237ECC4F27A41EAA` |
| Pacote Linux x64 | [`secretaria-comercial-linux-x64.tar.gz`](../artifacts/sc006/linux/secretaria-comercial-linux-x64.tar.gz) | 70.019.300 bytes (66,78 MiB) | `C1D7C955335E67D57DF73414662DC936D48931AACE5C71157D36ADB3C273BF50` |
| Instalador Windows NSIS | [`Secretária Comercial_0.1.0_x64-setup.exe`](../src-tauri/target/release/bundle/nsis/Secretária Comercial_0.1.0_x64-setup.exe) | 54.815.355 bytes (52,28 MiB) | `56F326C414BAA4F0152D15F1078B689E5E00F4D7F9B407B93E481F3A6030A30D` |

A tabela de artefatos no relatório SC-007 continua como registro histórico da homologação anterior; os hashes acima são os artefatos finais desta alteração. Nenhum banco, credencial, sessão ou dado persistente foi usado no empacotamento ou substituído.
