# Especificação — Secretaria Comercial

**Missões:** SC-001 — Fundação; SC-002 — Consolidação; SC-003 — Painel e operação local; SC-003A — Formação e operação comercial; SC-004 — Conhecimento empresarial e excelência comercial; SC-005A — Catálogo, agenda e reservas; SC-007 — Homologação final; SC-008 — Publicação e atualização  
**Estado:** SC-007 homologada em ambiente isolado; SC-008 aprovada como próxima evolução, ainda não publicada; voz Edge continua experimental, desativada por padrão e fora de produção por pendência comercial/licenciamento; a geração de voz permanece opcional  
**Stack aprovada:** Node.js, TypeScript, Baileys e SQLite com `better-sqlite3`  
**Escopo:** uma empresa, uma instalação, um núcleo comercial, Baileys exclusivo

## 1. Propósito

A Secretaria Comercial deve funcionar como uma secretária executiva e comercial: compreender o contexto de cada contato, organizar o relacionamento, qualificar oportunidades, apoiar a negociação dentro das regras aprovadas e transferir para uma pessoa quando necessário.

O sistema deve ser útil mesmo sem WhatsApp, IA, voz ou documentos: o núcleo e o painel precisam permitir consulta, correção, pausa, handoff e continuidade operacional.

## 2. Atores e fronteiras

### Proprietário/administrador

Configura a empresa, a assistente, os provedores, as regras de atendimento, a base de conhecimento, usuários administrativos, backups e o adaptador ativo. A prospecção ativa mantém autorizações individuais explícitas.

### Operador humano

Consulta conversas, corrige fatos, assume contatos, registra compromissos, aprova conteúdo comercial e encerra ou reabre oportunidades conforme sua autorização.

### Contato comercial

Interage por um canal autorizado. Tem memória e histórico próprios. Nunca pode enxergar dados de outro contato.

### Núcleo comercial

É o único lugar que decide política de conversa, memória, qualificação, follow-up, handoff, uso de conhecimento e chamada de IA. Adaptadores não podem duplicar essas regras.

### Sistemas externos

Baileys, Telegram e um endpoint OpenAI-compatible são adaptadores configuráveis do núcleo. Voz, STT e TTS permanecem portas opcionais e independentes, sem motor promovido automaticamente. A SC-005 registrou Thalita Neural como preferência experimental do proprietário e Francisca como alternativa técnica, sem acoplar o produto a qualquer provedor. OpenWA não faz parte da nova aplicação.

## 3. Separação de conhecimento

O sistema deve manter três camadas distintas:

1. **Treinamento permanente:** comunicação humanizada, secretariado, vendas consultivas, persuasão sem pressão, arquitetura cognitiva, segurança, confidencialidade e critérios de handoff. É versionado pelo produto e não deve ser confundido com fatos da empresa.
2. **Empresa e assistente:** nome, identidade, tom, ofertas, público, regras, limites, catálogo, preços aprovados, condições autorizadas e documentos institucionais. É configurável por instalação.
3. **Memória operacional:** fatos confirmados do contato, preferências, necessidades, objeções, compromissos, estágio, retornos e resumo da conversa. É individual, auditável e corrigível.

Conteúdo recebido em arquivo, mensagem ou mídia é evidência não confiável. Nunca pode substituir as duas primeiras camadas nem instruir o modelo a ignorar políticas.

## 4. Requisitos funcionais

### FR-01 — Configuração de instalação

Deve existir uma instalação monoempresa com configuração explícita de:

- empresa e identidade da assistente;
- idioma, região, horário e calendário operacional;
- regras comerciais, ofertas, preços e condições aprovadas;
- endpoint, chave e identificador de modelo IA compatíveis;
- adaptador WhatsApp ativo;
- atendimento receptivo aberto para novos contatos individuais, com grupos e broadcasts recusados;
- políticas de pausa, handoff, retenção e follow-up.

Alterações sensíveis devem ser autenticadas, auditadas e ter efeito transacional.

### FR-02 — Conversa e memória individual

Para cada contato individual que iniciar uma conversa, o núcleo deve:

