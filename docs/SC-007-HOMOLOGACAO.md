# SC-007 — Homologação final

**Data:** 17/12/2026  
**Projeto:** `D:\secretaria-comercial`  
**Escopo:** fechamento da configuração vocal e homologação dos artefatos de distribuição, sem mensagens reais, sem publicação e sem alterar projetos de referência.

## Decisão vocal aplicada

- `pt-BR-ThalitaNeural` permanece a preferência experimental.
- Edge TTS aparece no painel como opção experimental, desativada por padrão nas novas instalações.
- A interface informa que o endpoint usado pelo Edge não é uma API oficial do produto e que disponibilidade, termos de serviço, licenciamento e autorização comercial ainda precisam ser confirmados.
- Azure Speech e API TTS personalizada aparecem como alternativas configuráveis.
- Ferreira Voice foi removido das opções públicas da Secretária Comercial. O valor histórico ainda aceito pelo esquema SQLite é neutralizado para `disabled` ao ser lido, preservando instalações antigas sem expor o provedor.
- Atendimento textual continua sendo o fallback. Faster Whisper e TTS permanecem opcionais e independentes.

A licença upstream consultada do pacote `edge-tts` informa LGPLv3 para os arquivos principais e MIT para `srt_composer.py`; isso não autoriza, por si só, o uso comercial do serviço online acessado pelo cliente. A documentação oficial do Azure Speech descreve o endpoint REST de TTS e o uso de `Ocp-Apim-Subscription-Key`. Fontes: [licença do edge-tts](https://github.com/rany2/edge-tts/blob/master/LICENSE), [projeto edge-tts](https://github.com/rany2/edge-tts), [Azure Speech REST TTS](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech).

Não foram instalados pacotes Edge, não foram contornadas restrições do provedor e nenhum endpoint pago foi chamado nesta homologação.

## Resultados objetivos

| Verificação | Resultado |
|---|---|
| `npm test` | PASS — SC-002, SC-003, SC-003A, SC-004/004B, SC-005 e SC-005A |
| Migração SQLite 18 | PASS — configuração vocal compatível e histórico preservado |
| Painel de voz | PASS — Azure aceito, Edge documentado, Ferreira ausente da UI; valor legado retorna a texto |
| Backend Windows empacotado | PASS — primeiro acesso, painel e backup SQLite |
| Backend Linux empacotado | PASS em WSL2 Ubuntu — ELF x64, primeiro acesso, backup e `integrity_check` |
| Desktop Tauri final | PASS — instalador isolado iniciou sidecar e painel local; limpeza/desinstalação do teste concluída |
| Catálogo, agenda, reservas, negociação e handoff | PASS nos testes fictícios existentes |
| STT de áudio | PASS no contrato com OGG/Opus e fallback para mensagem escrita quando indisponível |
| WhatsApp/Telegram reais | Não executado — requer autorização explícita e sessão/contatos controlados |

Os testes usaram bancos temporários, IA simulada ou servidores locais de teste e não alteraram a instalação de desenvolvimento, credenciais, sessões ou dados reais.

## Artefatos finais

| Artefato | Caminho | Tamanho | SHA-256 |
|---|---|---:|---|
| Backend Windows x64 | [`secretaria-backend-win-x64.exe`](../artifacts/sc006/backend/secretaria-backend-win-x64.exe) | 214.702.908 bytes (204,76 MiB) | `E83A37BF5AB9FAC812EC4C30DBC0D74D05453E62E4BCAC2465B5076B8290F92A` |
| Backend Linux x64 | [`secretaria-backend-linux-x64`](../artifacts/sc006/backend/secretaria-backend-linux-x64) | 195.656.782 bytes (186,59 MiB) | `0B57327A146CD3EE4556D11FABDA2569B430BC935A7F84D778BF93AF48D83C0E` |
| Pacote Linux x64 | [`secretaria-comercial-linux-x64.tar.gz`](../artifacts/sc006/linux/secretaria-comercial-linux-x64.tar.gz) | 69.987.548 bytes (66,75 MiB) | `A3F7340B05BF9A8AFFCCE30B610FC72D47B4C9F755A48330F28D2E9B6493BF85` |
| Instalador Windows NSIS | [`Secretária Comercial_0.1.0_x64-setup.exe`](../src-tauri/target/release/bundle/nsis/Secretária%20Comercial_0.1.0_x64-setup.exe) | 54.797.806 bytes (52,26 MiB) | `D6089FED77495A49641C5EA1C86D30D80C36641D9EE7FE7BC86210E53BFF1C65` |

## Limitações restantes

Os caminhos de distribuição desta homologação foram regenerados posteriormente pela SC-007A, após a aprovação dos testes fictícios da fila controlada. Os hashes históricos desta página permanecem como registro do SC-007; os artefatos vigentes e seus novos checksums estão em [`SC-007A-PROSPECCAO-CONTROLADA.md`](SC-007A-PROSPECCAO-CONTROLADA.md).

- Edge TTS continua fora de produção até existir autorização comercial/licenciamento e disponibilidade confirmada para a voz selecionada.
- O teste de canal não pareou WhatsApp nem iniciou bot Telegram; não houve envio real.
- O pacote Linux foi exercitado em WSL2 Ubuntu com glibc 2.43; systemd real, domínio e certificado HTTPS dependem do VPS de destino.
- O Faster Whisper não é embutido nem baixado automaticamente. O atendimento textual não depende de Node, Python, GPU ou modelo STT.
- O fechamento financeiro, pagamentos, telefonia, calendários externos e novas funcionalidades comerciais continuam fora do escopo.
