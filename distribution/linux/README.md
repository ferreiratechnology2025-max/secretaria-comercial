# Distribuição Linux/VPS

O pacote contém `secretaria-backend`, um executável com o runtime Node e o
addon nativo do SQLite. Node, Python, Rust e Git não são necessários para o
atendimento textual.

## Instalação

Em Debian 12/Ubuntu 22.04 ou posterior, como root:

```bash
sudo bash ./install.sh
sudo systemctl status secretaria-comercial
```

O instalador cria o usuário sem privilégios `secretaria-comercial`, instala o
serviço systemd e mantém os dados em `/var/lib/secretaria-comercial`. A
configuração fica em `/etc/secretaria-comercial/secretaria.env`; ela só é
criada na primeira instalação e não é sobrescrita em atualizações.

O painel fica deliberadamente em `127.0.0.1:8787`. Para acesso remoto, use
Caddy ou nginx com HTTPS e deixe a autenticação administrativa do próprio
painel ativa. `Caddyfile.example` é um ponto de partida; certificado e DNS
dependem do domínio do proprietário e não são fabricados pelo instalador.

## Backup, atualização e restauração

O backup usa a API de backup online do SQLite e inclui o estado WAL sem copiar
arquivos vivos manualmente:

```bash
sudo /opt/ferreira-technology/secretaria-comercial/maintenance/backup.sh
sudo /opt/ferreira-technology/secretaria-comercial/maintenance/update.sh /caminho/do/novo-pacote
sudo /opt/ferreira-technology/secretaria-comercial/maintenance/restore.sh /var/backups/secretaria-comercial/secretaria-....sqlite3
```

Atualizações substituem apenas executáveis, worker opcional e unidade systemd.
Banco, histórico, reservas, credenciais, sessão, Telegram, conhecimento e
recuperação administrativa ficam fora de `/opt`.

Quando o administrador habilita atualizações automáticas no painel, o
`secretaria-comercial-update.timer` consulta o GitHub Releases a cada seis
horas. O backend valida repositório, canal, versão, manifesto e SHA-256 antes
de baixar o pacote. A aplicação faz backup, instala, verifica o serviço e
restaura o binário anterior se a troca falhar. Desabilitar a preferência
impede a aplicação automática, mas não apaga o estado nem os dados.

```bash
sudo ./uninstall.sh
sudo ./uninstall.sh --purge  # remove também dados e configuração; irreversível
```

## Faster Whisper opcional

Não faz parte do pacote nem é baixado na instalação. O modelo `base`
multilíngue ocupa aproximadamente 141 MiB no conjunto homologado
(147.883.848 bytes no ambiente desta missão), além de Python,
`faster-whisper` e bibliotecas nativas. Provisionar somente após aprovação
operacional:

```bash
python3 -m pip install faster-whisper
python3 -c "from faster_whisper import WhisperModel; WhisperModel('base', device='cpu', compute_type='int8', download_root='/var/lib/secretaria-comercial/models/faster-whisper')"
```

O atendimento textual não depende desse provisionamento. Se a transcrição
estiver indisponível, o fluxo solicita mensagem escrita e preserva o fallback.