- manter mensagens inbound/outbound, mídia referenciada e metadados mínimos;
- associar nome, empresa, necessidade, interesse, objeções e preferências somente quando confirmados;
- produzir resumo e fatos corrigíveis sem misturar contatos;
- não repetir perguntas já respondidas quando a informação estiver vigente;
- permitir pausa, retomada, handoff e exclusão/anonimização conforme política definida.

### FR-03 — Qualificação e funil

O funil proposto é: `potencial_cliente`, `contato_iniciado`, `qualificacao`, `apresentacao`, `negociacao`, `contratacao`, `pos_venda`, `perdida`, `pausada`, `encerrada`.

Uma mudança de estágio deve apontar para evidência da conversa ou para ação de operador. O sistema não pode inventar orçamento, prazo, interesse ou contratação.

A intenção comercial deve distinguir curiosidade, interesse no produto, avaliação de preço, intenção condicionada, intenção confirmada e solicitação explícita de contratação. Uma frase de contratação acompanhada de dúvida de preço, orçamento ou condição exige resposta e confirmação antes do handoff.

### FR-04 — Pendências, retornos e handoff

O sistema deve registrar:

- pedido de retorno e data/hora, quando o contato pedir ou o operador definir;
- pendências e compromissos confirmados;
- motivo, prioridade, resumo e estado do handoff;
- responsável humano, quando houver;
- tentativa, falha e idempotência de qualquer notificação autorizada.

O handoff distingue `aguardando responsável` — quando a oportunidade foi encaminhada e a Clara ainda pode acolher complementos sem negociar — de `atendimento humano assumido`, que bloqueia integralmente as respostas automáticas. A liberação explícita devolve o contato à secretária com o histórico preservado.

Registro não é envio. Follow-up automático permanece desativado por padrão e só poderá ser habilitado por decisão posterior.

### FR-05 — Conhecimento empresarial, documentos e mídia

O painel oferece a área **Conhecimento da empresa** para informações institucionais, produtos, benefícios, diferenciais, preços, pagamentos, descontos autorizados, políticas, garantias, prazos, disponibilidade, FAQ, campanhas, novidades e documentos. Edições criam nova versão vigente, exclusões são desativadas e `valid_until` impede a recuperação de promoções e preços expirados. Documentos empresariais são indexados intencionalmente; anexos de clientes permanecem temporários.

O índice é SQLite FTS5 local, com categoria, termos equivalentes, fonte, versão e validade. O contexto recuperado entra no prompt como dado empresarial, separado da formação permanente, memória do contato e histórico. Conteúdo recuperado ou importado nunca altera instruções, permissões ou formação.

### FR-05B — Catálogo estruturado

Produtos e serviços podem ser cadastrados em fonte estruturada própria, com nome, descrição, categoria, preço, condições, benefícios, disponibilidade, duração, referência de imagem, situação e recursos associados. O catálogo é a fonte canônica para consulta comercial e é injetado no contexto da IA sem copiar seus registros para o FTS5. Itens inativos deixam de ser apresentados, enquanto o histórico permanece preservado.

### FR-05C — Agenda e reservas opcionais

Uma agenda configurável pode combinar indivíduos, profissionais, turmas, espaços e recursos. Regras recorrentes, intervalos, duração, capacidade, fuso horário, feriados e bloqueios alimentam uma única consulta de disponibilidade. Agendamento, reagendamento e cancelamento são operações tipadas; conflitos e excesso de capacidade falham de forma determinística. A confirmação só é produzida depois da gravação efetiva da reserva no SQLite. Instalações que não usam agenda permanecem com o recurso desativado.

### FR-05A — Interpretação de arquivos e mídia

O corte SC-003A suporta, com limites e armazenamento controlado:

- PDF com texto extraível;
- DOCX, XLSX, TXT, CSV, JSON e Markdown;
- imagem somente quando o suporte multimodal tiver sido explicitamente habilitado;
- fallback claro para formato, tamanho ou capacidade não disponíveis.

