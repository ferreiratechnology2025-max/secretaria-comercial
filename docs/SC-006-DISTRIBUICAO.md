# SC-006 — Distribuição comercial

> Esta homologação cobre pacotes locais e atualização manual. A publicação em
> GitHub Releases e a atualização automática foram aprovadas posteriormente
> como SC-008 e ainda não devem ser tratadas como concluídas.

Data da homologação: 17/12/2026

Esta etapa adiciona distribuição sobre o núcleo existente. O atendimento,
RAG, catálogo, agenda, reservas, Baileys, Telegram, recuperação administrativa
e voz continuam no TypeScript/SQLite; Tauri é apenas a camada desktop.

## Artefatos

Os artefatos gerados ficam em `artifacts/sc006/`:

- `backend/secretaria-backend-win-x64.exe`: backend Windows com runtime Node 24
  e `better-sqlite3` nativo.
- `backend/secretaria-backend-linux-x64`: backend Linux x64 equivalente.
- `linux/secretaria-comercial-linux-x64.tar.gz`: pacote com backend, worker STT
  opcional, unidade systemd, instalador, atualização, backup, restauração,
  desinstalação e exemplo de proxy HTTPS.
- `src-tauri/target/release/bundle/nsis/Secretária Comercial_0.1.0_x64-setup.exe`:
  instalador Windows NSIS Tauri 2.

Checksums SHA-256 da rodada final:

| Artefato | Tamanho | SHA-256 |
|---|---:|---|
| backend Windows | 204,75 MiB | `C28EF16F656D8231FEA059CD41E92680A3C76D06DB5A231F4E37CEE1A48E2600` |
| backend Linux x64 | 186,59 MiB | `7C1D9F5530579D3D302C7F4FA29451D558C043581C28BEE7417E0A655825C114` |
| pacote Linux `.tar.gz` | 66,74 MiB | `1AEB5FE2DE29DBD6F9AAD399782CA85B880F37A905C17C0FAA3D66C5CCF0E47C` |
| instalador Windows NSIS | 52,26 MiB | `D00134EACB021F8383A56E0D69C95658828A0EFF2078196090FA9DC7A865138B` |

O Faster Whisper não está embutido. Isso evita download pesado e mantém o
atendimento textual imediatamente disponível.

Requisitos verificados: Windows x64 com WebView2 (o instalador pode baixar o
bootstrapper), ou Linux x64 com glibc/libstdc++ padrão e systemd quando o
serviço for usado. O backend Linux foi executado em WSL2 Ubuntu x64 (glibc
2.43); SQLite é nativo e segue dentro do executável. A instalação Windows
descompacta aproximadamente 216 MiB de aplicação, e o pacote Linux contém
aproximadamente 187 MiB de executável antes da compressão. Não há GPU nem
Node/Python necessários para texto. O STT opcional acrescenta cerca de 141
MiB de modelo, além da memória de inferência que varia com o processo.

## Windows

O instalador inclui o `secretaria-backend` como sidecar Tauri, o painel atual e
o worker de transcrição opcional. O executável desktop:

- inicia o backend em `127.0.0.1:28787` antes de exibir o painel;
- usa o diretório de dados da aplicação, separado da pasta de instalação;
- mantém o painel ativo quando a janela é fechada e o oculta na bandeja;
- oferece abrir painel, inicialização automática opcional e **Sair da
  Secretária** no menu da bandeja;
- só considera a aplicação pronta depois de o endpoint local responder;
- encerra o sidecar quando a aplicação é encerrada explicitamente.

O instalador NSIS é por usuário e cria atalhos na Área de Trabalho e no menu
Iniciar em `Ferreira Technology`. O WebView2 é tratado pelo modo bootstrapper;
uma máquina sem WebView2 precisará de internet na instalação ou de WebView2
provisionado previamente. Node, Python, Rust e Git não são requisitos do
cliente.

## Linux/VPS

O pacote não depende de Tauri. `install.sh` cria o usuário de sistema
`secretaria-comercial`, instala o serviço com `Restart=on-failure` e mantém:

```text
/opt/ferreira-technology/secretaria-comercial  aplicação e executáveis
/var/lib/secretaria-comercial                  banco, sessão e segredos
/etc/secretaria-comercial/secretaria.env       configuração operacional
```

O backend escuta apenas em loopback. Para acesso remoto, o exemplo do Caddy
termina HTTPS e encaminha para `127.0.0.1:8787`; a autenticação administrativa
do painel permanece obrigatória. DNS, domínio, certificado e política de
acesso são dependências do ambiente do proprietário e não são inventados pelo
instalador.

Atualizações trocam somente arquivos em `/opt`, fazem backup antes da troca e
restauram o executável anterior se o serviço não voltar. `uninstall.sh`
preserva dados por padrão; somente `--purge` remove dados e configuração.

## Backup e restauração

Foi adicionado o modo de manutenção do próprio backend:

```text
secretaria-backend --backup destino.sqlite3
secretaria-backend --verify-database arquivo.sqlite3
```

O backup usa a API online do SQLite (`better-sqlite3`) e não copia
manualmente o trio `.sqlite3`, `-wal`, `-shm`. A restauração valida
`PRAGMA integrity_check`, cria um backup pré-restauração, troca o arquivo de
forma controlada e remove somente WAL/SHM antigos depois de parar o serviço.

## STT opcional

O modelo Faster Whisper `base` multilíngue CPU/int8 não é instalado
automaticamente. O cache utilizado na homologação mediu 147.883.848 bytes
(141,03 MiB). O provisionamento manual e as dependências de Python ficam
documentados em [`distribution/WHISPER-OPTIONAL.md`](../distribution/WHISPER-OPTIONAL.md).
Se o STT estiver indisponível, o contrato existente solicita texto escrito;
voz, STT e atendimento textual continuam independentes. Edge TTS não é
ativado comercialmente.

## Homologação executada

- `npm test`: todos os testes SC-002, SC-003, SC-003A, SC-004/004B, SC-005 e
  SC-005A passaram.
- `npm run test:distribution`: executável Windows isolado respondeu ao painel,
  retornou primeiro acesso (`setupRequired`) e criou/verificou backup SQLite.
- `tools/test-linux-packaged.sh` no WSL2 Ubuntu: executável Linux ELF iniciou,
  respondeu ao painel e criou/verificou backup SQLite com o addon nativo.
- `cargo check --manifest-path src-tauri/Cargo.toml`: passou.
- `npm run build:tauri`: produziu o instalador NSIS.
- Instalação NSIS limpa em diretório temporário: código 0, executáveis/worker e
  desinstalador presentes; atalhos da Área de Trabalho e do menu Iniciar foram
  verificados; desinstalação silenciosa código 0 removeu o diretório temporário.
- `tools/test-tauri-runtime.ps1`: instalação isolada iniciou o desktop Tauri,
  o sidecar e o endpoint local de primeiro acesso; a limpeza encerrou os
  processos e removeu a instalação temporária.
- Todos os scripts Linux passaram em `bash -n`.

Não foram iniciadas contas WhatsApp/Telegram, não foram enviadas mensagens,
não foi instalada a distribuição por cima do ambiente de desenvolvimento e não
foi executado `systemd` real dentro do WSL, pois essa instância não é PID 1.
Também não há domínio/certificado para homologar HTTPS remoto neste ambiente;
o proxy está preparado, mas sua ativação é operacional.

