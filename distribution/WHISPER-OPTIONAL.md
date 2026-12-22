# STT opcional na distribuição

O backend distribuído não contém pesos do Faster Whisper. Isso mantém o
instalador leve e garante que uma instalação exclusivamente textual não
precise de Python.

O modelo `base` multilíngue, CPU/int8, usado na homologação ocupou
147.883.848 bytes (141,03 MiB) no cache local. O tamanho efetivo do download
pode variar por versão do cache e do pacote. O provisionamento é manual e
explícito; não é executado por `install.sh` nem pelo instalador Tauri.

Depois de instalar `faster-whisper` no ambiente operacional, carregue o modelo
na pasta indicada pelo painel ou por `SECRETARIA_WHISPER_MODEL_DIR`. A voz e a
transcrição permanecem independentes: falha do STT não impede atendimento por
texto.