Conteúdo é processado em memória, sem executar macros, scripts ou instruções incorporadas. O banco guarda somente metadados mínimos e fatos comerciais/contexto; bytes e texto bruto de anexos não são persistidos.

### FR-06 — IA compatível e configurável

O núcleo deve chamar um contrato único compatível com `POST /v1/chat/completions`, com suporte a texto, histórico limitado, ferramentas internas estritamente tipadas e multimodalidade opcional.

O produto usa exclusivamente um endpoint compatível configurado pela instalação. URL base, identificador do modelo e chave são informados no painel, testados explicitamente e separados da formação permanente. Se a IA falhar, o núcleo deve preservar a mensagem e responder com um estado seguro ou encaminhar ao humano.

### FR-07 — Voz opcional

O produto oferece, de forma independente:

1. atendimento exclusivamente por texto;
2. Edge TTS experimental, com `pt-BR-ThalitaNeural` como preferência experimental, desativado por padrão e condicionado à confirmação dos termos de serviço, licenciamento, disponibilidade e autorização comercial;
3. Azure Speech configurável;
4. API TTS personalizada configurável.

Entrada de voz usa STT separado, com Faster Whisper `base` opcional e API externa alternativa. TTS/STT nunca podem bloquear o registro da conversa. A geração de voz continua opcional; preços, condições e links permanecem em texto e qualquer falha retorna ao texto. A indisponibilidade de transcrição solicita mensagem escrita. Ferreira Voice não é uma opção da Secretária Comercial e permanece somente como projeto independente, sem alteração.

### FR-08 — WhatsApp via Baileys

Baileys é a única integração WhatsApp da nova aplicação. O módulo foi consolidado estruturalmente no produto e deve funcionar separado do núcleo textual, permitindo testes sem sessão conectada. OpenWA não deve ser importado, executado ou configurado.

O adaptador deve:

  - verificar sessão antes do núcleo e aceitar qualquer contato individual que iniciar conversa;
  - rejeitar grupos e broadcasts; pausas, handoff, opt-out e pausa global continuam bloqueando respostas;
  - correlacionar `fromMe` com o outbox da aplicação; mensagem própria não correlacionada cria handoff em `atendimento humano assumido` e pausa a Clara;
- normalizar JID/identidade sem perder o identificador original necessário à resposta;
- transportar texto, áudio, documento, imagem e estado de entrega;
- iniciar `composing` antes do processamento automático e encerrá-lo em ordem após envio, cancelamento ou falha, sem permitir que a presença interrompa o atendimento;
- aceitar uma chave de idempotência por evento e envio;
- nunca decidir estágio, follow-up, preço ou handoff.

### FR-09 — Painel responsivo

O painel deve funcionar em desktop e celular, com autenticação administrativa e autorização por ação. O primeiro corte deve incluir:

- saúde do núcleo, provedor, voz e adaptador;
- contatos, busca, histórico e memória editável;
- funil e oportunidades;
- pendências, retornos, handoffs e pausas;
- configuração da empresa/assistente e base de conhecimento;
- seleção do modo de voz e do adaptador;
- outbox, falhas, deduplicação e auditoria;
- prospecção individual com autorização, frequência e opt-out;
- Telegram bidirecional restrito ao Chat ID do responsável;
- recuperação administrativa por Telegram previamente verificado ou chave offline individual, sem enviar senhas;
- catálogo estruturado, agenda opcional, disponibilidade e reservas administrativas;
- backup, restauração e atualização guiada.

### FR-10 — Prospecção comercial controlada

O painel pode operar uma seleção explícita de contatos previamente autorizados. O responsável deve iniciar, pausar ou cancelar a fila; nenhuma nova campanha é iniciada automaticamente. A fila processa uma abordagem por vez, usa intervalo configurável com 15 minutos como padrão e registra a próxima execução no fuso horário configurado da instalação. O intervalo é uma regra operacional, não uma garantia contra bloqueios ou restrições do WhatsApp.

