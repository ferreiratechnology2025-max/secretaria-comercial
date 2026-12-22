(() => {
  "use strict";

  const state = {
    csrf: "",
    setupRequired: true,
    authSubmitting: false,
    currentView: "overview",
    selectedContact: "",
    summary: undefined,
    onboarding: undefined,
    config: undefined,
    contacts: [],
    opportunities: [],
    prospecting: [],
    prospectingQueue: { state: "idle", intervalMinutes: 15, items: [] },
    pending: [],
    outbox: [],
    notifications: [],
    knowledge: { entries: [], documents: [], summary: {} },
    catalog: [],
    agenda: { settings: {}, resources: [], rules: [], exceptions: [], reservations: [] },
  };

  let liveRefreshTimer;
  let liveRefreshInFlight = false;

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function setText(selector, value) {
    const element = $(selector);
    if (element) element.textContent = value == null ? "" : String(value);
  }

  function showToast(message, error = false) {
    const toast = $("#toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.toggle("error", error);
    toast.classList.add("show");
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => toast.classList.remove("show"), 3600);
  }

  async function request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (options.body && typeof options.body !== "string") {
      headers.set("Content-Type", "application/json");
      options = { ...options, body: JSON.stringify(options.body) };
    }
    if (state.csrf && options.method && options.method !== "GET") {
      headers.set("X-Secretaria-CSRF", state.csrf);
    }
    const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
    const raw = await response.text();
    let data = {};
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = { error: raw || "resposta_invalida" };
    }
    if (response.status === 401 && !path.startsWith("/api/auth/")) {
      showAuth(state.setupRequired, { clearPassword: true });
    }
    if (!response.ok) {
      const error = new Error(data.error || `http_${response.status}`);
      error.status = response.status;
      error.payload = data;
      throw error;
    }
    return data;
  }

  function setAuthFeedback(message = "", error = false, pending = false) {
    const element = $("#auth-feedback");
    if (!element) return;
    element.textContent = message;
    element.classList.toggle("error", error);
    element.classList.toggle("pending", pending);
  }

  function setRecoveryFeedback(message = "", error = false, pending = false) {
    const element = $("#recovery-feedback");
    if (!element) return;
    element.textContent = message;
    element.classList.toggle("error", error);
    element.classList.toggle("pending", pending);
  }

  function resetRecoveryPasswordToggle() {
    const password = document.querySelector('#recovery-form input[name="password"]');
    const toggle = $("#recovery-password-toggle");
    if (password) password.type = "password";
    if (toggle) {
      toggle.textContent = "Mostrar";
      toggle.setAttribute("aria-label", "Mostrar nova senha");
      toggle.setAttribute("aria-pressed", "false");
    }
  }

  function toggleRecoveryPasswordVisibility() {
    const password = document.querySelector('#recovery-form input[name="password"]');
    const toggle = $("#recovery-password-toggle");
    if (!password || !toggle) return;
    const visible = password.type === "text";
    password.type = visible ? "password" : "text";
    toggle.textContent = visible ? "Mostrar" : "Ocultar";
    toggle.setAttribute("aria-label", visible ? "Mostrar nova senha" : "Ocultar nova senha");
    toggle.setAttribute("aria-pressed", String(!visible));
  }

  function resetPasswordToggle() {
    const password = document.querySelector('#auth-form input[name="password"]');
    const toggle = $("#auth-password-toggle");
    if (password) password.type = "password";
    if (toggle) {
      toggle.textContent = "Mostrar";
      toggle.setAttribute("aria-label", "Mostrar senha");
      toggle.setAttribute("aria-pressed", "false");
    }
  }

  function togglePasswordVisibility() {
    const password = document.querySelector('#auth-form input[name="password"]');
    const toggle = $("#auth-password-toggle");
    if (!password || !toggle) return;
    const visible = password.type === "text";
    password.type = visible ? "password" : "text";
    toggle.textContent = visible ? "Mostrar" : "Ocultar";
    toggle.setAttribute("aria-label", visible ? "Mostrar senha" : "Ocultar senha");
    toggle.setAttribute("aria-pressed", String(!visible));
  }

  function setAuthSubmitting(submitting) {
    state.authSubmitting = submitting;
    const button = $("#auth-submit");
    if (!button) return;
    button.disabled = submitting;
    button.setAttribute("aria-busy", String(submitting));
    if (submitting) setText("#auth-submit", state.setupRequired ? "Criando acesso…" : "Entrando…");
    else setText("#auth-submit", state.setupRequired ? "Criar acesso e começar" : "Entrar no painel");
  }

  function showAuth(setupRequired, options = {}) {
    stopLiveRefresh();
    state.setupRequired = Boolean(setupRequired);
    $("#auth-screen")?.classList.remove("hidden");
    $("#app-screen")?.classList.add("hidden");
    $("#auth-form")?.classList.remove("hidden");
    $("#auth-recovery")?.classList.add("hidden");
    $("#auth-recovery-key")?.classList.add("hidden");
    $("#auth-recovery-link")?.classList.toggle("hidden", state.setupRequired);
    const setupFields = $("#setup-fields");
    setupFields?.classList.toggle("hidden", !state.setupRequired);
    setupFields?.querySelectorAll("input").forEach((input) => {
      input.disabled = !state.setupRequired;
      input.required = state.setupRequired;
    });
    setText("#auth-eyebrow", state.setupRequired ? "PRIMEIRO ACESSO" : "ACESSO ADMINISTRATIVO");
    setText("#auth-title", state.setupRequired ? "Conheça sua nova secretária." : "Entre na operação");
    setText(
      "#auth-copy",
      state.setupRequired
        ? "Sua secretária já sabe vender. Apresente sua empresa e prepare-a para começar a trabalhar."
        : "Use a senha administrativa desta instalação para abrir o painel local.",
    );
    setAuthSubmitting(false);
    setAuthFeedback("");
    const password = document.querySelector('#auth-form input[name="password"]');
    if (password) {
      if (options.clearPassword === true || state.setupRequired) password.value = "";
      password.setAttribute("autocomplete", state.setupRequired ? "new-password" : "current-password");
    }
    resetPasswordToggle();
    const recoveryForm = $("#recovery-form");
    if (recoveryForm) recoveryForm.reset();
    setRecoveryFeedback("");
    resetRecoveryPasswordToggle();
  }

  function showRecovery() {
    stopLiveRefresh();
    state.setupRequired = false;
    $("#auth-screen")?.classList.remove("hidden");
    $("#app-screen")?.classList.add("hidden");
    $("#auth-form")?.classList.add("hidden");
    $("#auth-recovery-link")?.classList.add("hidden");
    $("#auth-recovery-key")?.classList.add("hidden");
    $("#auth-recovery")?.classList.remove("hidden");
    setText("#auth-eyebrow", "RECUPERAÇÃO DE ACESSO");
    setText("#auth-title", "Recupere seu acesso.");
    setText("#auth-copy", "Escolha uma forma segura de confirmar sua identidade.");
    const form = $("#recovery-form");
    if (form) form.reset();
    setRecoveryFeedback("");
    resetRecoveryPasswordToggle();
    $("#recovery-code")?.focus();
  }

  function showRecoveryKeyNotice(recoveryKey) {
    stopLiveRefresh();
    state.setupRequired = false;
    $("#auth-screen")?.classList.remove("hidden");
    $("#app-screen")?.classList.add("hidden");
    $("#auth-form")?.classList.add("hidden");
    $("#auth-recovery")?.classList.add("hidden");
    $("#auth-recovery-link")?.classList.add("hidden");
    $("#auth-recovery-key")?.classList.remove("hidden");
    setText("#auth-eyebrow", "ACESSO CRIADO");
    setText("#auth-title", "Guarde sua chave offline.");
    setText("#auth-copy", "Antes de entrar, salve a chave de recuperação em local seguro.");
    setText("#auth-recovery-key-value", recoveryKey);
    setText("#auth-recovery-key-feedback", "");
  }

  async function copyRecoveryKey(valueSelector, feedbackSelector) {
    const value = $(valueSelector)?.textContent?.trim();
    if (!value) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const helper = document.createElement("textarea");
        helper.value = value;
        helper.style.position = "fixed";
        helper.style.opacity = "0";
        document.body.appendChild(helper);
        helper.select();
        document.execCommand("copy");
        helper.remove();
      }
      setText(feedbackSelector, "Chave copiada. Guarde-a fora deste computador.");
    } catch {
      setText(feedbackSelector, "Não foi possível copiar automaticamente. Selecione a chave e copie manualmente.");
    }
  }

  function downloadRecoveryKey(valueSelector) {
    const value = $(valueSelector)?.textContent?.trim();
    if (!value) return;
    const blob = new Blob([`Chave de recuperação da Secretária Comercial\n\n${value}\n`], { type: "text/plain;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "chave-recuperacao-secretaria-comercial.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function requestTelegramRecovery() {
    const button = $("#recovery-telegram-request");
    if (button) button.disabled = true;
    setRecoveryFeedback("Verificando o Telegram cadastrado…", false, true);
    try {
      const data = await request("/api/auth/recovery/telegram/request", { method: "POST", body: {} });
      setRecoveryFeedback(`Código enviado ao Telegram do responsável. Ele vale por ${Math.round((data.expiresInSeconds || 300) / 60)} minutos.`);
      $("#recovery-code")?.focus();
    } catch (error) {
      const message = error.message === "telegram_recovery_unavailable"
        ? "O Telegram do responsável ainda não foi verificado para recuperação. Use a chave offline."
        : error.message === "recovery_rate_limited"
          ? `Aguarde ${error.payload?.retryAfterSeconds || 60} segundos antes de solicitar outro código.`
          : "Não foi possível enviar o código ao Telegram verificado. Tente a chave offline ou aguarde e tente novamente.";
      setRecoveryFeedback(message, true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function submitRecovery(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(form.elements.code?.value || "").trim();
    const recoveryKey = String(form.elements.recoveryKey?.value || "").trim();
    const password = String(form.elements.password?.value || "");
    const confirmation = String(form.elements.passwordConfirmation?.value || "");
    if (code && recoveryKey) {
      setRecoveryFeedback("Informe o código do Telegram ou a chave offline, não os dois.", true);
      return;
    }
    if (!code && !recoveryKey) {
      setRecoveryFeedback("Informe o código recebido no Telegram ou sua chave offline.", true);
      return;
    }
    if (password.length < 8) {
      setRecoveryFeedback("Use uma nova senha com pelo menos 8 caracteres.", true);
      return;
    }
    if (password !== confirmation) {
      setRecoveryFeedback("As novas senhas não coincidem.", true);
      return;
    }
    const button = $("#recovery-submit");
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
    }
    setRecoveryFeedback("Validando a recuperação e atualizando o acesso…", false, true);
    try {
      const data = await request("/api/auth/recovery/reset", {
        method: "POST",
        body: { method: code ? "telegram" : "offline_key", code, recoveryKey, password, passwordConfirmation: confirmation },
      });
      state.csrf = typeof data.csrf === "string" ? data.csrf : "";
      state.setupRequired = false;
      try { window.sessionStorage.setItem("secretaria_auth_notice", "Senha redefinida. As sessões anteriores foram encerradas."); } catch { /* aviso visual */ }
      window.location.replace("/");
    } catch (error) {
      const message = error.message === "recovery_code_invalid_or_expired" || error.message === "recovery_code_invalid"
        ? "Código inválido ou expirado. Solicite um novo código e tente novamente."
        : error.message === "recovery_code_locked"
          ? "Esse código foi bloqueado após tentativas inválidas. Solicite outro código."
          : error.message === "recovery_key_invalid"
            ? "Chave de recuperação inválida. Confira a cópia salva ou gere uma nova após entrar por outro método."
            : error.message === "recovery_recipient_changed"
              ? "O destinatário do Telegram mudou. A recuperação foi cancelada por segurança."
              : error.message === "password_confirmation_mismatch"
                ? "As novas senhas não coincidem."
                : "Não foi possível concluir a recuperação. Tente novamente sem fechar o painel.";
      setRecoveryFeedback(message, true);
    } finally {
      if (button) {
        button.disabled = false;
        button.setAttribute("aria-busy", "false");
      }
    }
  }

  function showApp() {
    $("#auth-screen")?.classList.add("hidden");
    $("#app-screen")?.classList.remove("hidden");
  }

  function stopLiveRefresh() {
    if (liveRefreshTimer) window.clearInterval(liveRefreshTimer);
    liveRefreshTimer = undefined;
    liveRefreshInFlight = false;
  }

  function startLiveRefresh() {
    stopLiveRefresh();
    liveRefreshTimer = window.setInterval(async () => {
      if (state.setupRequired || liveRefreshInFlight) return;
      liveRefreshInFlight = true;
      try {
        await refreshLiveState();
      } catch {
        // The next cycle will reflect a transient panel or session failure.
      } finally {
        liveRefreshInFlight = false;
      }
    }, 3000);
  }

  function consumeAuthNotice() {
    try {
      const notice = window.sessionStorage.getItem("secretaria_auth_notice");
      if (!notice) return;
      window.sessionStorage.removeItem("secretaria_auth_notice");
      showToast(notice);
    } catch { /* aviso visual não deve impedir a entrada */ }
  }

  function setBadge(selector, label, kind) {
    const element = $(selector);
    if (!element) return;
    element.textContent = label;
    element.className = `badge badge-${kind}`;
  }

  function aiPresentation(ai) {
    if (!ai || !ai.baseUrl || !ai.model || !ai.keyPresent) {
      return { label: "IA aguardando configuração", kind: "warn", detail: "Informe URL, chave e modelo." };
    }
    if (ai.lastTestStatus === "passed") return { label: "IA conectada", kind: "good", detail: "Conexão testada" };
    if (ai.lastTestStatus === "failed") return { label: "IA desconectada", kind: "danger", detail: ai.lastTestError || "Teste malsucedido." };
    return { label: "IA aguardando teste", kind: "warn", detail: "Salve e teste a conexão." };
  }

  function aiRequestError(error) {
    const messages = {
      ai_url_invalid: "URL da API inválida.",
      ai_model_required: "Informe o identificador do modelo.",
    };
    return messages[error] || error || "Não foi possível salvar a configuração.";
  }

  function whatsappPresentation(whatsapp) {
    const stateName = whatsapp?.state || "stopped";
    const labels = {
      disabled: "WhatsApp desconectado",
      stopped: "WhatsApp desconectado",
      starting: "WhatsApp iniciando",
      qr_ready: "QR aguardando leitura",
      connected: "WhatsApp conectado",
      disconnected: "WhatsApp desconectado",
      expired: "Sessão WhatsApp expirada",
      failed: "WhatsApp com falha",
    };
    const kind = stateName === "connected" ? "good" : ["failed", "disconnected", "expired", "stopped", "disabled"].includes(stateName) ? "danger" : ["starting", "qr_ready"].includes(stateName) ? "warn" : "neutral";
    return { label: labels[stateName] || stateName, kind, stateName };
  }

  function whatsappReason(reason) {
    const messages = {
      whatsapp_recipient_unverified: "O WhatsApp não confirmou o destinatário.",
      whatsapp_not_connected: "A sessão do WhatsApp não está conectada.",
      whatsapp_send_unconfirmed: "O WhatsApp não confirmou o envio.",
      whatsapp_send_disabled: "O envio está bloqueado pela autorização do painel.",
      contact_identity_unconfirmed: "O WhatsApp não confirmou o telefone deste contato.",
      groups_not_supported: "Grupos e listas de transmissão não são atendidos.",
      connection_closed: "A conexão foi encerrada e aguarda reconexão.",
      whatsapp_start_failed: "Não foi possível iniciar a conexão.",
      baileys_start_failed: "Não foi possível iniciar a conexão.",
      whatsapp_message_processing_failed: "Não foi possível processar a mensagem recebida.",
      init_query_timeout: "O WhatsApp demorou para responder durante a inicialização.",
      bad_request: "O WhatsApp recusou a solicitação.",
      "bad-request": "O WhatsApp recusou a solicitação.",
    };
    if (!reason) return "";
    return messages[reason] || String(reason).replaceAll("_", " ");
  }

  function deliveryLabel(item) {
    const state = item?.deliveryState || item?.metadata?.deliveryState || "generated";
    const labels = {
      generated: "Gerada",
      pending: "Aguardando envio",
      sent: "Enviada ao WhatsApp",
      delivered: "Entregue",
      failed: "Falha no envio",
    };
    if (state === "failed" && (item?.lastError || item?.metadata?.error)) {
      return `${labels.failed}: ${whatsappReason(item.lastError || item.metadata.error)}`;
    }
    return labels[state] || labels.generated;
  }

  function telegramPresentation(telegram) {
    const stateName = telegram?.state || "stopped";
    const labels = { disabled: "Telegram desabilitado", stopped: "Telegram desligado", starting: "Telegram iniciando", connected: "Telegram conectado", disconnected: "Telegram desconectado", failed: "Telegram com falha" };
    const kind = stateName === "connected" ? "good" : ["failed", "disconnected"].includes(stateName) ? "danger" : stateName === "starting" ? "warn" : "neutral";
    return { label: labels[stateName] || stateName, kind, stateName };
  }

  function automaticPresentation(automatic) {
    const stateName = automatic?.state || "blocked";
    const labels = {
      active: "Atendimento automático autorizado",
      blocked: "Atendimento automático bloqueado",
      waiting: automatic?.label || "Atendimento automático aguardando configuração",
      paused: "Atendimento automático pausado",
    };
    const kind = stateName === "active" ? "good" : stateName === "blocked" || stateName === "paused" ? "danger" : "warn";
    return { label: labels[stateName] || automatic?.label || stateName, kind, stateName, detail: automatic?.detail || "" };
  }

  function renderSummary() {
    const summary = state.summary;
    const counts = summary?.counts || {};
    const rawAI = summary?.ai || state.config?.ai;
    const ai = aiPresentation(rawAI);
    const whatsapp = whatsappPresentation(summary?.whatsapp || state.config?.whatsapp);
    const telegram = telegramPresentation(summary?.telegram || state.config?.telegram);
    const automatic = automaticPresentation(summary?.automatic || state.config?.automatic);
    const update = summary?.update || state.config?.update;
    setText("#metric-contacts", counts.contacts || 0);
    setText("#metric-opportunities", state.opportunities.length);
    setText("#metric-messages", counts.messages || 0);
    setText("#metric-outbox", counts.pendingOutbox || 0);
    setText("#sidebar-company", summary?.company || state.config?.company?.companyName || "Empresa não configurada");
    setText("#sidebar-ai-label", ai.label);
    $("#sidebar-ai-dot")?.classList.toggle("status-dot-safe", ai.kind === "good");
    setBadge("#ai-badge", ai.label, ai.kind);
    setBadge("#whatsapp-badge", whatsapp.label, whatsapp.kind);
    setBadge("#telegram-badge", telegram.label, telegram.kind);
    setBadge("#automatic-badge", automatic.label, automatic.kind);
    setText("#global-pause-button", summary?.globalPaused ? "Retomar automação" : "Pausar automação");
    const banner = $("#mode-banner");
    if (banner) {
      banner.classList.toggle("hidden", false);
      const title = banner.querySelector("strong");
      const copy = banner.querySelector(".mode-copy > span");
      if (title) title.textContent = ai.kind === "good" ? "Conexões verificadas" : "Operação protegida";
      if (copy) copy.textContent = ai.kind === "good"
        ? "A IA foi testada. O envio ainda depende do estado do WhatsApp e das autorizações configuradas."
        : "Configure e teste a IA; conexões e envios permanecem sob controle explícito.";
    }
    const health = $("#health-list");
    if (health) {
      const accessMode = "contatos individuais abertos";
      health.innerHTML = [
        ["Dados", "salvos localmente"],
        ["Inteligência", ai.detail],
        ["Acesso receptivo", accessMode],
        ["Atendimento automático", automatic.label],
        ["WhatsApp", whatsapp.label.replace("WhatsApp ", "")],
        ["Telegram", telegram.label.replace("Telegram ", "")],
        ["Autorização de envio", automatic.sendAuthorized === true ? "autorizado no painel" : "bloqueada no painel"],
        ["Atualização", update ? `${update.currentVersion} · ${update.state}` : "não verificada"],
      ].map(([label, value]) => `<div class="health-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
    }
    renderOnboarding(summary?.onboarding);
  }

  function renderOnboarding(onboarding) {
    const panel = $("#onboarding-panel");
    if (!panel || !onboarding) return;
    const steps = onboarding.steps || [];
    const operationStarted = Boolean(onboarding.operationStartedAt);
    const missingEssential = steps.filter((step) => step.essential && !step.completed).map((step) => step.title);
    setText("#onboarding-title", operationStarted ? "Sua operação está pronta." : "Prepare sua secretária para começar.");
    setText("#onboarding-copy", operationStarted
      ? "As configurações continuam revisáveis. O progresso abaixo reflete o estado real desta instalação."
      : "As etapas abaixo usam as configurações reais da instalação e podem ser retomadas a qualquer momento.");
    setText("#onboarding-progress-label", `${onboarding.completedCount || 0} de ${onboarding.total || 7} etapas`);
    const progress = $("#onboarding-progress-bar");
    if (progress) progress.style.width = `${onboarding.percent || 0}%`;
    const list = $("#onboarding-steps");
    if (list) {
      list.innerHTML = steps.map((step, index) => {
        const status = step.completed ? "Concluída" : step.id === "telegram" ? "Opcional" : "Pendente";
        const statusClass = step.completed ? "complete" : step.id === "telegram" ? "optional" : "pending";
        const button = step.id === "launch"
          ? operationStarted
            ? '<button class="text-button" data-go-view="conversations">Abrir conversas</button>'
            : `<button class="button button-small button-primary" data-onboarding-start type="button"${onboarding.essentialReady ? "" : " disabled"}>${onboarding.essentialReady ? "Começar a trabalhar" : "Complete os essenciais"}</button>`
          : `<button class="text-button" data-onboarding-view="${escapeHtml(step.view || "settings")}" data-onboarding-anchor="${escapeHtml(step.anchor || "")}">${step.completed ? "Revisar" : "Configurar"}</button>`;
        return `<div class="onboarding-step ${step.completed ? "is-complete" : ""}"><span class="onboarding-step-number">${index + 1}</span><span class="onboarding-step-status ${statusClass}" aria-hidden="true"></span><div class="onboarding-step-copy"><strong>${escapeHtml(step.title)}</strong><span>${escapeHtml(step.description)}</span></div><span class="onboarding-step-state ${statusClass}">${status}</span><span class="onboarding-step-action">${button}</span></div>`;
      }).join("");
    }
    setText("#onboarding-status-title", operationStarted
      ? "A operação foi iniciada."
      : onboarding.essentialReady
        ? "Requisitos essenciais concluídos."
        : "Ainda falta preparar o essencial.");
    setText("#onboarding-status-copy", operationStarted
      ? onboarding.telegramOptionalMissing
        ? "O Telegram continua opcional para o atendimento básico, mas sem ele as notificações comerciais não serão entregues."
        : "Você pode revisar qualquer etapa e continuar atendendo normalmente."
      : onboarding.essentialReady
        ? onboarding.telegramOptionalMissing
          ? "Você já pode começar. Conecte o Telegram depois para receber as notificações comerciais autorizadas."
          : "Tudo pronto para iniciar a operação."
        : `Complete: ${missingEssential.slice(0, 2).join(" e ")}${missingEssential.length > 2 ? " e outras etapas essenciais" : ""}.`);
    const start = $("#onboarding-start");
    if (start) {
      start.disabled = operationStarted || !onboarding.essentialReady;
      start.textContent = operationStarted ? "Operação iniciada" : onboarding.essentialReady ? "Começar a trabalhar" : "Complete os requisitos essenciais";
    }
  }

  function contactLabel(contact) {
    return contact?.label || "Cliente não identificado";
  }

  function contactLabelForId(contactId, fallback) {
    const contact = state.contacts.find((item) => item.contactId === contactId);
    return contact ? contactLabel(contact) : fallback || "Cliente não identificado";
  }

  function initials(value) {
    const parts = String(value || "?").trim().split(/\s+/).filter(Boolean);
    return (parts.slice(0, 2).map((part) => part[0]).join("") || "?").toUpperCase();
  }

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.valueOf())) return String(value);
    return date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  function renderRecent() {
    const element = $("#recent-conversations");
    if (!element) return;
    const contacts = state.contacts.slice(0, 5);
    if (!contacts.length) {
      element.className = "recent-list empty-state";
      element.textContent = "Ainda não há conversas iniciadas por contatos.";
      return;
    }
    element.className = "recent-list";
    element.innerHTML = contacts.map((contact) => `<button class="recent-item" data-select-contact="${escapeHtml(contact.contactId)}">
      <span class="avatar">${escapeHtml(initials(contactLabel(contact)))}</span>
      <span class="item-copy"><strong>${escapeHtml(contactLabel(contact))}</strong><span>${escapeHtml(contact.need || `${contact.messageCount} mensagem(ns)`)}</span></span>
      <span class="item-time">${escapeHtml(formatDate(contact.lastMessageAt))}</span>
    </button>`).join("");
  }

  function renderContacts() {
    const element = $("#contacts-list");
    if (!element) return;
    if (!state.contacts.length) {
      element.className = "contacts-list empty-state";
      element.textContent = "Nenhum contato atendido ainda.";
      return;
    }
    element.className = "contacts-list";
    element.innerHTML = state.contacts.map((contact) => {
      const handoffLabel = contact.handoffState === "awaiting_responsible"
        ? "aguardando responsável"
        : contact.handoffState === "human_assumed"
          ? "humano assumiu"
          : "";
      const flags = [handoffLabel, contact.paused && !contact.handoffState ? "pausado" : ""].filter(Boolean).join(" · ");
      return `<button class="contact-item ${state.selectedContact === contact.contactId ? "selected" : ""}" data-select-contact="${escapeHtml(contact.contactId)}">
        <span class="avatar">${escapeHtml(initials(contactLabel(contact)))}</span>
        <span class="item-copy"><strong>${escapeHtml(contactLabel(contact))}</strong><span>${escapeHtml(flags || contact.stage || "sem estágio")}</span></span>
        <span class="item-time">${escapeHtml(String(contact.messageCount || 0))}</span>
      </button>`;
    }).join("");
  }

  function renderOpportunities() {
    const element = $("#opportunities-table");
    if (!element) return;
    if (!state.opportunities.length) {
      element.className = "table-wrap empty-state";
      element.textContent = "Ainda não há oportunidades registradas.";
      return;
    }
    element.className = "table-wrap";
    element.innerHTML = `<table><thead><tr><th>Contato</th><th>Estágio</th><th>Necessidade</th><th>Próxima ação</th><th>Atualizado</th></tr></thead><tbody>${state.opportunities.map((item) => `<tr>
      <td><button class="text-button" data-select-contact="${escapeHtml(item.contactId)}">${escapeHtml(contactLabelForId(item.contactId))}</button></td>
      <td><span class="stage-pill">${escapeHtml(item.stage || "não informado")}</span></td>
      <td>${escapeHtml(item.need || "—")}</td>
      <td>${escapeHtml(item.nextAction || "—")}</td>
      <td>${escapeHtml(formatDate(item.updatedAt))}</td>
    </tr>`).join("")}</tbody></table>`;
  }

  function renderPending() {
    const pending = $("#pending-list");
    const outbox = $("#outbox-list");
    if (pending) {
      if (!state.pending.length) {
        pending.className = "empty-state";
        pending.textContent = "Nenhuma pendência aberta.";
      } else {
        pending.className = "recent-list";
        pending.innerHTML = state.pending.map((item) => `<div class="recent-item"><span class="avatar">◷</span><span class="item-copy"><strong>${escapeHtml(contactLabelForId(item.contactId))}</strong><span>${escapeHtml(item.content)}</span></span><span class="item-time">${escapeHtml(item.dueAt ? formatDate(item.dueAt) : "sem prazo")}</span></div>`).join("");
      }
    }
    if (outbox) {
      if (!state.outbox.length) {
        outbox.className = "empty-state";
        outbox.textContent = "Nenhuma saída registrada.";
      } else {
        outbox.className = "recent-list";
        outbox.innerHTML = state.outbox.slice(0, 8).map((item) => `<div class="recent-item"><span class="avatar">→</span><span class="item-copy"><strong>${escapeHtml(contactLabelForId(item.contactId))}</strong><span>${escapeHtml(item.content)}</span></span><span class="item-time">${escapeHtml(deliveryLabel(item))}</span></div>`).join("");
      }
    }
  }

  function renderProspecting() {
    const queue = state.prospectingQueue || { state: "idle", intervalMinutes: 15, items: [] };
    const stateLabels = { idle: "parada", running: "em execução", paused: "pausada", cancelled: "cancelada" };
    const queueStatusLabels = { pending: "pendente", processing: "processando", completed: "concluída", skipped: "ignorada", cancelled: "cancelada" };
    const reasonLabels = {
      contact_replied: "o contato respondeu",
      opted_out: "opt-out registrado",
      consent_not_authorized: "consentimento ausente",
      target_paused: "contato recusou ou está pausado",
      target_replied: "o contato já respondeu",
      group_or_broadcast: "grupo ou broadcast bloqueado",
      test_contact: "contato de homologação",
      target_not_found: "contato não encontrado",
      contact_paused: "contato pausado",
      human_handoff_active: "atendimento humano ativo",
      global_pause: "pausa global ativa",
      daily_limit_reached: "limite diário atingido",
      whatsapp_not_ready: "WhatsApp não está pronto",
      delivery_uncertain_requires_review: "entrega sem confirmação; revisão necessária",
      cancelled_by_owner: "cancelada pelo responsável",
    };
    const readableReason = (reason) => reasonLabels[reason] || String(reason || "").replaceAll("_", " ");
    const badge = $("#prospecting-queue-state");
    if (badge) {
      badge.textContent = stateLabels[queue.state] || queue.state || "parada";
      badge.className = `badge ${queue.state === "running" ? "badge-success" : queue.state === "paused" ? "badge-warning" : "badge-neutral"}`;
    }
    const metrics = $("#prospecting-queue-metrics");
    if (metrics) {
      metrics.innerHTML = `<div class="health-row"><span>Pendentes</span><strong>${escapeHtml(queue.pendingCount || 0)}</strong></div><div class="health-row"><span>Abordagens hoje</span><strong>${escapeHtml(queue.approachesToday || 0)}/${escapeHtml(queue.dailyLimit || 30)}</strong></div><div class="health-row"><span>Próxima execução</span><strong>${escapeHtml(queue.nextRunAt ? formatDate(queue.nextRunAt) : "—")}</strong></div>`;
    }
    const interval = $("#prospecting-interval");
    if (interval && document.activeElement !== interval) interval.value = String(queue.intervalMinutes || 15);
    setText("#prospecting-queue-reason", queue.lastReason ? readableReason(queue.lastReason) : "");
    const startButton = $("#prospecting-queue-start");
    const pauseButton = $("#prospecting-queue-pause");
    const cancelButton = $("#prospecting-queue-cancel");
    if (startButton) {
      startButton.textContent = queue.state === "paused" ? "Retomar fila" : "Iniciar fila selecionada";
      startButton.disabled = queue.state === "running";
    }
    if (pauseButton) pauseButton.disabled = queue.state !== "running";
    if (cancelButton) cancelButton.disabled = !["running", "paused"].includes(queue.state);
    const select = $("#prospecting-contact-select");
    if (select) {
      const selected = select.value;
      select.innerHTML = '<option value="">Selecione um cliente cadastrado…</option>' + state.contacts.map((contact) =>
        `<option value="${escapeHtml(contact.contactId)}">${escapeHtml(contactLabel(contact))}</option>`,
      ).join("");
      if (state.contacts.some((contact) => contact.contactId === selected)) select.value = selected;
    }
    const element = $("#prospecting-list");
    if (!element) return;
    if (!state.prospecting.length) {
      element.className = "recent-list empty-state";
      element.textContent = "Nenhum contato de prospecção preparado.";
      return;
    }
    element.className = "recent-list";
    const queueItems = new Map((queue.items || []).map((item) => [String(item.targetId), item]));
    element.innerHTML = state.prospecting.map((target) => {
      const label = contactLabelForId(target.contactId, target.displayName);
      const item = queueItems.get(String(target.id));
      const queueDisabled = item?.queueStatus === "processing" || queue.state === "running";
      const targetDisabled = ["paused", "replied"].includes(target.status) || target.consent !== "authorized";
      const disabled = targetDisabled || queueDisabled;
      const implicitReason = target.consent !== "authorized"
        ? "consent_not_authorized"
        : target.status === "paused"
          ? "target_paused"
          : target.status === "replied"
            ? "target_replied"
            : undefined;
      const queueDetail = item
        ? `fila: ${queueStatusLabels[item.queueStatus] || item.queueStatus}${item.reason ? ` · ${readableReason(item.reason)}` : ""}`
        : implicitReason
          ? `ignorada: ${readableReason(implicitReason)}`
          : "ainda não selecionado";
      const startDisabled = targetDisabled || queue.state === "running";
      return `<div class="recent-item"><label class="check-row"><input type="checkbox" data-prospecting-select="${escapeHtml(target.id)}"${disabled ? " disabled" : ""} /> <span class="avatar">↗</span><span class="item-copy"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(queueDetail)} · ${escapeHtml(target.message)}</span></span></label><span class="item-time"><button class="text-button" data-prospecting-start="${escapeHtml(target.contactId)}"${startDisabled ? " disabled" : ""}>Iniciar individual</button><button class="text-button danger-link" data-prospecting-optout="${escapeHtml(target.contactId)}">opt-out</button></span></div>`;
    }).join("");
  }

  const knowledgeLabels = {
    institutional: "Institucional",
    products_services: "Produtos e serviços",
    benefits_differentials: "Benefícios e diferenciais",
    pricing: "Preços",
    payments_discounts: "Pagamentos e descontos",
    policies_guarantees: "Políticas e garantias",
    deadlines_availability: "Prazos e disponibilidade",
    faq: "Perguntas frequentes",
    campaigns: "Campanhas e promoções",
    novelties: "Novidades",
    documents: "Documento empresarial",
  };

  function knowledgeEntryExpired(entry) {
    if (!entry?.validUntil) return false;
    const end = new Date(`${entry.validUntil}T23:59:59`);
    return !Number.isNaN(end.valueOf()) && end.valueOf() < Date.now();
  }

  function renderKnowledge(knowledge) {
    const element = $("#knowledge-list");
    if (!element) return;
    const data = knowledge || { entries: [], documents: [], summary: {} };
    const entries = data.entries || [];
    const documents = data.documents || [];
    const summary = data.summary || {};
    setBadge("#knowledge-state", entries.length ? `${summary.activeEntries || 0} vigente(s)` : "vazia", entries.length ? "good" : "neutral");
    if (!entries.length && !documents.length) {
      element.className = "knowledge-list empty-state";
      element.textContent = "Nenhum conhecimento empresarial cadastrado.";
      return;
    }
    element.className = "knowledge-list";
    const entryMarkup = entries.map((entry) => {
      const expired = knowledgeEntryExpired(entry);
      const validity = entry.validUntil ? (expired ? `expirou em ${entry.validUntil}` : `até ${entry.validUntil}`) : "sem expiração";
      return `<div class="knowledge-item"><div class="knowledge-item-copy"><strong>${escapeHtml(entry.title)}</strong><span>${escapeHtml(knowledgeLabels[entry.category] || entry.category)} · v${escapeHtml(entry.version)} · ${escapeHtml(validity)} · ${escapeHtml(entry.sourceType === "document" ? "documento" : "manual")} · atualizado ${escapeHtml(formatDate(entry.updatedAt))}</span><p>${escapeHtml(entry.body.slice(0, 190))}${entry.body.length > 190 ? "…" : ""}</p></div><div class="knowledge-item-actions"><button class="text-button" data-knowledge-edit="${escapeHtml(entry.id)}">Editar</button><button class="text-button danger-link" data-knowledge-delete="${escapeHtml(entry.id)}">Excluir</button></div></div>`;
    }).join("");
    const documentMarkup = documents.filter((doc) => doc.status !== "ready").map((doc) => `<div class="knowledge-document-status"><div><strong>${escapeHtml(doc.fileName)}</strong><span>${escapeHtml(doc.status === "failed" ? `Falha: ${doc.error || "não foi possível indexar"}` : "processando…")} · atualizado ${escapeHtml(formatDate(doc.updatedAt))}</span></div></div>`).join("");
    element.innerHTML = entryMarkup + documentMarkup;
  }

  function renderNotifications() {
    const element = $("#notification-list");
    if (!element) return;
    if (!state.notifications.length) {
      element.className = "empty-state";
      element.textContent = "Nenhuma notificação pendente.";
      return;
    }
    element.className = "recent-list";
    element.innerHTML = state.notifications.map((item) =>
      "<div class=\"recent-item\"><span class=\"avatar\">!</span><span class=\"item-copy\"><strong>" +
      escapeHtml(contactLabelForId(item.notification.contactId, item.notification.displayName)) + "</strong><span>" +
      escapeHtml(item.notification.summary) + "</span></span><span class=\"item-time\">" +
      escapeHtml(item.notification.stage) + "</span></div>",
    ).join("");
  }

  function moneyLabel(cents, currency = "BRL") {
    if (cents === undefined || cents === null || cents === "") return "preço não cadastrado";
    try {
      return new Intl.NumberFormat("pt-BR", { style: "currency", currency: currency || "BRL" }).format(Number(cents) / 100);
    } catch {
      return `${currency || "BRL"} ${(Number(cents) / 100).toFixed(2)}`;
    }
  }

  function parseMoneyCents(value) {
    const raw = String(value || "").trim().replace(/[^0-9,.-]/g, "");
    if (!raw) return undefined;
    const normalized = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw;
    const amount = Number(normalized);
    return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : undefined;
  }

  function selectedIds(select) {
    return Array.from(select?.selectedOptions || [])
      .map((option) => Number(option.value))
      .filter((value) => Number.isInteger(value) && value > 0);
  }

  function resourceLabel(resourceId) {
    const resource = (state.agenda?.resources || []).find((item) => Number(item.id) === Number(resourceId));
    return resource ? resource.name : `recurso ${resourceId}`;
  }

  function dayLabel(dayOfWeek) {
    return ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"][Number(dayOfWeek)] || "dia não informado";
  }

  function setFormResult(selector, message, error = false) {
    const element = $(selector);
    if (!element) return;
    element.textContent = message || "";
    element.classList.toggle("error", error);
  }

  function localDateTimeToIso(value) {
    if (!value) return undefined;
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? undefined : date.toISOString();
  }

  function isoToLocalDateTime(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.valueOf())) return "";
    const pad = (part) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function populateAgendaSelects() {
    const resources = (state.agenda?.resources || []).filter((resource) => resource.active);
    const resourceOptions = resources.map((resource) => `<option value="${escapeHtml(resource.id)}">${escapeHtml(resource.name)} · ${escapeHtml(resource.kind)}</option>`).join("");
    const singleSelects = [
      ["#agenda-rule-resource", "Agenda geral"],
      ["#agenda-exception-resource", "Toda a agenda"],
    ];
    singleSelects.forEach(([selector, emptyLabel]) => {
      const select = $(selector);
      if (!select) return;
      const selected = select.value;
      select.innerHTML = `<option value="">${emptyLabel}</option>${resourceOptions}`;
      if (resources.some((resource) => String(resource.id) === selected)) select.value = selected;
    });
    ["#catalog-resource-select", "#agenda-reservation-resource"].forEach((selector) => {
      const select = $(selector);
      if (!select) return;
      const selected = new Set(selectedIds(select).map(String));
      select.innerHTML = resourceOptions;
      Array.from(select.options).forEach((option) => { option.selected = selected.has(option.value); });
    });
    const itemSelect = $("#agenda-reservation-item");
    if (itemSelect) {
      const selected = itemSelect.value;
      const items = (state.catalog || []).filter((item) => item.active);
      itemSelect.innerHTML = `<option value="">Sem item de catálogo</option>` + items.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${escapeHtml(moneyLabel(item.priceCents, item.currency))}</option>`).join("");
      if (items.some((item) => String(item.id) === selected)) itemSelect.value = selected;
    }
  }

  function renderCatalog(catalog = state.catalog) {
    const element = $("#catalog-list");
    if (!element) return;
    const items = catalog || [];
    const activeCount = items.filter((item) => item.active).length;
    setBadge("#catalog-state", items.length ? `${activeCount} ativo(s)` : "vazio", activeCount ? "good" : "neutral");
    if (!items.length) {
      element.className = "knowledge-list empty-state";
      element.textContent = "Nenhum produto ou serviço cadastrado.";
      return;
    }
    element.className = "knowledge-list";
    element.innerHTML = items.map((item) => {
      const status = item.active ? "ativo" : "inativo";
      const benefits = item.benefits?.length ? ` · benefícios: ${item.benefits.join(", ")}` : "";
      const resources = item.resourceIds?.length ? ` · recursos: ${item.resourceIds.map(resourceLabel).join(", ")}` : "";
      return `<div class="knowledge-item"><div class="knowledge-item-copy"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.category || "geral")} · ${escapeHtml(status)} · ${escapeHtml(moneyLabel(item.priceCents, item.currency))}${item.durationMinutes ? ` · ${escapeHtml(item.durationMinutes)} min` : ""}</span><p>${escapeHtml(item.description || "Sem descrição cadastrada.")}${escapeHtml(benefits)}${escapeHtml(resources)}${item.commercialConditions ? ` · condições: ${escapeHtml(item.commercialConditions)}` : ""}</p></div><div class="knowledge-item-actions"><button class="text-button" data-catalog-edit="${escapeHtml(item.id)}">Editar</button>${item.active ? `<button class="text-button danger-link" data-catalog-deactivate="${escapeHtml(item.id)}">Inativar</button>` : ""}</div></div>`;
    }).join("");
  }

  function renderAgenda(agenda = state.agenda) {
    if (!agenda) return;
    const settings = agenda.settings || {};
    const form = $("#agenda-settings-form");
    if (form) {
      form.elements.enabled.checked = settings.enabled === true;
      form.elements.timezone.value = settings.timezone || "America/Sao_Paulo";
      form.elements.defaultDurationMinutes.value = settings.defaultDurationMinutes || 60;
      form.elements.intervalMinutes.value = settings.intervalMinutes || 30;
      form.elements.defaultCapacity.value = settings.defaultCapacity || 1;
    }
    setBadge("#agenda-state", settings.enabled ? "ativa" : "desativada", settings.enabled ? "good" : "neutral");
    populateAgendaSelects();
    const resourcesElement = $("#agenda-resources-list");
    if (resourcesElement) {
      resourcesElement.className = agenda.resources?.length ? "knowledge-list" : "knowledge-list empty-state";
      resourcesElement.innerHTML = agenda.resources?.length ? agenda.resources.map((resource) => `<div class="knowledge-item"><div class="knowledge-item-copy"><strong>${escapeHtml(resource.name)}</strong><span>${escapeHtml(resource.kind)} · capacidade ${escapeHtml(resource.capacity)} · ${resource.active ? "ativo" : "inativo"}</span><p>${escapeHtml(resource.description || "Sem descrição cadastrada.")}</p></div><div class="knowledge-item-actions"><button class="text-button" data-agenda-resource-edit="${escapeHtml(resource.id)}">Editar</button>${resource.active ? `<button class="text-button danger-link" data-agenda-resource-deactivate="${escapeHtml(resource.id)}">Inativar</button>` : ""}</div></div>`).join("") : "Nenhum recurso cadastrado.";
    }
    const rulesElement = $("#agenda-rules-list");
    if (rulesElement) {
      rulesElement.className = agenda.rules?.length ? "knowledge-list" : "knowledge-list empty-state";
      rulesElement.innerHTML = agenda.rules?.length ? agenda.rules.map((rule) => `<div class="knowledge-item"><div class="knowledge-item-copy"><strong>${escapeHtml(dayLabel(rule.dayOfWeek))} · ${escapeHtml(rule.startTime)}–${escapeHtml(rule.endTime)}</strong><span>${escapeHtml(rule.resourceId ? resourceLabel(rule.resourceId) : "agenda geral")} · ${escapeHtml(rule.durationMinutes)} min a cada ${escapeHtml(rule.intervalMinutes)} min · capacidade ${escapeHtml(rule.capacity || "padrão")} · ${rule.active ? "ativo" : "inativo"}</span></div><div class="knowledge-item-actions">${rule.active ? `<button class="text-button" data-agenda-rule-edit="${escapeHtml(rule.id)}">Editar</button><button class="text-button danger-link" data-agenda-rule-deactivate="${escapeHtml(rule.id)}">Inativar</button>` : ""}</div></div>`).join("") : "Nenhum horário recorrente configurado.";
    }
    const exceptionsElement = $("#agenda-exceptions-list");
    if (exceptionsElement) {
      exceptionsElement.className = agenda.exceptions?.length ? "knowledge-list" : "knowledge-list empty-state";
      exceptionsElement.innerHTML = agenda.exceptions?.length ? agenda.exceptions.map((exception) => `<div class="knowledge-item"><div class="knowledge-item-copy"><strong>${escapeHtml(exception.exceptionDate)} · ${escapeHtml(exception.kind === "holiday" ? "feriado" : "bloqueio")}</strong><span>${escapeHtml(exception.resourceId ? resourceLabel(exception.resourceId) : "toda a agenda")} · ${escapeHtml(exception.startTime && exception.endTime ? `${exception.startTime}–${exception.endTime}` : "dia inteiro")}</span><p>${escapeHtml(exception.reason || "Sem motivo informado.")}</p></div><div class="knowledge-item-actions">${exception.active ? `<button class="text-button" data-agenda-exception-edit="${escapeHtml(exception.id)}">Editar</button><button class="text-button danger-link" data-agenda-exception-deactivate="${escapeHtml(exception.id)}">Inativar</button>` : ""}</div></div>`).join("") : "Nenhuma exceção configurada.";
    }
    const reservationsElement = $("#agenda-reservations-list");
    const reservations = agenda.reservations || [];
    if (reservationsElement) {
      reservationsElement.className = reservations.length ? "table-wrap" : "table-wrap empty-state";
      reservationsElement.innerHTML = reservations.length ? `<table><thead><tr><th>Cliente</th><th>Quando</th><th>Item</th><th>Participantes</th><th>Status</th><th></th></tr></thead><tbody>${reservations.map((reservation) => `<tr><td>${escapeHtml(reservation.customerName)}</td><td>${escapeHtml(formatDate(reservation.startAt))}–${escapeHtml(formatDate(reservation.endAt))}</td><td>${escapeHtml(reservation.catalogItemName || "—")}</td><td>${escapeHtml(reservation.attendeeCount)}</td><td>${escapeHtml(reservation.status)}</td><td>${reservation.status === "confirmed" ? `<button class="text-button" data-agenda-reservation-edit="${escapeHtml(reservation.id)}">Reagendar</button><button class="text-button danger-link" data-agenda-reservation-cancel="${escapeHtml(reservation.id)}">Cancelar</button>` : ""}</td></tr>`).join("")}</tbody></table>` : "Nenhuma reserva registrada.";
    }
  }

  function clearCatalogForm() {
    const form = $("#catalog-form");
    if (!form) return;
    form.reset();
    form.elements.id.value = "";
    form.elements.active.checked = true;
    Array.from(form.elements.resourceIds?.options || []).forEach((option) => { option.selected = false; });
    setFormResult("#catalog-form-result", "");
  }

  function fillCatalogForm(item) {
    const form = $("#catalog-form");
    if (!form || !item) return;
    form.elements.id.value = item.id || "";
    form.elements.name.value = item.name || "";
    form.elements.category.value = item.category || "";
    form.elements.description.value = item.description || "";
    form.elements.price.value = item.priceCents === undefined ? "" : (Number(item.priceCents) / 100).toFixed(2).replace(".", ",");
    form.elements.commercialConditions.value = item.commercialConditions || "";
    form.elements.benefits.value = (item.benefits || []).join("\n");
    form.elements.availability.value = item.availability || "";
    form.elements.durationMinutes.value = item.durationMinutes || "";
    form.elements.imageRef.value = item.imageRef || "";
    form.elements.active.checked = item.active !== false;
    const ids = new Set((item.resourceIds || []).map(String));
    Array.from(form.elements.resourceIds?.options || []).forEach((option) => { option.selected = ids.has(option.value); });
    setFormResult("#catalog-form-result", `Editando “${item.name}”.`);
    setView("catalog");
    form.elements.name.focus();
  }

  async function saveCatalog(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const priceText = form.elements.price.value.trim();
    const priceCents = parseMoneyCents(priceText);
    if (priceText && priceCents === undefined) {
      setFormResult("#catalog-form-result", "Informe um preço válido.", true);
      return;
    }
    const body = {
      name: form.elements.name.value,
      category: form.elements.category.value,
      description: form.elements.description.value,
      commercialConditions: form.elements.commercialConditions.value,
      benefits: form.elements.benefits.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
      availability: form.elements.availability.value,
      imageRef: form.elements.imageRef.value,
      active: form.elements.active.checked,
      durationMinutes: form.elements.durationMinutes.value ? Number(form.elements.durationMinutes.value) : undefined,
      priceCents,
      resourceIds: selectedIds(form.elements.resourceIds),
    };
    if (form.elements.id.value) body.id = Number(form.elements.id.value);
    try {
      const data = await request("/api/catalog", { method: "POST", body });
      state.catalog = data.catalog || state.catalog;
      renderCatalog(state.catalog);
      populateAgendaSelects();
      clearCatalogForm();
      showToast("Item de catálogo salvo.");
    } catch (error) {
      setFormResult("#catalog-form-result", `Não foi possível salvar o item: ${error.message}`, true);
    }
  }

  async function deactivateCatalog(id) {
    if (!window.confirm("Inativar este item? O histórico será preservado e ele deixará de ser usado nas consultas comerciais.")) return;
    try {
      const data = await request(`/api/catalog/${encodeURIComponent(id)}`, { method: "DELETE", body: {} });
      state.catalog = data.catalog || state.catalog;
      renderCatalog(state.catalog);
      populateAgendaSelects();
      showToast("Item inativado; histórico preservado.");
    } catch (error) { showToast(`Não foi possível inativar o item: ${error.message}`, true); }
  }

  function clearAgendaResourceForm() {
    const form = $("#agenda-resource-form");
    if (!form) return;
    form.reset();
    form.elements.id.value = "";
    form.elements.capacity.value = "1";
    setFormResult("#agenda-resource-result", "");
  }

  function fillAgendaResourceForm(resource) {
    const form = $("#agenda-resource-form");
    if (!form || !resource) return;
    form.elements.id.value = resource.id || "";
    form.elements.name.value = resource.name || "";
    form.elements.kind.value = resource.kind || "resource";
    form.elements.capacity.value = resource.capacity || 1;
    form.elements.description.value = resource.description || "";
    setFormResult("#agenda-resource-result", `Editando “${resource.name}”.`);
    setView("agenda");
    form.elements.name.focus();
  }

  async function saveAgendaSettings(event) {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      const data = await request("/api/agenda/settings", { method: "POST", body: {
        enabled: form.elements.enabled.checked,
        timezone: form.elements.timezone.value,
        defaultDurationMinutes: Number(form.elements.defaultDurationMinutes.value),
        intervalMinutes: Number(form.elements.intervalMinutes.value),
        defaultCapacity: Number(form.elements.defaultCapacity.value),
      } });
      state.agenda.settings = data.settings;
      renderAgenda(state.agenda);
      setFormResult("#agenda-settings-result", "Configuração da agenda salva.");
      showToast("Configuração da agenda atualizada.");
    } catch (error) { setFormResult("#agenda-settings-result", `Não foi possível salvar a agenda: ${error.message}`, true); }
  }

  async function saveAgendaResource(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = {
      name: form.elements.name.value,
      kind: form.elements.kind.value,
      capacity: Number(form.elements.capacity.value),
      description: form.elements.description.value,
      active: true,
    };
    if (form.elements.id.value) body.id = Number(form.elements.id.value);
    try {
      const data = await request("/api/agenda/resources", { method: "POST", body });
      state.agenda.resources = data.resources || state.agenda.resources;
      renderAgenda(state.agenda);
      clearAgendaResourceForm();
      showToast("Recurso de agenda salvo.");
    } catch (error) { setFormResult("#agenda-resource-result", `Não foi possível salvar o recurso: ${error.message}`, true); }
  }

  async function deactivateAgendaResource(id) {
    if (!window.confirm("Inativar este recurso? Reservas históricas serão preservadas.")) return;
    try {
      const data = await request(`/api/agenda/resources/${encodeURIComponent(id)}`, { method: "DELETE", body: {} });
      state.agenda.resources = data.resources || state.agenda.resources;
      renderAgenda(state.agenda);
      showToast("Recurso inativado; histórico preservado.");
    } catch (error) { showToast(`Não foi possível inativar o recurso: ${error.message}`, true); }
  }

  async function saveAgendaRule(event) {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request("/api/agenda/rules", { method: "POST", body: {
        id: form.elements.id.value ? Number(form.elements.id.value) : undefined,
        resourceId: form.elements.resourceId.value ? Number(form.elements.resourceId.value) : undefined,
        dayOfWeek: Number(form.elements.dayOfWeek.value),
        startTime: form.elements.startTime.value,
        endTime: form.elements.endTime.value,
        intervalMinutes: Number(form.elements.intervalMinutes.value),
        durationMinutes: Number(form.elements.durationMinutes.value),
        capacity: form.elements.capacity.value ? Number(form.elements.capacity.value) : undefined,
        active: true,
      } });
      await loadAll({ refreshConversation: false });
      clearAgendaRuleForm();
      setFormResult("#agenda-rule-result", "Horário recorrente adicionado.");
      showToast("Horário recorrente salvo.");
    } catch (error) { setFormResult("#agenda-rule-result", `Não foi possível salvar o horário: ${error.message}`, true); }
  }

  function clearAgendaRuleForm() {
    const form = $("#agenda-rule-form");
    if (!form) return;
    form.reset();
    form.elements.id.value = "";
    form.elements.dayOfWeek.value = "1";
    form.elements.startTime.value = "08:00";
    form.elements.endTime.value = "18:00";
    form.elements.intervalMinutes.value = "30";
    form.elements.durationMinutes.value = "60";
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.textContent = "Adicionar horário";
  }

  function fillAgendaRuleForm(rule) {
    const form = $("#agenda-rule-form");
    if (!form || !rule) return;
    form.elements.id.value = rule.id || "";
    form.elements.resourceId.value = rule.resourceId || "";
    form.elements.dayOfWeek.value = String(rule.dayOfWeek);
    form.elements.startTime.value = rule.startTime || "08:00";
    form.elements.endTime.value = rule.endTime || "18:00";
    form.elements.intervalMinutes.value = rule.intervalMinutes || 30;
    form.elements.durationMinutes.value = rule.durationMinutes || 60;
    form.elements.capacity.value = rule.capacity || "";
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.textContent = "Salvar alteração";
    setFormResult("#agenda-rule-result", "Editando o horário recorrente.");
    setView("agenda");
    form.elements.startTime.focus();
  }

  async function deactivateAgendaRule(id) {
    if (!window.confirm("Inativar este horário recorrente?")) return;
    try {
      await request(`/api/agenda/rules/${encodeURIComponent(id)}`, { method: "DELETE", body: {} });
      await loadAll({ refreshConversation: false });
      showToast("Horário recorrente inativado.");
    } catch (error) { showToast(`Não foi possível inativar o horário: ${error.message}`, true); }
  }

  async function saveAgendaException(event) {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request("/api/agenda/exceptions", { method: "POST", body: {
        id: form.elements.id.value ? Number(form.elements.id.value) : undefined,
        resourceId: form.elements.resourceId.value ? Number(form.elements.resourceId.value) : undefined,
        exceptionDate: form.elements.exceptionDate.value,
        kind: form.elements.kind.value,
        startTime: form.elements.startTime.value || undefined,
        endTime: form.elements.endTime.value || undefined,
        reason: form.elements.reason.value,
        active: true,
      } });
      await loadAll({ refreshConversation: false });
      clearAgendaExceptionForm();
      setFormResult("#agenda-exception-result", "Exceção salva.");
      showToast("Feriado ou bloqueio salvo.");
    } catch (error) { setFormResult("#agenda-exception-result", `Não foi possível salvar a exceção: ${error.message}`, true); }
  }

  function clearAgendaExceptionForm() {
    const form = $("#agenda-exception-form");
    if (!form) return;
    form.reset();
    form.elements.id.value = "";
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.textContent = "Salvar exceção";
  }

  function fillAgendaExceptionForm(exception) {
    const form = $("#agenda-exception-form");
    if (!form || !exception) return;
    form.elements.id.value = exception.id || "";
    form.elements.resourceId.value = exception.resourceId || "";
    form.elements.exceptionDate.value = exception.exceptionDate || "";
    form.elements.kind.value = exception.kind || "block";
    form.elements.startTime.value = exception.startTime || "";
    form.elements.endTime.value = exception.endTime || "";
    form.elements.reason.value = exception.reason || "";
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.textContent = "Salvar alteração";
    setFormResult("#agenda-exception-result", "Editando a exceção.");
    setView("agenda");
    form.elements.exceptionDate.focus();
  }

  async function deactivateAgendaException(id) {
    if (!window.confirm("Inativar esta exceção?")) return;
    try {
      await request(`/api/agenda/exceptions/${encodeURIComponent(id)}`, { method: "DELETE", body: {} });
      await loadAll({ refreshConversation: false });
      showToast("Exceção inativada.");
    } catch (error) { showToast(`Não foi possível inativar a exceção: ${error.message}`, true); }
  }

  function clearAgendaReservationForm() {
    const form = $("#agenda-reservation-form");
    if (!form) return;
    form.reset();
    form.elements.id.value = "";
    form.elements.attendeeCount.value = "1";
    Array.from(form.elements.resourceIds?.options || []).forEach((option) => { option.selected = false; });
    setFormResult("#agenda-reservation-result", "");
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.textContent = "Confirmar reserva";
  }

  function fillAgendaReservationForm(reservation) {
    const form = $("#agenda-reservation-form");
    if (!form || !reservation) return;
    form.elements.id.value = reservation.id || "";
    form.elements.customerName.value = reservation.customerName || "";
    form.elements.contactId.value = reservation.contactId || "";
    form.elements.catalogItemId.value = reservation.catalogItemId || "";
    form.elements.attendeeCount.value = reservation.attendeeCount || 1;
    form.elements.startAt.value = isoToLocalDateTime(reservation.startAt);
    form.elements.endAt.value = isoToLocalDateTime(reservation.endAt);
    form.elements.notes.value = reservation.notes || "";
    const ids = new Set((reservation.resourceIds || []).map(String));
    Array.from(form.elements.resourceIds?.options || []).forEach((option) => { option.selected = ids.has(option.value); });
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.textContent = "Salvar reagendamento";
    setFormResult("#agenda-reservation-result", `Editando a reserva de ${reservation.customerName}.`);
    setView("agenda");
    form.elements.startAt.focus();
  }

  async function saveAgendaReservation(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const startAt = localDateTimeToIso(form.elements.startAt.value);
    if (!startAt) {
      setFormResult("#agenda-reservation-result", "Informe um início válido.", true);
      return;
    }
    const body = {
      customerName: form.elements.customerName.value,
      contactId: form.elements.contactId.value,
      catalogItemId: form.elements.catalogItemId.value ? Number(form.elements.catalogItemId.value) : undefined,
      attendeeCount: Number(form.elements.attendeeCount.value),
      startAt,
      endAt: localDateTimeToIso(form.elements.endAt.value),
      notes: form.elements.notes.value,
    };
    const resources = selectedIds(form.elements.resourceIds);
    if (resources.length) body.resourceIds = resources;
    const id = form.elements.id.value;
    try {
      const path = id ? `/api/agenda/reservations/${encodeURIComponent(id)}/reschedule` : "/api/agenda/reservations";
      const data = await request(path, { method: "POST", body });
      state.agenda = data.agenda || state.agenda;
      state.catalog = state.agenda.catalog || state.catalog;
      renderCatalog(state.catalog);
      renderAgenda(state.agenda);
      clearAgendaReservationForm();
      showToast(id ? "Reserva reagendada após gravação." : "Reserva confirmada após gravação.");
    } catch (error) { setFormResult("#agenda-reservation-result", `Não foi possível registrar a reserva: ${error.message}`, true); }
  }

  async function cancelAgendaReservation(id) {
    if (!window.confirm("Cancelar esta reserva?")) return;
    try {
      const data = await request(`/api/agenda/reservations/${encodeURIComponent(id)}/cancel`, { method: "POST", body: { reason: "cancelada pelo responsável no painel" } });
      state.agenda = data.agenda || state.agenda;
      renderAgenda(state.agenda);
      showToast("Reserva cancelada.");
    } catch (error) { showToast(`Não foi possível cancelar a reserva: ${error.message}`, true); }
  }

  async function selectContact(contactId, navigate = true) {
    state.selectedContact = contactId;
    if (navigate) setView("conversations");
    renderContacts();
    const data = await request(`/api/contacts/${encodeURIComponent(contactId)}`);
    const contact = data.contact;
    const label = contactLabel(contact);
    const attendance = contact.handoffState === "awaiting_responsible"
      ? "aguardando responsável"
      : contact.handoffState === "human_assumed"
        ? "humano assumiu"
        : contact.paused
          ? "atendimento pausado"
          : "secretária disponível";
    setText("#chat-name", label);
    setText("#chat-meta", [contact.phone, contact.opportunity?.stage || "sem estágio", attendance].filter(Boolean).join(" · "));
    setText("#chat-avatar", initials(label));
    $("#chat-actions")?.classList.remove("hidden");
    const pauseButton = $("#contact-pause");
    const assumeButton = $("#contact-assume");
    const returnButton = $("#contact-return");
    if (pauseButton) {
      pauseButton.textContent = contact.handoffState === "human_assumed"
        ? "Atendimento humano ativo"
        : contact.paused
          ? "Retomar atendimento"
          : "Pausar atendimento";
      pauseButton.disabled = contact.handoffState === "human_assumed";
    }
    if (assumeButton) {
      assumeButton.textContent = contact.handoffActive ? "Atendimento humano ativo" : "Assumir atendimento";
      assumeButton.disabled = contact.handoffActive;
    }
    if (returnButton) {
      returnButton.textContent = "Devolver atendimento à secretária";
      returnButton.disabled = !contact.handoffActive;
    }
    if (pauseButton) pauseButton.dataset.action = contact.paused ? "resume" : "pause";
    if (assumeButton) assumeButton.dataset.action = "assume";
    if (returnButton) returnButton.dataset.action = "return";
    const messages = $("#messages-list");
    if (!messages) return;
    if (!data.messages?.length) {
      messages.className = "messages-list empty-state";
      messages.textContent = "Ainda não há mensagens neste contato.";
      return;
    }
    messages.className = "messages-list";
    messages.innerHTML = data.messages.map((message) => `<div class="message ${message.direction === "outbound" ? "outbound" : "inbound"}"><div class="message-bubble">${escapeHtml(message.content)}</div>${message.direction === "outbound" ? `<span class="message-status">${escapeHtml(deliveryLabel(message))}</span>` : ""}<span class="message-time">${escapeHtml(formatDate(message.createdAt))}</span></div>`).join("");
    messages.scrollTop = messages.scrollHeight;
  }

  function fillCompanyForm(company) {
    const form = $("#company-form");
    if (!form || !company) return;
    const profile = company.profile || {};
    form.elements.companyName.value = company.companyName || "";
    form.elements.assistantName.value = company.assistantName || "Clara";
    form.elements.responsibleName.value = company.responsibleName || "";
    form.elements.segment.value = profile.segment || "";
    form.elements.description.value = profile.description || "";
    form.elements.differentials.value = profile.differentials || "";
    form.elements.objectives.value = (profile.objectives || []).join("\n");
    form.elements.limits.value = profile.limits || "";
    form.elements.conditions.value = profile.conditions || "";
  }

  function fillAIForm(ai) {
    const form = $("#ai-form");
    if (!form || !ai) return;
    form.elements.baseUrl.value = ai.baseUrl || "";
    form.elements.model.value = ai.model || "";
    form.elements.apiKey.value = "";
    form.elements.supportsImages.checked = ai.supportsImages === true;
    const presentation = aiPresentation(ai);
    setBadge("#ai-settings-state", presentation.label, presentation.kind);
    setText("#ai-test-result", ai.lastTestAt ? `${presentation.detail} · ${formatDate(ai.lastTestAt)}` : presentation.detail);
    const imageButton = $("#ai-image-test-button");
    if (imageButton) imageButton.disabled = ai.supportsImages !== true;
    setText("#ai-image-test-result", ai.lastImageTestAt
      ? (ai.lastImageTestError || (ai.lastImageTestStatus === "passed" ? `Interpretação testada · ${formatDate(ai.lastImageTestAt)}` : "Teste de imagens malsucedido."))
      : (ai.supportsImages ? "Salve a configuração e teste a interpretação de imagens." : "Ative esta opção somente se o modelo aceitar imagens."));
  }

  function fillVoiceForm(voice) {
    const form = $("#voice-form");
    if (!form || !voice) return;
    const tts = voice.tts || {};
    const stt = voice.stt || {};
    form.elements.responseMode.value = voice.responseMode || "text_only";
    form.elements.sttProvider.value = stt.provider || "disabled";
    form.elements.sttModel.value = stt.model || "base";
    form.elements.sttEndpoint.value = stt.endpoint || "";
    form.elements.sttTimeoutMs.value = stt.timeoutMs || 30000;
    form.elements.ttsProvider.value = tts.provider || "disabled";
    form.elements.ttsVoice.value = tts.voice || "pt-BR-ThalitaNeural";
    form.elements.ttsEndpoint.value = tts.endpoint || "";
    form.elements.ttsTimeoutMs.value = tts.timeoutMs || 15000;
    const status = voice.sttStatus || {};
    const enabled = stt.provider && stt.provider !== "disabled";
    const label = enabled
      ? status.available ? `STT ativo · ${stt.provider}` : `STT configurado · modelo indisponível`
      : voice.responseMode === "text_only" ? "Somente texto" : "Voz configurada";
    const kind = enabled && !status.available ? "warn" : enabled || voice.responseMode !== "text_only" ? "good" : "neutral";
    setBadge("#voice-settings-state", label, kind);
    setText("#voice-form-result", enabled && !status.available
      ? "O provedor está selecionado, mas o modelo local só será carregado quando houver áudio e precisa existir no cache configurado."
      : "Falhas de voz ou transcrição retornam ao atendimento por texto.");
  }

  function renderWhatsApp(whatsapp) {
    const presentation = whatsappPresentation(whatsapp);
    setBadge("#whatsapp-settings-state", presentation.label, presentation.kind);
    const authorized = whatsapp?.sendAuthorized === true;
    const lastError = whatsappReason(whatsapp?.lastError);
    setText("#whatsapp-detail", whatsapp?.lastError
      ? `${presentation.label}: ${lastError}`
      : `${presentation.label}. ${authorized ? "Envio autorizado no painel." : "Envio bloqueado até autorização explícita no painel."}`);
    const mode = "Operação normal · contatos individuais";
    const automaticState = whatsapp?.automaticState || "blocked";
    const automaticLabel = whatsapp?.automaticLabel || (automaticState === "active" ? "Autorizado" : "Aguardando configuração");
    const facts = $("#whatsapp-facts");
    if (facts) {
      facts.innerHTML = [
        ["Conta conectada", whatsapp?.accountConfirmed && whatsapp?.accountPhone ? whatsapp.accountPhone : "Número não confirmado pelo WhatsApp"],
        ["Nome do perfil", whatsapp?.profileName || "Não informado"],
        ["Atendimento automático", automaticLabel],
        ["Modo de operação", mode],
        ["Última mensagem recebida", formatDate(whatsapp?.lastMessageReceivedAt) || "Ainda não registrada"],
        ["Última resposta enviada", formatDate(whatsapp?.lastResponseSentAt) || "Ainda não registrada"],
      ].map(([label, value]) => `<div class="whatsapp-fact"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
    }
    const blockReason = automaticState === "active"
      ? ""
      : whatsappReason(whatsapp?.automaticBlockReason) || "O atendimento automático ainda não está liberado.";
    const block = $("#whatsapp-block-reason");
    if (block) {
      block.textContent = blockReason ? `Atendimento automático: ${blockReason}` : "";
      block.classList.toggle("hidden", !blockReason);
    }
    const authorization = $("#whatsapp-send-authorized");
    if (authorization) authorization.checked = authorized;
    setText("#whatsapp-send-result", authorized
      ? "Autorização de envio ativa. As regras de pausa, opt-out, handoff e prospecção continuam valendo."
      : "Autorização de envio desativada.");
    const qr = $("#qr-container");
    if (qr) qr.innerHTML = whatsapp?.qrDataUrl ? `<img src="${escapeHtml(whatsapp.qrDataUrl)}" width="260" height="260" alt="QR Code da conexão WhatsApp" />` : `<div class="qr-placeholder">O QR aparecerá aqui quando a conexão for iniciada.</div>`;
  }

  async function saveWhatsAppAuthorization() {
    const control = $("#whatsapp-send-authorized");
    if (!control) return;
    const authorized = control.checked;
    if (authorized && state.config?.whatsapp?.sendAuthorized !== true && !window.confirm("Autorizar o envio de mensagens pelo WhatsApp? As proteções comerciais continuarão ativas.")) {
      renderWhatsApp(state.config?.whatsapp);
      return;
    }
    try {
      const data = await request("/api/whatsapp/send-authorization", { method: "POST", body: { authorized } });
      state.config.whatsapp = data.whatsapp;
      renderWhatsApp(data.whatsapp);
      await refreshSummary();
      showToast(authorized ? "Envio autorizado no painel." : "Envio revogado no painel.");
    } catch (error) {
      renderWhatsApp(state.config?.whatsapp);
      showToast(`Não foi possível alterar a autorização: ${error.message}`, true);
    }
  }

  function renderConfig() {
    fillCompanyForm(state.config?.company);
    state.knowledge = state.config?.knowledge || state.knowledge;
    renderKnowledge(state.knowledge);
    renderSecurity(state.config?.security);
    fillAIForm(state.config?.ai);
    fillVoiceForm(state.config?.voice);
    renderWhatsApp(state.config?.whatsapp);
    renderTelegram(state.config?.telegram);
    renderUpdate(state.config?.update);
  }

  function renderUpdate(update) {
    if (!update) return;
    const labels = { idle: "não verificada", checking: "verificando", up_to_date: "atualizada", available: "nova versão disponível", ready: "pacote pronto", failed: "falha na verificação" };
    const stateName = update.state || "idle";
    const kind = stateName === "failed" ? "danger" : stateName === "available" || stateName === "ready" ? "warn" : stateName === "up_to_date" ? "good" : "neutral";
    setBadge("#update-settings-state", labels[stateName] || stateName, kind);
    const form = $("#update-form");
    if (form) {
      form.elements.automaticEnabled.checked = update.automaticEnabled === true;
      form.elements.channel.value = update.channel || "stable";
    }
    const facts = $("#update-facts");
    if (facts) {
      facts.innerHTML = [
        ["Versão instalada", update.currentVersion || "—"],
        ["Canal", update.channel || "—"],
        ["Disponível", update.availableVersion || "Nenhuma"],
        ["Última verificação", formatDate(update.lastCheckedAt) || "Ainda não verificada"],
      ].map(([label, value]) => `<div class="health-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
    }
    setText("#update-form-result", update.lastError || (update.state === "available" ? `Versão ${update.availableVersion} disponível.` : "A atualização preserva os dados da instalação."));
  }

  async function saveUpdatePreference(event) {
    event.preventDefault();
    const form = $("#update-form");
    if (!form) return;
    try {
      const channelData = await request("/api/update/channel", { method: "POST", body: { channel: form.elements.channel.value } });
      const data = await request("/api/update/automatic", { method: "POST", body: { enabled: form.elements.automaticEnabled.checked } });
      state.config.update = data.update;
      state.summary.update = data.update;
      renderUpdate(data.update);
      renderSummary();
      showToast(data.update.automaticEnabled ? "Atualizações automáticas habilitadas." : "Atualizações automáticas desabilitadas.");
    } catch (error) {
      showToast(`Não foi possível salvar a preferência: ${error.message}`, true);
    }
  }

  async function checkForUpdate() {
    const button = $("#update-check-button");
    if (button) button.disabled = true;
    try {
      const data = await request("/api/update/check", { method: "POST", body: {} });
      state.config.update = data.update;
      state.summary.update = data.update;
      renderUpdate(data.update);
      renderSummary();
      showToast(data.update.state === "available" ? `Versão ${data.update.availableVersion} disponível.` : "Nenhuma atualização estável disponível.");
    } catch (error) {
      showToast(`Não foi possível verificar atualizações: ${error.message}`, true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  function renderSecurity(security) {
    const configured = security?.recoveryKeyConfigured === true;
    setBadge("#recovery-key-state", configured ? "configurada" : "não configurada", configured ? "good" : "warn");
    $("#security-recovery-result")?.classList.remove("error");
    setText("#security-recovery-result", configured
      ? "Uma chave está disponível. Gerar outra invalida imediatamente a anterior."
      : "Gere uma chave e salve-a agora para ter uma alternativa sem internet.");
  }

  async function generateRecoveryKey() {
    if (!window.confirm("Gerar uma nova chave invalida a chave offline anterior. Continuar?")) return;
    setText("#security-recovery-result", "Gerando chave segura…");
    try {
      const data = await request("/api/auth/recovery-key", { method: "POST", body: {} });
      setText("#generated-recovery-key-value", data.recoveryKey || "");
      $("#generated-recovery-key")?.classList.remove("hidden");
      setText("#security-recovery-result", "Chave gerada. Copie ou salve agora; ela não será mostrada novamente.");
      if (state.config) state.config.security = { ...(state.config.security || {}), recoveryKeyConfigured: true };
      renderSecurity(state.config?.security);
    } catch (error) {
      setText("#security-recovery-result", `Não foi possível gerar a chave: ${error.message}`);
      $("#security-recovery-result")?.classList.add("error");
    }
  }

  function renderTelegram(telegram) {
    const presentation = telegramPresentation(telegram);
    setBadge("#telegram-settings-state", presentation.label, presentation.kind);
    const form = $("#telegram-form");
    if (form && telegram) {
      form.elements.chatId.value = telegram.chatId || "";
      form.elements.botToken.value = "";
    }
    setText("#telegram-test-result", telegram?.lastTestAt
      ? presentation.label + " · " + formatDate(telegram.lastTestAt)
      : (telegram?.tokenPresent ? presentation.label : "Informe o token e o Chat ID."));
  }

  async function loadAll(options = {}) {
    const refreshConversation = options.refreshConversation !== false;
    const [summary, config, contacts, opportunities, pending, outbox, prospecting, notifications, catalog, agenda] = await Promise.all([
      request("/api/summary"),
      request("/api/config"),
      request("/api/contacts"),
      request("/api/opportunities"),
      request("/api/pending"),
      request("/api/outbox"),
      request("/api/prospecting"),
      request("/api/owner-notifications"),
      request("/api/catalog"),
      request("/api/agenda"),
    ]);
    state.summary = summary;
    state.onboarding = summary.onboarding;
    state.config = config;
    state.contacts = contacts.contacts || [];
    state.opportunities = opportunities.opportunities || [];
    state.pending = pending.pending || [];
    state.outbox = outbox.outbox || [];
    state.prospecting = prospecting.targets || [];
    state.prospectingQueue = prospecting.queue || summary.prospectingQueue || state.prospectingQueue;
    state.notifications = notifications.notifications || [];
    state.knowledge = config.knowledge || { entries: [], documents: [], summary: {} };
    state.catalog = catalog.catalog || [];
    state.agenda = agenda.agenda || state.agenda;
    renderSummary();
    renderRecent();
    renderContacts();
    renderOpportunities();
    renderPending();
    renderProspecting();
    renderNotifications();
    renderCatalog(state.catalog);
    renderAgenda(state.agenda);
    renderConfig();
    if (state.selectedContact && refreshConversation) {
      try { await selectContact(state.selectedContact); } catch { state.selectedContact = ""; }
    }
  }

  async function refreshLiveState() {
    const [summary, contacts, opportunities, pending, outbox, notifications] = await Promise.all([
      request("/api/summary"),
      request("/api/contacts"),
      request("/api/opportunities"),
      request("/api/pending"),
      request("/api/outbox"),
      request("/api/owner-notifications"),
    ]);
    state.summary = summary;
    state.onboarding = summary.onboarding;
    state.contacts = contacts.contacts || [];
    state.opportunities = opportunities.opportunities || [];
    state.pending = pending.pending || [];
    state.outbox = outbox.outbox || [];
    state.prospectingQueue = summary.prospectingQueue || state.prospectingQueue;
    state.notifications = notifications.notifications || [];
    renderSummary();
    renderRecent();
    renderContacts();
    renderOpportunities();
    renderPending();
    renderProspecting();
    renderNotifications();
    if (state.selectedContact) {
      try { await selectContact(state.selectedContact, false); } catch { state.selectedContact = ""; }
    }
  }

  async function refreshSummary() {
    state.summary = await request("/api/summary");
    state.onboarding = state.summary.onboarding;
    renderSummary();
  }

  function setView(view) {
    state.currentView = view;
    $$(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
    $$(".view").forEach((section) => section.classList.toggle("active-view", section.id === `view-${view}`));
    const titles = { overview: "Visão geral", conversations: "Conversas", opportunities: "Oportunidades", prospecting: "Prospecção", pending: "Pendências e retornos", catalog: "Catálogo", agenda: "Agenda e reservas", settings: "Configurações" };
    setText("#page-title", titles[view] || "Visão geral");
    setText("#page-eyebrow", view === "overview" ? "OPERAÇÃO" : view === "settings" ? "CONTROLE DA INSTALAÇÃO" : "CENTRAL COMERCIAL");
  }

  async function submitAuth(event) {
    event.preventDefault();
    if (state.authSubmitting) return;
    const form = event.currentTarget;
    const passwordField = form.elements.password;
    const password = typeof passwordField?.value === "string" ? passwordField.value : "";
    if (!password) {
      setAuthFeedback("Informe sua senha administrativa.", true);
      passwordField?.focus();
      return;
    }
    const wasSetup = state.setupRequired;
    const body = wasSetup
      ? Object.fromEntries(new FormData(form).entries())
      : { password };
    body.password = password;
    setAuthSubmitting(true);
    setAuthFeedback("Verificando seu acesso…", false, true);
    try {
      const data = await request(wasSetup ? "/api/auth/setup" : "/api/auth/login", { method: "POST", body });
      state.csrf = typeof data.csrf === "string" ? data.csrf : "";
      state.setupRequired = false;
      if (wasSetup && typeof data.recoveryKey === "string" && data.recoveryKey) {
        showRecoveryKeyNotice(data.recoveryKey);
        return;
      }
      try {
        window.sessionStorage.setItem("secretaria_auth_notice", wasSetup ? "Acesso criado. Vamos preparar sua operação." : "Acesso autorizado.");
      } catch { /* armazenamento de sessão é apenas um aviso visual */ }
      window.location.replace("/");
    } catch (error) {
      const invalidPassword = error.message === "invalid_credentials" || error.status === 401;
      const message = invalidPassword
        ? "Senha incorreta. Verifique a senha salva e tente novamente."
        : error.message === "password_minimum_8_characters"
          ? "Use uma senha com pelo menos 8 caracteres."
          : error.message === "setup_already_completed"
            ? "Esta instalação já foi configurada. Atualize a página e entre com a senha administrativa."
            : "Não foi possível comunicar com o painel. Verifique se ele está em execução e tente novamente.";
      if (passwordField) passwordField.value = "";
      resetPasswordToggle();
      setAuthFeedback(message, true);
      showToast(message, true);
      passwordField?.focus();
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function submitSimulator(event) {
    event.preventDefault();
    const contactId = $("#simulator-contact").value.trim();
    const displayName = $("#simulator-display-name").value.trim();
    const text = $("#simulator-text").value.trim();
    if (!contactId || !text) return;
    try {
      const data = await request("/api/simulator/message", { method: "POST", body: { contactId, displayName, text } });
      $("#simulator-text").value = "";
      state.selectedContact = data.contactId || contactId;
      await loadAll();
      await selectContact(state.selectedContact);
      showToast(data.result?.status === "processed" ? "Mensagem processada em modo simulado." : `Evento: ${data.result?.status || "registrado"}.`);
    } catch (error) {
      showToast(`Não foi possível simular: ${error.message}`, true);
    }
  }

  async function saveCompany(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const lines = (value) => String(value || "").split("\n").map((item) => item.trim()).filter(Boolean);
    try {
      const data = await request("/api/config/company", { method: "POST", body: {
        companyName: form.elements.companyName.value,
        assistantName: form.elements.assistantName.value,
        responsibleName: form.elements.responsibleName.value,
        profile: {
          segment: form.elements.segment.value,
          description: form.elements.description.value,
          differentials: form.elements.differentials.value,
          objectives: lines(form.elements.objectives.value),
          limits: form.elements.limits.value,
          conditions: form.elements.conditions.value,
        },
      } });
      state.config.company = data.company;
      await refreshSummary();
      showToast("Contexto comercial salvo no SQLite.");
    } catch (error) {
      showToast(`Não foi possível salvar: ${error.message}`, true);
    }
  }

  function clearKnowledgeForm() {
    const form = $("#knowledge-form");
    if (!form) return;
    form.reset();
    form.elements.id.value = "";
    setText("#knowledge-form-result", "");
  }

  function fillKnowledgeForm(entry) {
    const form = $("#knowledge-form");
    if (!form || !entry) return;
    form.elements.id.value = entry.id || "";
    form.elements.category.value = entry.category || "institutional";
    form.elements.title.value = entry.title || "";
    form.elements.body.value = entry.body || "";
    form.elements.equivalentTerms.value = (entry.equivalentTerms || []).join(", ");
    form.elements.validUntil.value = entry.validUntil || "";
    setText("#knowledge-form-result", "Versão carregada para edição. Salvar criará uma nova versão vigente.");
  }

  async function saveKnowledge(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const id = String(form.elements.id.value || "").trim();
    setText("#knowledge-form-result", "Salvando conhecimento…");
    try {
      const data = await request("/api/knowledge", { method: "POST", body: {
        id: id ? Number(id) : undefined,
        category: form.elements.category.value,
        title: form.elements.title.value,
        body: form.elements.body.value,
        equivalentTerms: form.elements.equivalentTerms.value,
        validUntil: form.elements.validUntil.value,
      } });
      state.knowledge = data.knowledge;
      if (state.config) state.config.knowledge = data.knowledge;
      renderKnowledge(state.knowledge);
      await refreshSummary();
      clearKnowledgeForm();
      showToast("Conhecimento salvo e indexado para a Clara.");
    } catch (error) {
      setText("#knowledge-form-result", `Não foi possível salvar: ${error.message}`);
      $("#knowledge-form-result")?.classList.add("error");
    }
  }

  function bytesToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
  }

  async function importKnowledge(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = form.elements.file.files?.[0];
    if (!file) return;
    setText("#knowledge-import-result", "Lendo e indexando documento…");
    try {
      const data = await request("/api/knowledge/import", { method: "POST", body: {
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        category: form.elements.category.value,
        dataBase64: bytesToBase64(await file.arrayBuffer()),
      } });
      state.knowledge = { ...(state.knowledge || {}), entries: [...(state.knowledge?.entries || []), data.entry], documents: [...(state.knowledge?.documents || []), data.document] };
      if (state.config) state.config.knowledge = state.knowledge;
      renderKnowledge(state.knowledge);
      await refreshSummary();
      form.reset();
      setText("#knowledge-import-result", "Documento indexado. O arquivo original não foi armazenado.");
      showToast("Documento empresarial importado.");
    } catch (error) {
      if (error.payload?.document) {
        state.knowledge = { ...(state.knowledge || {}), documents: [...(state.knowledge?.documents || []), error.payload.document] };
        renderKnowledge(state.knowledge);
      }
      setText("#knowledge-import-result", `Importação não concluída: ${error.message}`);
      $("#knowledge-import-result")?.classList.add("error");
    }
  }

  async function deleteKnowledge(id) {
    if (!window.confirm("Excluir este conhecimento da base vigente? A versão antiga não será recuperada pela Clara.")) return;
    try {
      const data = await request(`/api/knowledge/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.knowledge = data.knowledge;
      if (state.config) state.config.knowledge = data.knowledge;
      renderKnowledge(state.knowledge);
      await refreshSummary();
      showToast("Conhecimento excluído da base vigente.");
    } catch (error) { showToast(`Não foi possível excluir: ${error.message}`, true); }
  }

  async function saveAI(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = {
      baseUrl: form.elements.baseUrl.value,
      model: form.elements.model.value,
      supportsImages: form.elements.supportsImages.checked,
    };
    if (form.elements.apiKey.value.trim()) body.apiKey = form.elements.apiKey.value.trim();
    try {
      const data = await request("/api/config/ai", { method: "POST", body });
      state.config.ai = data.ai;
      fillAIForm(data.ai);
      await refreshSummary();
      showToast("Configuração de IA atualizada. A chave não será exibida.");
    } catch (error) {
      showToast(`Não foi possível configurar a IA: ${aiRequestError(error.payload?.error || error.message)}`, true);
    }
  }

  async function saveVoice(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = {
      responseMode: form.elements.responseMode.value,
      sttProvider: form.elements.sttProvider.value,
      sttModel: form.elements.sttModel.value,
      sttEndpoint: form.elements.sttEndpoint.value,
      sttTimeoutMs: Number(form.elements.sttTimeoutMs.value),
      ttsProvider: form.elements.ttsProvider.value,
      ttsVoice: form.elements.ttsVoice.value,
      ttsEndpoint: form.elements.ttsEndpoint.value,
      ttsTimeoutMs: Number(form.elements.ttsTimeoutMs.value),
    };
    try {
      const data = await request("/api/config/voice", { method: "POST", body });
      state.config.voice = data.voice;
      fillVoiceForm(data.voice);
      await refreshSummary();
      showToast("Configuração de voz e transcrição atualizada.");
    } catch (error) {
      showToast(`Não foi possível salvar a configuração de voz: ${error.message}`, true);
    }
  }

  async function saveTelegram(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = { chatId: form.elements.chatId.value };
    if (form.elements.botToken.value.trim()) body.botToken = form.elements.botToken.value.trim();
    try {
      const data = await request("/api/config/telegram", { method: "POST", body });
      state.config.telegram = data.telegram;
      renderTelegram(data.telegram);
      await refreshSummary();
      showToast("Canal do responsável salvo. O token não será exibido.");
    } catch (error) {
      showToast("Não foi possível salvar o Telegram: " + error.message, true);
    }
  }

  async function testTelegram() {
    setText("#telegram-test-result", "Testando conexão…");
    try {
      const data = await request("/api/telegram/test", { method: "POST" });
      state.config.telegram = data.telegram;
      renderTelegram(data.telegram);
      await refreshSummary();
      showToast(data.result?.ok ? "Teste do Telegram concluído." : "O teste do Telegram falhou.", !data.result?.ok);
    } catch (error) {
      showToast("Teste não concluído: " + (error.payload?.result?.error || error.message), true);
    }
  }

  async function telegramAction(action) {
    try {
      const data = await request("/api/telegram/" + action, { method: "POST", body: {} });
      state.config.telegram = data.telegram;
      renderTelegram(data.telegram);
      await refreshSummary();
      showToast(action === "start" ? "Canal do responsável iniciado." : "Canal do responsável parado.");
    } catch (error) {
      showToast("Telegram: " + error.message, true);
    }
  }

  async function saveProspecting(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const registeredContactId = form.elements.registeredContactId.value.trim();
    const contactId = form.elements.contactId.value.trim() || registeredContactId;
    if (!contactId) {
      showToast("Selecione um cliente cadastrado ou informe um telefone.", true);
      return;
    }
    try {
      await request("/api/prospecting/target", { method: "POST", body: {
        contactId,
        displayName: form.elements.displayName.value,
        message: form.elements.message.value,
        consent: form.elements.consent.checked ? "authorized" : "opted_out",
      } });
      form.reset();
      await loadAll();
      showToast("Abordagem individual preparada com autorização explícita.");
    } catch (error) {
      const message = error.message === "explicit_authorization_required"
          ? "Confirme que o contato autorizou esta abordagem."
          : "Não foi possível preparar a prospecção: " + error.message;
      showToast(message, true);
    }
  }

  async function startProspecting(contactId) {
    try {
      const target = state.prospecting.find((item) => item.contactId === contactId);
      if (!target) throw new Error("target_not_found");
      const result = await request("/api/prospecting/queue/start", {
        method: "POST",
        body: { targetIds: [target.id], intervalMinutes: Number($("#prospecting-interval")?.value || 15) },
      });
      await loadAll();
      showToast(result.queue?.state === "running" ? "Fila individual iniciada." : "Abordagem preparada na fila.");
    } catch (error) {
      const message = error.message === "whatsapp_recipient_unverified"
        ? "O WhatsApp não confirmou este destinatário. Confira o número completo com DDD e código do país antes de tentar novamente."
        : error.message === "whatsapp_not_connected"
          ? "O WhatsApp ainda não está conectado. Aguarde o estado conectado e tente novamente."
          : error.message === "whatsapp_send_disabled"
            ? "O envio está bloqueado no painel. Autorize-o somente após conferir o contato."
          : error.message === "prospecting_queue_already_running"
            ? "Já existe uma fila em execução. Pause ou cancele a fila atual antes de iniciar outra."
            : "Não foi possível iniciar a abordagem: " + error.message;
      showToast(message, true);
    }
  }

  async function startProspectingQueue() {
    const targetIds = $$("#prospecting-list input[data-prospecting-select]:checked").map((input) => Number(input.dataset.prospectingSelect)).filter(Number.isInteger);
    const queue = state.prospectingQueue || {};
    if (!targetIds.length && queue.state !== "paused") {
      showToast("Selecione ao menos um contato autorizado para iniciar a fila.", true);
      return;
    }
    try {
      const intervalMinutes = Number($("#prospecting-interval")?.value || 15);
      const data = await request("/api/prospecting/queue/start", { method: "POST", body: { targetIds, intervalMinutes } });
      await loadAll();
      showToast(data.selection?.queued?.length ? "Fila de prospecção iniciada." : "Fila retomada.");
    } catch (error) {
      showToast("Não foi possível iniciar a fila: " + error.message, true);
    }
  }

  async function pauseProspectingQueue() {
    try {
      await request("/api/prospecting/queue/pause", { method: "POST", body: {} });
      await loadAll();
      showToast("Fila de prospecção pausada.");
    } catch (error) { showToast("Não foi possível pausar a fila: " + error.message, true); }
  }

  async function cancelProspectingQueue() {
    if (!window.confirm("Cancelar a fila de prospecção? Os contatos não enviados permanecerão registrados, mas não serão processados por esta fila.")) return;
    try {
      await request("/api/prospecting/queue/cancel", { method: "POST", body: {} });
      await loadAll();
      showToast("Fila de prospecção cancelada.");
    } catch (error) { showToast("Não foi possível cancelar a fila: " + error.message, true); }
  }

  async function optOutProspecting(contactId) {
    try {
      await request("/api/prospecting/" + encodeURIComponent(contactId) + "/opt-out", { method: "POST", body: {} });
      await loadAll();
      showToast("Contato retirado da prospecção.");
    } catch (error) {
      showToast("Não foi possível registrar o opt-out: " + error.message, true);
    }
  }

  async function testAI() {
    setText("#ai-test-result", "Testando conexão…");
    try {
      const data = await request("/api/config/ai/test", { method: "POST" });
      state.config.ai = data.ai;
      fillAIForm(data.ai);
      await refreshSummary();
      showToast(data.result?.ok ? "Teste de conexão concluído." : "O teste retornou uma falha.", !data.result?.ok);
    } catch (error) {
      if (error.payload?.ai) {
        state.config.ai = error.payload.ai;
        fillAIForm(error.payload.ai);
        await refreshSummary();
      }
      showToast(`Teste não concluído: ${error.payload?.result?.error || error.message}`, true);
    }
  }

  async function testAIImage() {
    const form = $("#ai-form");
    if (!form?.elements.supportsImages.checked) {
      showToast("Ative a aceitação de imagens antes de testar essa capacidade.", true);
      return;
    }
    setText("#ai-image-test-result", "Testando interpretação de imagem…");
    try {
      const data = await request("/api/config/ai/image-test", { method: "POST", body: {} });
      state.config.ai = data.ai;
      fillAIForm(data.ai);
      await refreshSummary();
      showToast(data.result?.ok ? "Teste de interpretação de imagem concluído." : "O teste de imagens falhou.", !data.result?.ok);
    } catch (error) {
      if (error.payload?.ai) {
        state.config.ai = error.payload.ai;
        fillAIForm(error.payload.ai);
        await refreshSummary();
      }
      showToast(`Teste de imagens não concluído: ${error.payload?.result?.error || error.message}`, true);
    }
  }

  async function toggleGlobalPause() {
    const paused = !state.summary?.globalPaused;
    try {
      await request("/api/control/pause", { method: "POST", body: { paused } });
      state.summary.globalPaused = paused;
      renderSummary();
      showToast(paused ? "Automação global pausada." : "Automação global retomada.");
    } catch (error) { showToast(`Não foi possível alterar a pausa: ${error.message}`, true); }
  }

  async function contactAction(action) {
    if (!state.selectedContact) return;
    try {
      await request(`/api/contacts/${encodeURIComponent(state.selectedContact)}/${action}`, { method: "POST", body: {} });
      await loadAll();
      showToast(action === "assume" ? "Atendimento assumido manualmente." : action === "return" ? "Atendimento devolvido à secretária." : action === "pause" ? "Atendimento pausado." : "Atendimento retomado.");
    } catch (error) { showToast(`Não foi possível alterar o contato: ${error.message}`, true); }
  }

  async function consultContact() {
    if (!state.selectedContact) return;
    try {
      await selectContact(state.selectedContact);
      $("#messages-list")?.focus();
    } catch (error) {
      showToast(`Não foi possível consultar o histórico: ${error.message}`, true);
    }
  }

  async function refreshWhatsApp() {
    try {
      const data = await request("/api/whatsapp/status");
      state.config.whatsapp = data.whatsapp;
      renderWhatsApp(data.whatsapp);
      await refreshSummary();
      if (["starting", "qr_ready", "disconnected"].includes(data.whatsapp.state)) window.setTimeout(refreshWhatsApp, 3000);
    } catch { /* a atualização seguinte informa a falha de sessão */ }
  }

  async function whatsappAction(action) {
    if (action === "switch" && !window.confirm("Trocar a conta encerrará a sessão atual e exibirá um novo QR Code. O histórico, o conhecimento empresarial e as configurações serão preservados. Deseja continuar?")) return;
    try {
      const data = await request(`/api/whatsapp/${action}`, { method: "POST", body: action === "switch" ? { confirmed: true } : {} });
      state.config.whatsapp = data.whatsapp;
      renderWhatsApp(data.whatsapp);
      await refreshSummary();
      const messages = {
        start: "Solicitação de conexão iniciada.",
        reconnect: "Reconexão solicitada.",
        stop: "Sessão desconectada.",
        switch: "A conta anterior foi encerrada. Leia o novo QR Code para conectar outra conta.",
      };
      showToast(messages[action] || "Ação concluída.");
      if (["start", "reconnect", "switch"].includes(action)) window.setTimeout(refreshWhatsApp, 1200);
    } catch (error) { showToast(`WhatsApp: ${error.message}`, true); }
  }

  async function startOnboarding() {
    try {
      await request("/api/onboarding/start", { method: "POST", body: {} });
      await loadAll();
      showToast("Operação iniciada. A Clara está pronta para trabalhar.");
    } catch (error) {
      const missing = (error.payload?.onboarding?.steps || [])
        .filter((step) => step.essential && !step.completed)
        .map((step) => step.title);
      showToast(missing.length ? `Ainda falta: ${missing.slice(0, 2).join(" e ")}.` : `Não foi possível iniciar: ${error.message}`, true);
      if (error.payload?.onboarding) renderOnboarding(error.payload.onboarding);
    }
  }

  function openOnboardingStep(view, anchor) {
    setView(view || "settings");
    if (anchor) window.setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" }), 40);
  }

  function bindEvents() {
    $("#auth-form")?.addEventListener("submit", submitAuth);
    $("#auth-password-toggle")?.addEventListener("click", togglePasswordVisibility);
    $("#auth-recovery-link")?.addEventListener("click", showRecovery);
    $("#recovery-back")?.addEventListener("click", () => showAuth(false));
    $("#recovery-form")?.addEventListener("submit", submitRecovery);
    $("#recovery-password-toggle")?.addEventListener("click", toggleRecoveryPasswordVisibility);
    $("#recovery-telegram-request")?.addEventListener("click", requestTelegramRecovery);
    $("#auth-recovery-key-copy")?.addEventListener("click", () => copyRecoveryKey("#auth-recovery-key-value", "#auth-recovery-key-feedback"));
    $("#auth-recovery-key-download")?.addEventListener("click", () => downloadRecoveryKey("#auth-recovery-key-value"));
    $("#auth-recovery-key-continue")?.addEventListener("click", () => window.location.replace("/"));
    $("#generate-recovery-key")?.addEventListener("click", generateRecoveryKey);
    $("#generated-recovery-key-copy")?.addEventListener("click", () => copyRecoveryKey("#generated-recovery-key-value", "#security-recovery-result"));
    $("#generated-recovery-key-download")?.addEventListener("click", () => downloadRecoveryKey("#generated-recovery-key-value"));
    $("#simulator-form")?.addEventListener("submit", submitSimulator);
    $("#company-form")?.addEventListener("submit", saveCompany);
    $("#knowledge-form")?.addEventListener("submit", saveKnowledge);
    $("#knowledge-import-form")?.addEventListener("submit", importKnowledge);
    $("#knowledge-clear")?.addEventListener("click", clearKnowledgeForm);
    $("#ai-form")?.addEventListener("submit", saveAI);
    $("#voice-form")?.addEventListener("submit", saveVoice);
    $("#telegram-form")?.addEventListener("submit", saveTelegram);
    $("#update-form")?.addEventListener("submit", saveUpdatePreference);
    $("#update-check-button")?.addEventListener("click", checkForUpdate);
    $("#catalog-form")?.addEventListener("submit", saveCatalog);
    $("#catalog-clear")?.addEventListener("click", clearCatalogForm);
    $("#agenda-settings-form")?.addEventListener("submit", saveAgendaSettings);
    $("#agenda-resource-form")?.addEventListener("submit", saveAgendaResource);
    $("#agenda-resource-clear")?.addEventListener("click", clearAgendaResourceForm);
    $("#agenda-rule-form")?.addEventListener("submit", saveAgendaRule);
    $("#agenda-exception-form")?.addEventListener("submit", saveAgendaException);
    $("#agenda-reservation-form")?.addEventListener("submit", saveAgendaReservation);
    $("#agenda-reservation-clear")?.addEventListener("click", clearAgendaReservationForm);
    $("#prospecting-form")?.addEventListener("submit", saveProspecting);
    $("#prospecting-contact-select")?.addEventListener("change", (event) => {
      const value = event.currentTarget.value;
      const input = document.querySelector('#prospecting-form input[name="contactId"]');
      if (input && value) input.value = value;
    });
    $("#prospecting-queue-start")?.addEventListener("click", startProspectingQueue);
    $("#prospecting-queue-pause")?.addEventListener("click", pauseProspectingQueue);
    $("#prospecting-queue-cancel")?.addEventListener("click", cancelProspectingQueue);
    $("#ai-test-button")?.addEventListener("click", testAI);
    $("#ai-image-test-button")?.addEventListener("click", testAIImage);
    $("#telegram-test-button")?.addEventListener("click", testTelegram);
    $("#telegram-start")?.addEventListener("click", () => telegramAction("start"));
    $("#telegram-stop")?.addEventListener("click", () => telegramAction("stop"));
    $("#global-pause-button")?.addEventListener("click", toggleGlobalPause);
    $("#refresh-contacts")?.addEventListener("click", () => loadAll().catch((error) => showToast(error.message, true)));
    $("#contact-pause")?.addEventListener("click", (event) => contactAction(event.currentTarget.dataset.action));
    $("#contact-assume")?.addEventListener("click", (event) => contactAction(event.currentTarget.dataset.action));
    $("#contact-return")?.addEventListener("click", (event) => contactAction(event.currentTarget.dataset.action));
    $("#contact-consult")?.addEventListener("click", consultContact);
    $("#whatsapp-start")?.addEventListener("click", () => whatsappAction("start"));
    $("#whatsapp-reconnect")?.addEventListener("click", () => whatsappAction("reconnect"));
    $("#whatsapp-stop")?.addEventListener("click", () => whatsappAction("stop"));
    $("#whatsapp-switch")?.addEventListener("click", () => whatsappAction("switch"));
    $("#whatsapp-send-save")?.addEventListener("click", saveWhatsAppAuthorization);
    $("#onboarding-start")?.addEventListener("click", startOnboarding);
    $("#logout-button")?.addEventListener("click", async () => {
      try { await request("/api/auth/logout", { method: "POST", body: {} }); } catch { /* sessão já pode ter expirado */ }
      state.csrf = "";
      showAuth(false, { clearPassword: true });
    });
    $("#mode-banner-close")?.addEventListener("click", () => $("#mode-banner")?.classList.add("hidden"));
    document.addEventListener("click", (event) => {
      const target = event.target.closest("[data-view], [data-go-view], [data-select-contact], [data-prospecting-start], [data-prospecting-optout], [data-knowledge-edit], [data-knowledge-delete], [data-catalog-edit], [data-catalog-deactivate], [data-agenda-resource-edit], [data-agenda-resource-deactivate], [data-agenda-rule-edit], [data-agenda-rule-deactivate], [data-agenda-exception-edit], [data-agenda-exception-deactivate], [data-agenda-reservation-edit], [data-agenda-reservation-cancel], [data-onboarding-view], [data-onboarding-start]");
      if (!target) return;
      if (target.dataset.onboardingStart !== undefined) {
        event.preventDefault();
        startOnboarding();
        return;
      }
      if (target.dataset.onboardingView) {
        event.preventDefault();
        openOnboardingStep(target.dataset.onboardingView, target.dataset.onboardingAnchor);
        return;
      }
      if (target.dataset.knowledgeEdit) {
        const entry = (state.knowledge?.entries || []).find((item) => String(item.id) === String(target.dataset.knowledgeEdit));
        if (entry) fillKnowledgeForm(entry);
        return;
      }
      if (target.dataset.knowledgeDelete) {
        deleteKnowledge(target.dataset.knowledgeDelete);
        return;
      }
      if (target.dataset.catalogEdit) {
        const item = state.catalog.find((entry) => String(entry.id) === String(target.dataset.catalogEdit));
        if (item) fillCatalogForm(item);
        return;
      }
      if (target.dataset.catalogDeactivate) {
        deactivateCatalog(target.dataset.catalogDeactivate);
        return;
      }
      if (target.dataset.agendaResourceEdit) {
        const resource = (state.agenda.resources || []).find((entry) => String(entry.id) === String(target.dataset.agendaResourceEdit));
        if (resource) fillAgendaResourceForm(resource);
        return;
      }
      if (target.dataset.agendaResourceDeactivate) {
        deactivateAgendaResource(target.dataset.agendaResourceDeactivate);
        return;
      }
      if (target.dataset.agendaRuleDeactivate) {
        deactivateAgendaRule(target.dataset.agendaRuleDeactivate);
        return;
      }
      if (target.dataset.agendaRuleEdit) {
        const rule = (state.agenda.rules || []).find((entry) => String(entry.id) === String(target.dataset.agendaRuleEdit));
        if (rule) fillAgendaRuleForm(rule);
        return;
      }
      if (target.dataset.agendaExceptionEdit) {
        const exception = (state.agenda.exceptions || []).find((entry) => String(entry.id) === String(target.dataset.agendaExceptionEdit));
        if (exception) fillAgendaExceptionForm(exception);
        return;
      }
      if (target.dataset.agendaExceptionDeactivate) {
        deactivateAgendaException(target.dataset.agendaExceptionDeactivate);
        return;
      }
      if (target.dataset.agendaReservationEdit) {
        const reservation = (state.agenda.reservations || []).find((entry) => String(entry.id) === String(target.dataset.agendaReservationEdit));
        if (reservation) fillAgendaReservationForm(reservation);
        return;
      }
      if (target.dataset.agendaReservationCancel) {
        cancelAgendaReservation(target.dataset.agendaReservationCancel);
        return;
      }
      if (target.dataset.prospectingStart) {
        event.preventDefault();
        startProspecting(target.dataset.prospectingStart);
        return;
      }
      if (target.dataset.prospectingOptout) {
        event.preventDefault();
        optOutProspecting(target.dataset.prospectingOptout);
        return;
      }
      if (target.dataset.view || target.dataset.goView) {
        setView(target.dataset.view || target.dataset.goView);
        return;
      }
      if (target.dataset.selectContact) selectContact(target.dataset.selectContact).catch((error) => showToast(error.message, true));
    });
  }

  async function boot() {
    bindEvents();
    try {
      const status = await request("/api/auth/status");
      state.setupRequired = status.setupRequired;
      if (status.authenticated) {
        state.csrf = status.csrf || "";
        showApp();
        await loadAll();
        startLiveRefresh();
        consumeAuthNotice();
      } else {
        showAuth(status.setupRequired);
      }
    } catch {
      showAuth(true);
      showToast("Não foi possível carregar o painel local.", true);
    }
  }

  window.addEventListener("DOMContentLoaded", boot);
})();
