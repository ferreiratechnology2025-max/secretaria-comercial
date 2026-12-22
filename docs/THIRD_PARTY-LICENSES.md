# Licenças de terceiros

Auditoria local para a SC-008, baseada nos `package.json` instalados e no
`package-lock.json` desta versão. O código próprio da Secretaria Comercial é
MIT, conforme [`LICENSE`](../LICENSE).

| Componente direto | Versão | Licença observada |
|---|---:|---|
| `@whiskeysockets/baileys` | 6.7.24 | MIT |
| `better-sqlite3` | 13.0.3 | MIT |
| `fflate` | 0.8.3 | MIT |
| `pdf-parse` | 1.1.1 | MIT |
| `qrcode` | 1.5.4 | MIT |
| `@tauri-apps/cli` | 2.13.1 | Apache-2.0 OR MIT |
| `@types/better-sqlite3` | 7.6.12 | MIT |
| `@types/node` | 22.10.2 | MIT |
| `@types/qrcode` | 1.5.5 | MIT |
| `@yao-pkg/pkg` | 6.26.3 | MIT |
| `typescript` | 5.7.2 | Apache-2.0 |

Os arquivos de licença dos pacotes foram encontrados no `node_modules` local
durante a auditoria. A distribuição pública não copia `node_modules`; a
instalação reproduz as dependências pelo lockfile. Antes de cada release, o
script `npm run audit:public` verifica o conteúdo público e os metadados dos
componentes diretos. Dependências transitivas continuam sujeitas aos avisos
dos pacotes instalados e à revisão do lockfile antes de uma release estável.

Não fazem parte desta distribuição: Clara original, Ferreira Voice, pesos de
modelos, vozes, bancos, sessões, documentos empresariais, credenciais e
artefatos de homologação.