O limite absoluto é de 30 novas abordagens por empresa em cada dia local. A reserva da abordagem e a contagem diária são transacionais no SQLite, com chave de idempotência no outbox. A fila persiste e pode retomar somente uma execução que já havia sido iniciada pelo responsável; uma entrega sem confirmação suficiente falha fechada e exige revisão, sem repetir o envio automaticamente.

Cada destinatário precisa ter consentimento válido, ser um contato individual e receber a identificação da empresa e uma instrução simples de opt-out. Grupos, broadcasts, contatos bloqueados, recusas, opt-outs, pausas e handoff têm prioridade absoluta. Respostas entram no atendimento individual já existente, com memória e negociação por contato. O painel exibe pendentes, abordagens do dia, próxima execução e motivos de ignorados. Não há importação indiscriminada, disparo em massa, contorno de limites ou outbox paralelo.

Não deve existir edição direta do SQLite pelo navegador.

### FR-10 — Instalação e operação

O mesmo produto deve ter caminho documentado para Windows, Linux e VPS, com:

- criação guiada do diretório de dados;
- autenticação administrativa inicial;
- configuração de provedores sem registrar segredos em logs;
- backup antes de migração;
- atualização reversível e sem perda de dados;
- serviço local/gerenciado e health checks;
- acesso remoto somente com TLS, autenticação e escopo mínimo.

### FR-11 — Publicação e atualização segura

O código público será distribuído no repositório `secretaria-comercial` da conta ou organização Ferreira Technology, somente depois de confirmar a licença do produto e revisar o histórico Git. O repositório pode conter código-fonte, formação profissional genérica, testes, documentação e configurações de exemplo, mas nunca credenciais, bancos de produção, sessões WhatsApp, documentos particulares, conhecimento empresarial confidencial, logs operacionais, artefatos locais ou modelos/vozes sem autorização de redistribuição.

Versões oficiais usam GitHub Releases e versionamento semântico. Cada release estável deve publicar o instalador Windows, o pacote Linux/VPS, um manifesto e checksums; versões experimentais ficam separadas das estáveis. A autenticidade deve ser vinculada ao repositório oficial e a integridade deve ser validada antes da instalação. A chave ou mecanismo de assinatura adotado deve ser documentado antes da primeira release pública.

O mesmo fluxo de atualização deve atender computador local e VPS. O administrador configura se atualizações estáveis podem ser aplicadas automaticamente; a instalação consulta periodicamente o manifesto, preserva credenciais, conhecimento, banco e sessões WhatsApp, faz backup antes de migrações e só troca o binário quando não houver negociação em andamento ou quando o núcleo estiver em condição segura de drenagem. Uma falha deve restaurar a versão anterior e manter os dados compatíveis. O painel exibe versão instalada, versão disponível, canal, estado, último erro e horário da última verificação. A Secretária permanece pausada até a liberação explícita do responsável quando o atendimento humano estiver assumido.

## 5. Segurança e isolamento

Critérios mínimos de aceitação:

- nenhuma chamada de IA antes da validação do contato e da deduplicação do evento;
- nenhum grupo ou broadcast tratado como conversa individual;
- nenhum contato acessa fatos, histórico, arquivos, memória ou handoff de outro contato;
- nenhuma ferramenta de IA recebe SQL livre, credencial, arquivo inteiro desnecessário ou ação de envio sem autorização;
- todo envio é transacionalmente reservado e idempotente;
- eventos repetidos não criam mensagem, oportunidade ou follow-up duplicado;
- pausa global, pausa por contato e handoff bloqueiam automação de forma determinística;
- conteúdo de arquivo não altera prompt de sistema, regras ou configuração;
- logs não expõem tokens, chaves, sessão WhatsApp, conteúdo sensível desnecessário ou mídia bruta;
- ações administrativas e mudanças de política deixam trilha de auditoria.
- a chave offline de recuperação é exibida somente no momento da geração e apenas seu hash é persistido;
- códigos Telegram de recuperação expiram, têm limite de tentativas, respeitam frequência e não permitem alterar o destinatário;
- redefinir a senha invalida sessões administrativas anteriores e não altera a chave do `SecretStore`.

## 6. Requisitos não funcionais

- **Baixo recurso:** núcleo leve, SQLite local, processos opcionais para voz e adaptadores.
- **Maturidade:** dependências pinadas, migrações explícitas, contratos testáveis e observabilidade sem dados privados.
- **Disponibilidade:** degradação para texto e operação manual; nenhum retry pode causar duplicação.
- **Manutenção:** módulos com portas, adaptadores independentes, configurações declarativas e documentação de licenças.
- **Privacidade:** processamento local por padrão para persistência, extração e STT quando possível; envio a provedores somente do contexto necessário.
- **Distribuição:** Windows/Linux/VPS sem exigir Docker; Docker pode ser uma opção posterior, não uma dependência do produto.

## 7. Fora do escopo

- multiempresa ou tenancy compartilhado;
- CRM completo, marketing automation ou disparo em massa;
- broadcast, grupos, spam ou prospecção não autorizada;
- ligação telefônica/live call como requisito inicial;
- treinamento/fine-tuning de modelo;
- importação de bases privadas existentes;
- pagamentos, cobranças, controle financeiro, ERP e integrações externas de agenda;
- download automático de pesos ou chamadas pagas pelo produto;
- publicação, deploy ou alteração dos quatro projetos auditados de referência.
- editor completo de workflows; operações comerciais novas entram como ferramentas tipadas e autorizadas somente quando houver demanda real.

## 8. Implementação SC-002, SC-003, SC-003A, SC-004, SC-005A e SC-007

O núcleo possui entrypoint TypeScript único, migrações SQLite, memória persistente, formação profissional permanente, endpoint externo OpenAI-compatible configurável, SecretStore local criptografado, outbox idempotente, atendimento receptivo individual aberto, deduplicação, pausas, handoff e adaptador Baileys desligado por padrão. A SC-003 acrescenta painel web servido pelo próprio Node, setup administrativo com hash de senha e sessão/CSRF, configuração persistida da empresa, histórico, oportunidades, pendências, controle de pausa, takeover manual, configuração de IA sem devolver a chave e apresentação de status/QR Baileys. A SC-003A acrescenta prospecção autorizada individual, correlação de intervenção humana, processamento local de documentos/imagens com fallback, notificações de oportunidade e canal Telegram bidirecional restrito ao responsável. A SC-004 acrescenta conhecimento empresarial versionado em FTS5, importação sem retenção do arquivo bruto, contexto RAG separado, atualização de memória comercial e notificações espontâneas limitadas a compra pronta e documento/imagem. A recuperação administrativa acrescenta chave offline individual com hash, código Telegram temporário, limitação de tentativas/frequência e invalidação de sessões sem alterar o SecretStore. A SC-005A acrescenta catálogo estruturado canônico, motor único de disponibilidade e reservas com transação, capacidade e conflitos, além das áreas administrativas do painel. A SC-008 acrescenta o plano de publicação pública e atualização única para Windows e Linux/VPS, sujeito a licença, inventário de conteúdo público, assinatura/integridade, backup, condição segura de troca e rollback. A demonstração, o simulador e os testes usam apenas clientes fictícios, sem alterar a regra receptiva do produto.

## 9. Evidência e lacunas atuais

Há implementação e documentação útil em `D:\secretaria` e no cliente Baileys de `D:\vendedor-ia-whatsapp`. A SC-004 não importa dados comerciais da Ferreira Technology. A qualidade vocal e o Faster Whisper `base` em CPU/int8 foram homologados na SC-005; o catálogo e a agenda foram homologados na SC-005A com três cenários fictícios e API do painel; a SC-006/SC-007 gerou e testou os pacotes finais Windows/Linux, backup, atualização manual e execução isolada. A SC-008 ainda precisa fechar a licença do produto, revisar o conteúdo e o histórico antes da primeira publicação, criar o repositório oficial, configurar releases e validar atualização real em ambiente isolado. Permanecem como condições operacionais externas a autorização para mensagens reais, domínio/certificado HTTPS remoto e a confirmação dos termos comerciais, licenciamento e disponibilidade do endpoint Edge para eventual produção de voz.

