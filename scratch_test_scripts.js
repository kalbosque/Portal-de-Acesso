
    // O aplicativo Tauri abre esta mesma tela com ?desktop=1 e mantém
    // disponíveis a agenda e os detalhes da conversa dentro do aplicativo.
    let tauriStorage = false;
    try { tauriStorage = localStorage.getItem('central_atendimento_tauri') === '1'; } catch (_) {}
    const isDesktopApp = new URLSearchParams(window.location.search).get('desktop') === '1' || tauriStorage;
    if (isDesktopApp) { try { localStorage.setItem('central_atendimento_tauri', '1'); } catch (_) {} }
    if (isDesktopApp) {
        document.body.classList.add('desktop-focus');

        // O executável Tauri é exclusivo para atendimento. Impede que links
        // do portal geral abram outras áreas dentro da janela do aplicativo.
        document.addEventListener('click', (event) => {
            const link = event.target.closest?.('a[href]');
            if (!link) return;
            const target = new URL(link.href, window.location.href);
            const allowed = target.origin === window.location.origin && (
                target.pathname === '/central-atendimento' ||
                target.pathname === '/central-atendimento/agendamentos' ||
                target.pathname.startsWith('/api/whatsapp/') ||
                target.pathname.startsWith('/uploads/')
            );
            if (!allowed) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof mostrarToast === 'function') mostrarToast('Esta área não está disponível no aplicativo de atendimento.');
            }
        }, true);
    }

    const currentUser = "{{ user_name }}";
    const is_admin = {{ 'true' if is_admin else 'false' }};
    const canManageAtendimento = {{ 'true' if can_manage_atendimento else 'false' }};
    const isReception = {{ 'true' if is_reception else 'false' }};
    const currentTenantId = {% if current_tenant_id %}{{ current_tenant_id }}{% else %}null{% endif %};
    const agendaEnabled = {{ 'true' if agenda_enabled|default(false) else 'false' }};
    const canManageAgenda = {{ 'true' if can_manage_agenda|default(false) else 'false' }};
    if (!agendaEnabled && !canManageAgenda) {
        document.querySelectorAll('a[href*="/central-atendimento/agendamentos"], button[onclick*="/central-atendimento/agendamentos"]').forEach((element) => element.remove());
    }

    // Mantém as ações no mesmo cabeçalho do atendimento sem duplicar IDs.
    (() => {
        const header = document.getElementById('chat-main-header');
        const transferBar = document.getElementById('chat-transfer-bar');
        const operatorArea = document.getElementById('chat-header-operator')?.parentElement;
        if (header && transferBar && operatorArea && transferBar.parentElement !== header) {
            header.insertBefore(transferBar, operatorArea);
        }
    })();

    async function sincronizarPerfilAtual() {
        try {
            const response = await fetch('/api/whatsapp/identity/me', { cache: 'no-store' });
            if (!response.ok) return;
            const profile = await response.json();
            const profilePhoto = profile.foto_url ? (String(profile.foto_url).startsWith('/') ? profile.foto_url : '/' + profile.foto_url) : '';
            const compactName = document.getElementById('compact-attendant-name');
            if (compactName) compactName.textContent = profile.nome || 'Atendente';
            const compactLogo = document.getElementById('compact-company-logo');
            if (profilePhoto && compactLogo) {
                if (compactLogo.tagName === 'IMG') {
                    compactLogo.src = profilePhoto;
                } else {
                    const image = document.createElement('img');
                    image.id = 'compact-company-logo';
                    image.src = profilePhoto;
                    image.alt = 'Logo da empresa';
                    image.className = 'h-10 w-10 rounded-full border-2 border-emerald-400/50 bg-slate-950 object-cover shadow-lg';
                    compactLogo.replaceWith(image);
                }
            }
            const card = document.querySelector('.profile-identity-card');
            if (!card) return;
            const title = card.querySelector('p');
            if (title) title.textContent = profile.nome || 'Atendente';
            const currentImage = card.querySelector('img');
            if (profilePhoto && currentImage) currentImage.src = profilePhoto;
            if (profilePhoto && !currentImage) {
                const placeholder = card.querySelector('span');
                const image = document.createElement('img');
                image.src = profilePhoto;
                image.alt = 'Foto do atendente';
                image.className = 'h-16 w-16 rounded-full border-2 border-emerald-400/40 bg-slate-950 object-cover shadow-lg';
                placeholder?.replaceWith(image);
            }
        } catch (_) {}
    }
    sincronizarPerfilAtual();
    
    let currentQueue = 'aguardando'; // aguardando | atendendo | resolvidos
    let currentGroup = 'todos';
    let chatsData = [];
    let activeTicketId = null;
    const pendingAttachments = new Map();
    const pendingMessageDrafts = new Map();
    let lastTimelineMessageId = 0;
    let messageHistoryLoadToken = 0;
    let messageHistoryHasMore = false;
    let messageHistoryLoading = false;
    let activeMessagesPollPromise = null;
    let activeMessagesRefreshTimer = null;
    let typingTimer = null;
    let remoteTyping = false;
    let remoteTypingTimeout = null;
    let ws = null;
    let chatsLoading = false;
    let sessionExpired = false;
    let fallbackPollTimer = null;
    let chatsRefreshTimer = null;
    let typingPolling = false;
    let typingNotifyTimer = null;
    let toastTimer = null;
    let nativeNotificationQueue = Promise.resolve();
    let nativeAlertSequence = 0;
    let unreadTitleCount = 0;
    let titleBlinkInterval = null;
    const _originalTitle = 'Central de Atendimento';

    function stopTitleBlink() {
        if (titleBlinkInterval) {
            clearInterval(titleBlinkInterval);
            titleBlinkInterval = null;
        }
        unreadTitleCount = 0;
        document.title = _originalTitle;
    }

    function startTitleBlink(label) {
        unreadTitleCount += 1;
        if (titleBlinkInterval) return; // já piscando
        let on = true;
        document.title = `⚠️ (${unreadTitleCount}) ${label}`;
        titleBlinkInterval = setInterval(() => {
            on = !on;
            document.title = on ? `⚠️ (${unreadTitleCount}) ${label}` : _originalTitle;
        }, 900);
    }
    let notificationSnapshot = new Map();
    let notificationSnapshotReady = false;
    let audioContext = null;
    let wsHeartbeat = null;
    let wsWatchdog = null;
    let wsReconnectTimer = null;
    let wsLastPongAt = 0;
    let wsConnected = false;
    let replyToMessageState = null;
    let messageSelectionMode = false;
    let selectedMessageIds = new Set();
    let forwardRecipientResolver = null;
    let forwardRecipientItems = [];
    let forwardRecipientInstance = '';
    let forwardInProgress = false;
    const contactPhotoMap = new Map();
    let contactPhotosLoaded = false;
    let allWhatsAppContacts = [];
    let contactSearchRefreshDone = false;
    let contactsLoadingPromise = null;

    function markSessionExpired() {
        if (sessionExpired) return;
        sessionExpired = true;
        if (fallbackPollTimer) clearInterval(fallbackPollTimer);
        if (chatsRefreshTimer) clearInterval(chatsRefreshTimer);
        if (activeMessagesRefreshTimer) clearInterval(activeMessagesRefreshTimer);
        if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
        try { ws?.close(); } catch (_) {}
    }

    function fetchWithTimeout(resource, options = {}, timeoutMs = 15000) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        return fetch(resource, { ...options, signal: controller.signal })
            .finally(() => clearTimeout(timer));
    }

    function contactPhoneKey(value) {
        return String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    }

    function contactPictureUrl(number, instance) {
        if (!number) return '';
        return `/api/whatsapp/contact/profile-picture?number=${encodeURIComponent(number)}&instance=${encodeURIComponent(instance || '')}`;
    }

    async function loadContactPhotos() {
        if (contactPhotosLoaded || sessionExpired) return;
        if (contactsLoadingPromise) return contactsLoadingPromise;
        contactsLoadingPromise = (async () => {
            try {
                const instancesRes = await fetch('/api/whatsapp/instances', { credentials: 'include', cache: 'no-store' });
                const instancesData = instancesRes.ok ? await instancesRes.json().catch(() => ({})) : {};
                const instanceNames = [...new Set([
                    instancesData.default_instance,
                    ...(instancesData.instances || []).map(item => item.instanceName)
                ].filter(Boolean))];
                const contactResponses = instanceNames.length
                    ? await Promise.all(instanceNames.map(instance => fetch(`/api/whatsapp/contacts?instance=${encodeURIComponent(instance)}`, { credentials: 'include', cache: 'no-store' }).then(response => response.ok ? response.json() : [])))
                    : [await fetch('/api/whatsapp/contacts', { credentials: 'include', cache: 'no-store' }).then(response => response.ok ? response.json() : [])];
                const contactMap = new Map();
                contactResponses.flat().forEach(contact => {
                    const key = contactPhoneKey(contact?.number);
                    if (key && !contactMap.has(key)) contactMap.set(key, contact);
                });
                allWhatsAppContacts = Array.from(contactMap.values());
                allWhatsAppContacts.forEach(contact => {
                    if (!contact.number) return;
                    const pictureUrl = contact.profile_picture || `/api/whatsapp/contact/profile-picture?number=${encodeURIComponent(contact.number)}&instance=${encodeURIComponent(contact.instance || '')}`;
                    contactPhotoMap.set(contactPhoneKey(contact.number), pictureUrl);
                });
                contactPhotosLoaded = true;
                if (!isDesktopApp) {
                    renderChatsList();
                }
                if (activeTicketId) {
                    const activeChat = chatsData.find(chat => chat.id === activeTicketId);
                    if (activeChat) setAvatar('chat-header-avatar', getChatDisplayName(activeChat), activeChat.empresa_logo || activeChat.profile_picture || contactPhotoMap.get(contactPhoneKey(activeChat.whatsapp_cliente)) || contactPictureUrl(activeChat.whatsapp_cliente, activeChat.whatsapp_instance));
                }
            } catch (_) {
            } finally {
                contactsLoadingPromise = null;
            }
        })();
        return contactsLoadingPromise;
    }

    let imagePreviewItems = [];
    let imagePreviewIndex = -1;

    function renderImagePreview() {
        const modal = document.getElementById('image-preview-modal');
        const image = document.getElementById('image-preview-content');
        const previous = document.getElementById('image-preview-prev');
        const next = document.getElementById('image-preview-next');
        const counter = document.getElementById('image-preview-counter');
        const item = imagePreviewItems[imagePreviewIndex];
        if (!modal || !image || !item) return;

        image.src = item.dataset.imageUrl || item.href;
        image.alt = item.querySelector('img')?.alt || 'Imagem ampliada';
        const hasMultipleImages = imagePreviewItems.length > 1;
        previous?.classList.toggle('hidden', !hasMultipleImages);
        next?.classList.toggle('hidden', !hasMultipleImages);
        if (previous) previous.disabled = imagePreviewIndex === 0;
        if (next) next.disabled = imagePreviewIndex === imagePreviewItems.length - 1;
        if (counter) {
            counter.textContent = hasMultipleImages ? `${imagePreviewIndex + 1} / ${imagePreviewItems.length}` : '';
            counter.classList.toggle('hidden', !hasMultipleImages);
        }
        modal.classList.add('is-open');
        document.body.classList.add('overflow-hidden');
    }

    function openImagePreview(trigger) {
        const timeline = document.getElementById('chat-timeline');
        if (!timeline || !trigger) return;
        imagePreviewItems = Array.from(timeline.querySelectorAll('.media-image-trigger'));
        imagePreviewIndex = imagePreviewItems.indexOf(trigger);
        if (imagePreviewIndex < 0) return;
        renderImagePreview();
    }

    function navigateImagePreview(direction) {
        const nextIndex = imagePreviewIndex + direction;
        if (nextIndex < 0 || nextIndex >= imagePreviewItems.length) return;
        imagePreviewIndex = nextIndex;
        renderImagePreview();
    }

    function closeImagePreview() {
        const modal = document.getElementById('image-preview-modal');
        const image = document.getElementById('image-preview-content');
        modal?.classList.remove('is-open');
        image?.removeAttribute('src');
        imagePreviewItems = [];
        imagePreviewIndex = -1;
        document.body.classList.remove('overflow-hidden');
    }

    async function downloadMediaUrl(url, filename = 'foto.jpg', showToast = true, allowPicker = true) {
        if (!url) return;
        try {
            if (showToast) mostrarToast('Baixando mídia...');
            const cleanUrl = url.split('?')[0];
            const safeName = filename || cleanUrl.split('/').pop() || 'foto.jpg';
            const res = await fetch(url);
            if (!res.ok) throw new Error('Status ' + res.status);
            const blob = await res.blob();

            // 1. Tentar abrir a janela nativa do Windows "Salvar como..."
            if (allowPicker && typeof window.showSaveFilePicker === 'function') {
                try {
                    const ext = safeName.split('.').pop().toLowerCase() || 'jpg';
                    const handle = await window.showSaveFilePicker({
                        suggestedName: safeName,
                        types: [{
                            description: 'Arquivo de Mídia',
                            accept: { [blob.type || 'application/octet-stream']: ['.' + ext] }
                        }]
                    });
                    const writable = await handle.createWritable();
                    await writable.write(blob);
                    await writable.close();
                    if (showToast) mostrarToast('Arquivo salvo com sucesso!');
                    return;
                } catch (pickerErr) {
                    if (pickerErr.name === 'AbortError') {
                        // O usuário cancelou a janela de salvar
                        return;
                    }
                    console.warn('showSaveFilePicker indisponível ou recusado:', pickerErr);
                }
            }

            // 2. Fallback: download automático direto para a pasta Downloads do Windows
            const blobUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.style.display = 'none';
            link.href = blobUrl;
            link.download = safeName;
            document.body.appendChild(link);
            link.click();
            setTimeout(() => {
                URL.revokeObjectURL(blobUrl);
                link.remove();
            }, 1500);
            if (showToast) mostrarToast(`Salvo na sua pasta Downloads: ${safeName}`);
        } catch (err) {
            console.warn('Fallback download:', err);
            const link = document.createElement('a');
            link.style.display = 'none';
            link.href = url;
            link.download = filename || 'foto.jpg';
            link.target = '_blank';
            document.body.appendChild(link);
            link.click();
            setTimeout(() => link.remove(), 1500);
            if (showToast) mostrarToast(`Salvo na sua pasta Downloads: ${filename || 'foto.jpg'}`);
        }
    }

    function downloadCurrentImage(event) {
        event?.stopPropagation?.();
        const item = imagePreviewItems[imagePreviewIndex];
        if (!item) return;
        const url = item.dataset.imageUrl || item.href;
        const filename = (url || '').split('/').pop().split('?')[0] || 'foto.jpg';
        downloadMediaUrl(url, filename);
    }

    async function downloadAlbumPhotos(album) {
        const rows = Array.from(album.querySelectorAll(':scope > .message-row[data-album-image="true"]'));
        if (!rows.length) return;
        mostrarToast(`Baixando ${rows.length} foto${rows.length > 1 ? 's' : ''}...`);
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const link = row.querySelector('.media-image-trigger');
            const url = link?.dataset?.imageUrl || link?.href;
            if (url) {
                const ext = url.split('.').pop().split('?')[0].toLowerCase() || 'jpg';
                const filename = `foto_${i + 1}.${ext.length <= 4 ? ext : 'jpg'}`;
                await downloadMediaUrl(url, filename, false, false);
                if (i < rows.length - 1) {
                    await new Promise(r => setTimeout(r, 450));
                }
            }
        }
        mostrarToast('Fotos salvas na pasta Downloads');
    }

    document.addEventListener('click', (event) => {
        const trigger = event.target.closest?.('.media-image-trigger');
        if (trigger) {
            event.preventDefault();
            event.stopPropagation();
            openImagePreview(trigger);
            return;
        }
        if (event.target.closest?.('#image-preview-prev')) {
            navigateImagePreview(-1);
            return;
        }
        if (event.target.closest?.('#image-preview-next')) {
            navigateImagePreview(1);
            return;
        }
        if (event.target.id === 'image-preview-modal' || event.target.closest?.('#image-preview-close')) closeImagePreview();
    });
    document.addEventListener('keydown', (event) => {
        const modal = document.getElementById('image-preview-modal');
        if (!modal?.classList.contains('is-open')) return;
        if (event.key === 'Escape') closeImagePreview();
        if (event.key === 'ArrowLeft') navigateImagePreview(-1);
        if (event.key === 'ArrowRight') navigateImagePreview(1);
    });

    function escapeHtml(value) {
        return String(value || '').replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
    }

    function reactionPeopleTitle(message) {
        try {
            const people = JSON.parse(message.reacao_detalhes || '[]');
            const names = people.filter(item => item && item.name).map(item => item.name);
            return names.length ? `Reagiram: ${names.join(', ')}` : 'Reação recebida';
        } catch (_) {
            return 'Reação recebida';
        }
    }

    function showReactionPeople(messageId, event) {
        event?.preventDefault();
        event?.stopPropagation();
        document.querySelectorAll('.reaction-people-popover').forEach(item => item.remove());
        const message = window.__messageCache?.[messageId];
        const badge = event?.currentTarget;
        if (!message || !badge) return;
        let people = [];
        try {
            const parsed = JSON.parse(message.reacao_detalhes || '[]');
            people = Array.isArray(parsed) ? parsed.filter(item => item && item.name) : [];
        } catch (_) {}
        if (!people.length) people = [{name: 'Você', emoji: message.reacao || ''}];
        const popover = document.createElement('div');
        popover.className = 'reaction-people-popover fixed z-[100] min-w-[190px] max-w-[260px] rounded-xl border border-white/10 bg-slate-800 p-3 text-xs text-slate-200 shadow-2xl';
        popover.innerHTML = `<div class="mb-2 border-b border-white/10 pb-2 text-[10px] font-black uppercase tracking-wider text-emerald-300">${escapeHtml(message.reacao || 'Reações')} · ${people.length}</div>${people.map(person => `<div class="flex items-center gap-2 py-1"><span class="text-base">${escapeHtml(person.emoji || message.reacao || '')}</span><span class="truncate">${escapeHtml(person.name)}</span></div>`).join('')}`;
        document.body.appendChild(popover);
        const rect = badge.getBoundingClientRect();
        const left = Math.min(Math.max(8, rect.left), window.innerWidth - popover.offsetWidth - 8);
        const top = rect.top > 150 ? rect.top - popover.offsetHeight - 8 : rect.bottom + 8;
        popover.style.left = `${left}px`;
        popover.style.top = `${Math.max(8, top)}px`;
        setTimeout(() => {
            const close = (click) => {
                if (!click.target.closest('.reaction-people-popover') && click.target !== badge) {
                    popover.remove();
                    document.removeEventListener('click', close, true);
                }
            };
            document.addEventListener('click', close, true);
        }, 0);
    }

    function getReplyPreviewText(rawMessage) {
        const raw = String(rawMessage || '').trim();
        let value = raw;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            if (!value.startsWith('{') && !value.startsWith('"')) break;
            try {
                const parsed = JSON.parse(value);
                if (parsed && typeof parsed === 'object' && parsed.__wa_media__) {
                    const labels = { image: 'Foto', video: 'Vídeo', audio: 'Áudio', document: 'Documento', gif: 'GIF', sticker: 'Figurinha' };
                    return `📎 ${labels[parsed.type] || 'Arquivo'}${parsed.filename ? `: ${parsed.filename}` : ''}`;
                }
                if (typeof parsed === 'string') { value = parsed.trim(); continue; }
            } catch (_) {}
            break;
        }
        return raw || 'Mensagem recebida';
    }

    function renderReplyQuote(rawMessage) {
        const raw = String(rawMessage || '').trim();
        let value = raw;
        let media = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            if (!value.startsWith('{') && !value.startsWith('"')) break;
            try {
                const parsed = JSON.parse(value);
                if (parsed && typeof parsed === 'object' && parsed.__wa_media__) { media = parsed; break; }
                if (typeof parsed === 'string') { value = parsed.trim(); continue; }
            } catch (_) {}
            break;
        }
        if (media?.url) {
            const mediaUrl = escapeHtml(new URL(media.url, window.location.origin).href);
            const typeLabel = escapeHtml(getReplyPreviewText(raw));
            if (['image', 'gif', 'sticker'].includes(String(media.type || '').toLowerCase())) {
                return `<span class="inline-flex items-center gap-2"><img src="${mediaUrl}" class="h-9 w-9 rounded object-cover" alt="Prévia da mídia"><span>${typeLabel}</span></span>`;
            }
            return `<span>${typeLabel}</span>`;
        }
        return escapeHtml(getReplyPreviewText(raw));
    }

    function replyToMessage(messageId) {
        const row = document.querySelector(`[data-message-id="${messageId}"]`);
        if (!row) return;
        replyToMessageState = { id: messageId, text: getReplyPreviewText(row.dataset.messageText || ''), user: row.querySelector('.bubble')?.firstElementChild?.textContent || 'Mensagem' };
        document.getElementById('reply-preview-user').textContent = replyToMessageState.user;
        document.getElementById('reply-preview-text').textContent = replyToMessageState.text;
        const preview = document.getElementById('reply-preview');
        preview.classList.remove('hidden');
        preview.classList.add('flex');
        document.getElementById('msg-input')?.focus();
    }

    function cancelReply() {
        replyToMessageState = null;
        const preview = document.getElementById('reply-preview');
        preview?.classList.add('hidden');
        preview?.classList.remove('flex');
    }

    function atualizarSelecaoMensagens() {
        const count = selectedMessageIds.size;
        const label = document.getElementById('selected-message-count');
        if (label) label.textContent = `${count} mensagem${count === 1 ? '' : 'ns'} selecionada${count === 1 ? '' : 's'}`;
    }

    function toggleSelecaoMensagem(messageId) {
        const key = String(messageId);
        if (selectedMessageIds.has(key)) selectedMessageIds.delete(key);
        else selectedMessageIds.add(key);
        document.querySelector(`[data-message-id="${messageId}"]`)?.classList.toggle('message-selected', selectedMessageIds.has(key));
        atualizarSelecaoMensagens();
    }

    function adicionarCheckboxSelecao(row) {
        if (!row || row.querySelector('.message-selection-checkbox')) return;
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'message-selection-checkbox';
        checkbox.checked = selectedMessageIds.has(String(row.dataset.messageId));
        checkbox.setAttribute('aria-label', 'Selecionar mensagem');
        checkbox.addEventListener('click', event => event.stopPropagation());
        checkbox.addEventListener('change', () => {
            const key = String(row.dataset.messageId);
            if (checkbox.checked) selectedMessageIds.add(key);
            else selectedMessageIds.delete(key);
            row.classList.toggle('message-selected', checkbox.checked);
            atualizarSelecaoMensagens();
        });
        const bubble = row.querySelector('.bubble');
        if (row.classList.contains('justify-end')) row.appendChild(checkbox);
        else row.insertBefore(checkbox, bubble);
    }

    function atualizarCheckboxesSelecao() {
        document.querySelectorAll('.message-row').forEach(adicionarCheckboxSelecao);
    }

    function iniciarSelecaoMensagem(messageId) {
        messageSelectionMode = true;
        document.getElementById('chat-timeline')?.classList.add('message-selection-active');
        selectedMessageIds.clear();
        document.querySelectorAll('.message-selected').forEach(row => row.classList.remove('message-selected'));
        toggleSelecaoMensagem(messageId);
        atualizarCheckboxesSelecao();
        const bar = document.getElementById('message-selection-bar');
        if (bar) {
            const timeline = document.getElementById('chat-timeline');
            if (timeline && bar.parentElement !== timeline.parentElement) timeline.parentElement.insertBefore(bar, timeline);
            bar.innerHTML = `<button type="button" onclick="cancelarSelecaoMensagens()" class="flex h-9 w-9 items-center justify-center rounded-full text-2xl text-slate-800 hover:bg-slate-200" title="Cancelar seleção">×</button><span id="selected-message-count" class="mr-auto text-sm font-semibold text-slate-800">0 itens selecionados</span><button type="button" onclick="encaminharMensagensSelecionadas()" class="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-xl text-slate-800 hover:bg-slate-200" title="Encaminhar mensagens">↗</button>`;
            bar.classList.remove('hidden');
            bar.classList.add('flex');
            bar.style.display = 'flex';
            bar.style.position = 'absolute';
            bar.style.top = 'auto';
            bar.style.bottom = '0';
            bar.style.left = '0';
            bar.style.right = '0';
            bar.style.zIndex = '80';
        }
        atualizarSelecaoMensagens();
    }

    function cancelarSelecaoMensagens() {
        messageSelectionMode = false;
        document.getElementById('chat-timeline')?.classList.remove('message-selection-active');
        selectedMessageIds.clear();
        document.querySelectorAll('.message-selected').forEach(row => row.classList.remove('message-selected'));
        document.querySelectorAll('.message-selection-checkbox').forEach(checkbox => checkbox.remove());
        const bar = document.getElementById('message-selection-bar');
        if (bar) {
            bar.classList.add('hidden');
            bar.classList.remove('flex');
            bar.style.display = 'none';
        }
        atualizarSelecaoMensagens();
    }

    function sameTicket(a, b) {
        return a != null && b != null && String(a) === String(b);
    }

    function _isGroupChat(c) {
        return String(c?.whatsapp_cliente || '').toLowerCase().endsWith('@g.us');
    }

    function getChatDisplayName(chat) {
        if (!chat) return 'Contato sem nome';
        if (_isGroupChat(chat)) return chat.usuario || `Grupo WhatsApp · ${String(chat.whatsapp_cliente || '').split('@')[0]}`;
        return chat.usuario || 'Contato sem nome';
    }

    function playNotificationSound() {
        try {
            audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
            if (audioContext.state === 'suspended') audioContext.resume();
            const oscillator = audioContext.createOscillator();
            const gain = audioContext.createGain();
            oscillator.type = 'sine';
            oscillator.frequency.value = 880;
            gain.gain.setValueAtTime(.0001, audioContext.currentTime);
            gain.gain.exponentialRampToValueAtTime(.12, audioContext.currentTime + .015);
            gain.gain.exponentialRampToValueAtTime(.0001, audioContext.currentTime + .22);
            oscillator.connect(gain).connect(audioContext.destination);
            oscillator.start();
            oscillator.stop(audioContext.currentTime + .24);
        } catch (_) {
            const sound = document.getElementById('notif-sound');
            if (sound) { sound.currentTime = 0; sound.play().catch(() => {}); }
        }
    }

    function mostrarToast(message, title = 'Central de Atendimento') {
        const toast = document.getElementById('attendance-toast');
        if (!toast) return;
        document.getElementById('attendance-toast-title').textContent = title;
        document.getElementById('attendance-toast-message').textContent = message;
        toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toast.classList.remove('show'), 4500);
    }

    async function notifyIncomingMessage(data, isNewChat = false) {
        const incomingText = String(data.preview || data.mensagem || '').trim();
        // As opções numéricas do robô são apenas etapas do menu e não devem
        // interromper o operador com uma notificação do Windows.
        if (/^[0-5]$/.test(incomingText)) return;
        playNotificationSound();
        const name = data.usuario || 'Cliente';
        const rawPreview = data.preview || data.mensagem || 'Nova mensagem recebida';
        const isTauriApp = !!(window.__TAURI_INTERNALS__ || window.__TAURI__);
        const preview = formatMessagePreview(rawPreview);
        let mediaTitle = isNewChat ? 'Novo atendimento' : 'Nova mensagem';
        let isMediaPreview = false;
        try {
            const media = JSON.parse(rawPreview);
            if (media && media.__wa_media__ && media.type === 'gif') { mediaTitle = 'Novo GIF'; isMediaPreview = true; }
            else if (media && media.__wa_media__ && media.type === 'sticker') { mediaTitle = 'Novo sticker'; isMediaPreview = true; }
            else if (media && media.__wa_media__) mediaTitle = 'Nova mídia';
        } catch (_) {}
        if (!isMediaPreview) {
            try { isMediaPreview = Boolean(JSON.parse(rawPreview)?.__wa_media__); } catch (_) {}
        }
        // O Tauri possui alerta nativo próprio; não exibir o toast dentro da
        // janela, pois ele cobre a fila de atendimentos. No navegador web,
        // o toast continua disponível normalmente.
        if (!isTauriApp) {
            mostrarToast(`${name}: ${preview}`, mediaTitle);
        }

        // Título piscante sempre (mesmo com o app em foco mas sem olhar a fila)
        startTitleBlink(mediaTitle);

        // Notificação nativa do Windows via Tauri (funciona mesmo com app minimizado)
        if (isTauriApp) {
            // Evita que o Windows coalesça várias fotos idênticas do mesmo álbum.
            const nativePreview = preview;
            nativeNotificationQueue = nativeNotificationQueue
                .catch(() => {})
                .then(async () => {
                    try {
                        const invokeResult = window.__TAURI_INTERNALS__
                            ? window.__TAURI_INTERNALS__.invoke('trigger_message_alert', { sender: name, preview: nativePreview })
                            : window.__TAURI__.core.invoke('trigger_message_alert', { sender: name, preview: nativePreview });
                        await Promise.race([
                            Promise.resolve(invokeResult),
                            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500))
                        ]);
                    } catch (_) {
                // fallback: notificação do browser
                if ('Notification' in window && Notification.permission === 'granted') {
                    new Notification(mediaTitle, { body: `${name}: ${preview}` });
                    }
                    }
                    await new Promise(resolve => setTimeout(resolve, 350));
                });
            await nativeNotificationQueue;
        } else {
            // No browser web, usa Notification API padrão
            if ('Notification' in window && Notification.permission === 'granted') {
                new Notification(mediaTitle, { body: `${name}: ${preview}` });
            } else if ('Notification' in window && Notification.permission === 'default') {
                Notification.requestPermission().then(p => {
                    if (p === 'granted') new Notification(mediaTitle, { body: `${name}: ${preview}` });
                });
            }
        }
    }

    function notifyAppointmentConfirmation(data, action = 'confirmado') {
        const preview = `Agendamento automático ${action}: ${data.nome_cliente || 'Cliente'} — ${data.data_hora || ''} — ${data.servico || 'Atendimento'}`;
        const tauri = window.__TAURI_INTERNALS__ || window.__TAURI__;
        if (tauri) {
            const invoke = window.__TAURI_INTERNALS__
                ? (command, args) => window.__TAURI_INTERNALS__.invoke(command, args)
                : (command, args) => window.__TAURI__.core.invoke(command, args);
            Promise.resolve(invoke('trigger_message_alert', {
                sender: 'Agendamento automático',
                preview
            })).catch(() => notifyIncomingMessage({
                usuario: 'Agendamento automático',
                preview
            }));
            return;
        }
        notifyIncomingMessage({ usuario: 'Agendamento automático', preview });
    }

    const groupCatalog = [
        { id: 'todos', label: 'Todos' },
        { id: 'atendimento', label: 'Atendimento' },
        { id: 'suporte', label: 'Suporte' },
        { id: 'rede', label: 'Rede' },
        { id: 'financeiro', label: 'Financeiro' },
        { id: 'urgente', label: 'Urgente' }
    ];

    function formatDisplayPhone(value) {
        if (!value) return '--';
        const raw = String(value).trim();
        if (raw.toLowerCase().includes('@lid')) return 'Número não disponível';
        if (raw.includes('@lid')) return 'Telefone não disponível';
        let digits = raw.split('@')[0].split(':')[0].replace(/\D/g, '');
        if (!digits) return '--';
        
        // Se for número nacional sem DDI (10 ou 11 dígitos), assume Brasil (55)
        if (digits.length === 10 || digits.length === 11) {
            digits = `55${digits}`;
        }
        
        if (digits.startsWith('55') && digits.length === 13) {
            return `+55 (${digits.slice(2, 4)}) ${digits[4]} ${digits.slice(5, 9)}-${digits.slice(9)}`;
        }
        if (digits.startsWith('55') && digits.length === 12) {
            return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
        }
        return `+${digits}`;
    }

    function getChatGroup(chat) {
        const categoria = (chat.categoria || '').toLowerCase();
        const prioridade = (chat.prioridade || '').toLowerCase();

        if (prioridade.includes('alta') || chat.status === 'Urgente') return 'urgente';
        if (categoria.includes('rede') || categoria.includes('internet')) return 'rede';
        if (categoria.includes('impress') || categoria.includes('hardware') || categoria.includes('computador')) return 'suporte';
        if (categoria.includes('finance') || categoria.includes('pagamento')) return 'financeiro';
        return 'atendimento';
    }

    function getGroupLabel(groupId) {
        return groupCatalog.find(g => g.id === groupId)?.label || 'Atendimento';
    }

    function formatMessagePreview(message, isMe = false) {
        if (!message) return 'Nova conversa';
        if (message === '[Mensagem]' || message === '[Mensagem recebida]') return 'Mensagem recebida';
        try {
            const media = JSON.parse(message);
            if (media && media.__wa_media__) {
                if (media.type === 'gif') return isMe ? '🎬 GIF enviado' : '🎬 GIF recebido';
                if (media.type === 'sticker') return isMe ? '🙂 Sticker enviado' : '🙂 Sticker recebido';
                const labels = {
                    audio: isMe ? '🎧 Áudio enviado' : '🎧 Áudio',
                    image: isMe ? '📷 Foto enviada' : '📷 Foto',
                    video: isMe ? '🎥 Vídeo enviado' : '🎥 Vídeo',
                    document: isMe ? '📄 Documento enviado' : '📄 Documento'
                };
                return labels[media.type] || '📎 Mídia';
            }
        } catch (_) {}
        return message;
    }

    function renderGroupsList() {
        const groupsList = document.getElementById('groups-list');
        if (!groupsList) return;

        groupsList.innerHTML = '';

        const groupCounts = {};
        chatsData.forEach(chat => {
            const groupId = getChatGroup(chat);
            groupCounts[groupId] = (groupCounts[groupId] || 0) + 1;
        });

        groupCatalog.forEach(group => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `group-pill rounded-full px-3 py-1.5 text-[10px] font-black uppercase tracking-[0.14em] ${currentGroup === group.id ? 'active' : ''}`;
            button.textContent = `${group.label}${group.id === 'todos' ? '' : ` (${groupCounts[group.id] || 0})`}`;
            button.onclick = () => {
                currentGroup = group.id;
                renderGroupsList();
                renderChatsList();
                renderContactsList();
            };
            groupsList.appendChild(button);
        });
    }

    function renderContactsList() {
        const container = document.getElementById('contacts-list');
        const counter = document.getElementById('contacts-count');
        if (!container || !counter) return;

        const contacts = chatsData
            .filter(chat => chat.usuario)
            .map(chat => ({
                id: chat.id,
                name: chat.usuario,
                phone: chat.whatsapp_cliente || '--',
                group: getChatGroup(chat),
                status: chat.assigned_user ? 'Em atendimento' : 'Disponível',
                lastMessage: formatMessagePreview(chat.ultima_mensagem)
            }));

        const filteredContacts = currentGroup === 'todos'
            ? contacts
            : contacts.filter(contact => contact.group === currentGroup);

        counter.textContent = String(filteredContacts.length);

        if (filteredContacts.length === 0) {
            container.innerHTML = '<div class="px-3 py-5 text-center text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">Sem contatos</div>';
            return;
        }

        container.innerHTML = filteredContacts.map(contact => `
            <div class="contact-row p-2 ${activeTicketId === contact.id ? 'active' : ''}" data-contact-id="${contact.id}">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2">
                        <div class="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-500/10 text-[11px] font-black text-indigo-300">
                            ${contact.name.substring(0, 2).toUpperCase()}
                        </div>
                        <div class="min-w-0">
                            <div class="truncate text-[12px] font-bold text-white">${contact.name}</div>
                            <div class="truncate text-[10px] text-slate-400">${contact.lastMessage}</div>
                        </div>
                    </div>
                    <span class="shrink-0 rounded-full bg-white/5 px-1.5 py-0.5 text-[8px] font-black uppercase tracking-[0.12em] text-slate-300">${contact.status}</span>
                </div>
            </div>
        `).join('');

        container.querySelectorAll('.contact-row').forEach(item => {
            item.addEventListener('click', () => {
                const id = Number(item.dataset.contactId);
                if (id) openChat(id);
            });
        });
    }

    function chatLastActivity(chat) {
        const parsed = Date.parse(chat?.data_ultima_mensagem_iso || '');
        if (Number.isFinite(parsed)) return parsed;
        const fallback = String(chat?.data_abertura || '').match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/);
        return fallback
            ? new Date(Number(fallback[3]), Number(fallback[2]) - 1, Number(fallback[1]), Number(fallback[4]), Number(fallback[5])).getTime()
            : 0;
    }

    function sortChatsByLastActivity(chats) {
        return chats.sort((a, b) => chatLastActivity(b) - chatLastActivity(a));
    }

    // --- Carregamento da Lista de Chats ---

    async function loadQuickReplies() {
        const select = document.getElementById('quick-replies');
        if (!select) return;
        try {
            const res = await fetch('/api/whatsapp/templates');
            if (!res.ok) return;
            const templates = await res.json();
            templates.forEach(template => {
                const option = document.createElement('option');
                option.value = template.body || '';
                option.textContent = template.title || 'Resposta rápida';
                select.appendChild(option);
            });
        } catch (e) {
            console.warn('Respostas rápidas indisponíveis', e);
        }
    }

    function useQuickReply(text) {
        const input = document.getElementById('msg-input');
        const select = document.getElementById('quick-replies');
        if (input && text) {
            input.value = text;
            input.focus();
            input.dispatchEvent(new Event('input'));
        }
        if (select) select.value = '';
    }

    let chatsPendingReload = false;
    async function loadChats() {
        if (sessionExpired) return;
        if (chatsLoading) {
            chatsPendingReload = true;
            return;
        }
        chatsLoading = true;
        const listDiv = document.getElementById('chats-list');
        try {
            let res;
            let requestAttempt = 0;
            while (true) {
                try {
                    // A lista pode consultar a presença das instâncias; damos
                    // tempo suficiente sem aumentar o intervalo de atualização.
                    res = await fetchWithTimeout('/api/whatsapp/chats', {
                        cache: 'no-store',
                        credentials: 'include',
                        headers: { 'Accept': 'application/json' }
                    }, 30000);
                    break;
                } catch (requestError) {
                    // Em uma oscilação ou resposta lenta, tenta uma única vez
                    // para não mostrar falso erro ao usuário.
                    if (requestError?.name === 'AbortError' && requestAttempt === 0 && !sessionExpired) {
                        requestAttempt += 1;
                        await new Promise(resolve => setTimeout(resolve, 500));
                        continue;
                    }
                    throw requestError;
                }
            }
            if (!res.ok) {
                if (res.status === 401 || res.status === 403) {
                    const authError = new Error('Sessao expirada. Faca login novamente.');
                    authError.sessionExpired = true;
                    throw authError;
                }
                throw new Error(`Servidor retornou HTTP ${res.status}.`);
            }
            const incomingChats = await res.json();
            if (!Array.isArray(incomingChats)) {
                throw new Error('Resposta invalida da API de conversas.');
            }
            if (notificationSnapshotReady) {
                incomingChats.forEach(chat => {
                    const key = String(chat.id);
                    const unread = Number(chat.unread_admin || 0);
                    const previous = Number(notificationSnapshot.get(key) || 0);
                    if (unread > previous && !sameTicket(chat.id, activeTicketId)) {
                        notifyIncomingMessage({
                            usuario: getChatDisplayName(chat),
                            preview: chat.ultima_mensagem || 'Nova mensagem recebida'
                        });
                    }
                });
            }
            notificationSnapshot = new Map(incomingChats.map(chat => [String(chat.id), Number(chat.unread_admin || 0)]));
            notificationSnapshotReady = true;
            chatsData = incomingChats;
            renderGroupsList();
            renderContactsList();
            renderChatsList();
            // A lista principal aparece primeiro; fotos e contatos são
            // enriquecimento visual e não devem atrasar a abertura.
            window.setTimeout(() => loadContactPhotos(), 250);
        } catch(e) {
            console.error("Erro ao carregar chats:", e);
            if (e.sessionExpired) {
                markSessionExpired();
                if (listDiv) {
                    listDiv.innerHTML = `<div class="text-center py-10 px-4 text-amber-300 text-xs font-bold">
                        <div class="mb-3">Sessao expirada.</div>
                        <div class="mb-4 text-slate-400 font-normal">Faca login novamente para carregar as conversas.</div>
                        <a href="/atendimento/login?desktop=1" class="inline-block rounded-lg bg-emerald-500/20 px-4 py-2 text-emerald-300 hover:bg-emerald-500/30">Fazer login</a>
                    </div>`;
                }
                return;
            }
            if (listDiv && !chatsData.length) {
                listDiv.innerHTML = `<div class="text-center py-10 px-4 text-amber-300 text-xs font-bold">
                    <div class="mb-3">Nao foi possivel carregar as conversas.</div>
                    <div class="mb-4 text-slate-400 font-normal">${e.message || 'Verifique a conexao com o servidor.'}</div>
                    <button onclick="loadChats()" class="rounded-lg bg-emerald-500/20 px-4 py-2 text-emerald-300 hover:bg-emerald-500/30">Tentar novamente</button>
                </div>`;
            }
        } finally {
            chatsLoading = false;
            if (chatsPendingReload) {
                chatsPendingReload = false;
                setTimeout(loadChats, 100);
            }
        }
    }

    function renderChatsList() {
        const listDiv = document.getElementById('chats-list');
        listDiv.innerHTML = '';
        // Mensagens de grupos ficam somente na aba Grupos e não entram na fila.
        const queueWaiting = chatsData.filter(c => !_isGroupChat(c) && c.status === 'Aberto' && !c.assigned_user).length;
        const queueBadge = document.getElementById('queue-waiting-count');
        if (queueBadge) {
            queueBadge.textContent = queueWaiting;
            queueBadge.classList.toggle('hidden', queueWaiting === 0);
        }
        const groupsUnread = chatsData.filter(c => String(c.whatsapp_cliente || '').toLowerCase().endsWith('@g.us') && Number(c.unread_admin || 0) > 0)
            .reduce((total, c) => total + Number(c.unread_admin || 0), 0);
        const groupsBadge = document.getElementById('groups-unread-count');
        if (groupsBadge) {
            groupsBadge.textContent = groupsUnread;
            groupsBadge.classList.toggle('hidden', groupsUnread === 0);
        }
        const myChatActive = chatsData.filter(c => !_isGroupChat(c) && c.status !== 'Resolvido' && c.assigned_user && (c.assigned_user === currentUser || is_admin)).length;
        const myChatBadge = document.getElementById('mychat-active-count');
        if (myChatBadge) {
            myChatBadge.textContent = myChatActive;
            myChatBadge.classList.toggle('hidden', myChatActive === 0);
        }
        
        let filtered = [];
        const isGroupChat = _isGroupChat;
        if (currentQueue === 'grupos') {
            const gruposMap = new Map();
            chatsData.filter(c => isGroupChat(c)).forEach(c => {
                const previous = gruposMap.get(c.whatsapp_cliente);
                if (!previous || chatLastActivity(c) > chatLastActivity(previous)) {
                    gruposMap.set(c.whatsapp_cliente, c);
                }
            });
            filtered = sortChatsByLastActivity(Array.from(gruposMap.values()));
        } else if (currentQueue === 'aguardando') {
            filtered = chatsData.filter(c => !isGroupChat(c) && c.status === 'Aberto' && !c.assigned_user);
        } else if (currentQueue === 'resolvidos') {
            filtered = chatsData.filter(c => !isGroupChat(c) && c.status === 'Resolvido');
        } else {
            // Meu Chat mostra somente atendimentos assumidos pelo usuário atual.
            // Os atendimentos sem operador ficam exclusivamente na Fila,
            // inclusive para usuários com permissão de gerenciamento.
            filtered = chatsData.filter(c => !isGroupChat(c) && c.status !== 'Resolvido' && c.assigned_user && (c.assigned_user === currentUser || is_admin));
        }

        if (currentGroup !== 'todos') {
            filtered = filtered.filter(c => getChatGroup(c) === currentGroup);
        }

        const searchInput = document.getElementById('chat-search');
        const query = (searchInput?.value || '').trim().toLowerCase();
        const clearBtn = document.getElementById('chat-search-clear');
        if (clearBtn) clearBtn.classList.toggle('hidden', !query);

        let matchingContacts = [];
        const queryDigits = query.replace(/\D/g, '');

        if (query) {
            // Com uma busca ativa, pesquisa em todas as conversas abertas
            // A pesquisa não deve retornar conversas resolvidas/antigas.
            // Para iniciar um novo atendimento, o operador deve usar o contato.
            // A busca digitada serve para localizar contatos e iniciar conversa.
            // Não exibe conversas da fila nem do histórico resolvido.
            filtered = currentQueue === 'aguardando'
                ? []
                : filtered.filter(chat => [chat.usuario, chat.whatsapp_cliente, chat.ultima_mensagem, chat.assigned_user, chat.categoria, chat.prioridade]
                    .some(value => String(value || '').toLowerCase().includes(query)));

            // Pesquisa também nos contatos da agenda do WhatsApp
            // Apenas evita duplicar contatos que já possuem conversa ATIVA (não finalizada) exibida
            const activePhones = new Set(filtered.filter(c => c.status !== 'Resolvido').map(c => contactPhoneKey(c.whatsapp_cliente)));
            matchingContacts = (allWhatsAppContacts || []).filter(contact => {
                const name = String(contact.name || '').toLowerCase();
                const num = String(contact.number || '');
                const comp = String(contact.company || '').toLowerCase();
                const matchesText = name.includes(query) || comp.includes(query);
                const matchesNum = queryDigits.length >= 3 && num.includes(queryDigits);
                if (!matchesText && !matchesNum) return false;
                // Exibe contato se não houver conversa ativa com ele
                return !activePhones.has(contactPhoneKey(contact.number));
            });
            if (currentQueue !== 'aguardando') matchingContacts = [];
        }

        // Mantém qualquer fila ordenada pela atividade mais recente
        filtered = sortChatsByLastActivity(filtered);
        
        // Verifica se há um número digitado diretamente para nova conversa
        const isDirectNumber = Boolean(
            query &&
            queryDigits.length >= 10 &&
            queryDigits.length <= 13 &&
            !filtered.some(c => contactPhoneKey(c.whatsapp_cliente).includes(queryDigits)) &&
            !matchingContacts.some(c => contactPhoneKey(c.number).includes(queryDigits))
        );

        if (filtered.length === 0 && matchingContacts.length === 0 && !isDirectNumber) {
            if (query) {
                listDiv.innerHTML = `<div class="flex flex-col items-center px-5 py-14 text-center"><div class="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-white/5 text-slate-500">🔍</div><strong class="text-xs font-black uppercase tracking-wide text-slate-400">Nenhum resultado</strong><span class="mt-2 max-w-[210px] text-[10px] leading-relaxed text-slate-600">Nenhuma conversa ou contato encontrado para "${escapeHtml(query)}"</span></div>`;
            } else {
                const emptyMessages = {
                    atendendo: ['Seu chat está vazio', 'Atendimentos assumidos por você aparecerão aqui.'],
                    aguardando: ['A fila está tranquila', 'Novos chamados do WhatsApp aparecerão aqui.'],
                    resolvidos: ['Nenhum atendimento resolvido', 'Os chamados finalizados aparecerão nesta aba.']
                };
                const [title, description] = emptyMessages[currentQueue] || emptyMessages.atendendo;
                listDiv.innerHTML = `<div class="flex flex-col items-center px-5 py-14 text-center"><div class="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-white/5 text-slate-500">✉</div><strong class="text-xs font-black uppercase tracking-wide text-slate-400">${title}</strong><span class="mt-2 max-w-[210px] text-[10px] leading-relaxed text-slate-600">${description}</span></div>`;
            }
            return;
        }

        // Se houver busca com ambos (conversas e contatos), exibe cabeçalho para conversas
        if (query && filtered.length > 0 && (matchingContacts.length > 0 || isDirectNumber)) {
            const chatsHeader = document.createElement('div');
            chatsHeader.className = 'px-2 pt-1 pb-1 flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-500';
            chatsHeader.innerHTML = `<span>Conversas em Andamento (${filtered.length})</span>`;
            listDiv.appendChild(chatsHeader);
        }
        
        filtered.forEach(c => {
            const card = document.createElement('div');
            const unreadCount = Number(c.unread_admin || 0);
            const myChatUnread = currentQueue === 'atendendo' && unreadCount > 0;
            card.className = `chat-card relative p-3 border-b border-white/5 cursor-pointer flex items-center justify-between gap-3 ${activeTicketId === c.id ? 'active' : ''} ${unreadCount > 0 ? 'unread' : ''} ${myChatUnread ? 'mychat-unread' : ''}`;
            card.id = `chat-card-${c.id}`;
            card.onclick = () => openChat(c.id);

            let badge = '';
            if (unreadCount > 0) {
                const unreadColor = myChatUnread ? 'bg-red-500 text-white' : 'bg-[#00a884] text-[#111b21]';
                badge = `<span title="Mensagens não lidas" aria-label="${unreadCount} mensagens não lidas" class="${unreadColor} font-black text-[10px] px-1.5 min-w-[20px] h-5 rounded-full flex items-center justify-center shadow-lg transition-transform">${unreadCount}</span>`;
            }

            const displayName = getChatDisplayName(c);
            card.title = displayName;
            const nameInitial = displayName.substring(0, 2).toUpperCase();
            const photoUrl = c.profile_picture || contactPhotoMap.get(contactPhoneKey(c.whatsapp_cliente)) || contactPictureUrl(c.whatsapp_cliente, c.whatsapp_instance);
            const avatarContent = photoUrl
                ? `<img src="${photoUrl}" loading="lazy" alt="" class="h-full w-full cursor-zoom-in rounded-full object-cover" onclick="event.stopPropagation(); document.querySelector('.atend-container')?.classList.contains('sidebar-collapsed') ? openChat(${c.id}) : openImagePreview(this.src)" onerror="this.replaceWith(Object.assign(document.createElement('span'), {textContent:'${nameInitial}'}))">`
                : nameInitial;
            const isConnected = !!(c.connected || c.is_connected || c.presence === 'connected');
            const groupName = c.status === 'Resolvido'
                ? 'Finalizado'
                : (c.assigned_user || c.status === 'Em Atendimento')
                    ? 'Em atendimento'
                    : 'Triagem';

            let statusBadgeStyle = 'color: #34d399; background: rgba(16,185,129,0.12); border: 1px solid rgba(52,211,153,0.22);';
            if (c.status === 'Resolvido') {
                statusBadgeStyle = 'color: #f87171; background: rgba(239,68,68,0.12); border: 1px solid rgba(248,113,113,0.22);';
            } else if (c.assigned_user || c.status === 'Em Atendimento') {
                statusBadgeStyle = 'color: #818cf8; background: rgba(99,102,241,0.12); border: 1px solid rgba(129,140,248,0.22);';
            } else {
                statusBadgeStyle = 'color: #fbbf24; background: rgba(245,158,11,0.12); border: 1px solid rgba(251,191,36,0.22);';
            }
            const instColor = c.instance_color || '#00a884';

            card.style.borderLeft = `3px solid ${instColor}`;
            card.innerHTML = `
                <div class="flex items-center gap-3 min-w-0 w-full">
                    <div class="w-11 h-11 rounded-full bg-slate-800 flex items-center justify-center text-slate-400 font-bold flex-shrink-0 text-base overflow-hidden relative">
                        ${avatarContent}
                        ${unreadCount > 0 ? `<span class="collapsed-unread-badge">${unreadCount}</span>` : ''}
                    </div>
                    <div class="collapsed-name-label" title="${displayName}">${displayName.length > 8 ? displayName.substring(0, 8) + '...' : displayName}</div>
                    <div class="min-w-0 flex-grow">
                        <!-- Linha 1: Nome + Status + Horário -->
                        <div class="flex items-center justify-between w-full mb-1">
                            <div class="flex items-center gap-1.5 min-w-0 truncate">
                                <span class="chat-name text-[14px] font-bold text-[#e9edef] truncate" title="${displayName}">${displayName}</span>
                                ${!isGroupChat(c) ? `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[7px] font-black uppercase tracking-wider whitespace-nowrap shrink-0" style="${statusBadgeStyle}">
                                    <span class="w-1.5 h-1.5 rounded-full ${isConnected ? 'bg-emerald-400' : 'bg-slate-500'} inline-block"></span>
                                    ${groupName}
                                </span>` : ''}
                            </div>
                            <span class="text-[10px] text-[#8696a0] flex-shrink-0 ml-2 font-medium" id="time-${c.id}">${c.data_ultima_mensagem}</span>
                        </div>

                        <!-- Linha 2: Badges compactos (Instância/Número remetente + Setor + Prioridade) -->
                        <div class="flex items-center gap-1.5 w-full mb-1 overflow-hidden">
                            <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[8px] font-black uppercase tracking-wider whitespace-nowrap truncate max-w-[160px]" style="color:${instColor}; background:${instColor}18; border: 1px solid ${instColor}35;" title="Enviará por: ${c.whatsapp_instance_label || c.whatsapp_instance || 'Principal'}${c.instance_owner_number ? ' (' + formatDisplayPhone(c.instance_owner_number) + ')' : ''}">
                                <span>📱</span>
                                <span class="truncate">${c.whatsapp_instance_label || c.whatsapp_instance || 'Principal'}</span>
                                ${c.instance_owner_number ? `<span class="opacity-75 font-mono text-[7px] truncate">· ${formatDisplayPhone(c.instance_owner_number).slice(-9)}</span>` : ''}
                            </span>
                            ${c.setor && !isGroupChat(c) ? `
                            <span class="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider whitespace-nowrap truncate max-w-[90px]" style="color:#38bdf8; background:rgba(56,189,248,0.10); border: 1px solid rgba(56,189,248,0.22);" title="${c.setor}">
                                ${c.setor}
                            </span>` : ''}
                            ${c.prioridade && c.prioridade !== 'Media' ? `
                            <span class="inline-flex items-center gap-1 text-[8px] text-slate-400 uppercase font-semibold whitespace-nowrap ml-auto shrink-0">
                                <span class="priority-dot ${(c.prioridade || 'Media').toLowerCase().split(' ')[0]}"></span>${c.prioridade}
                            </span>` : ''}
                        </div>

                        <!-- Linha 3: Prévia da Mensagem e Badge não lido -->
                        <div class="flex items-center justify-between w-full mb-1">
                            <span class="block text-[12px] text-[#8696a0] truncate flex-grow" id="preview-${c.id}">${formatMessagePreview(c.ultima_mensagem)}</span>
                            <div class="flex items-center flex-shrink-0 ml-2" id="badge-container-${c.id}">
                                ${badge}
                            </div>
                        </div>

                        <!-- Linha 4: Rodapé unificado (Telefone/Operador à esquerda, Ações à direita sem espaço vazio) -->
                        <div class="pt-1 border-t border-white/[0.04] flex items-center justify-between text-[10px] text-slate-500">
                            <div class="flex flex-col items-start gap-0.5 min-w-0 truncate text-[9px]">
                                <span class="font-mono text-slate-400 truncate">${c.whatsapp_cliente ? formatDisplayPhone(c.whatsapp_cliente) : 'Sem número'}</span>
                                ${isGroupChat(c) ? '<span class="text-emerald-400/90 font-bold truncate">• Aberto</span>' : (c.assigned_user ? `<span class="text-slate-500 truncate">Operador: <span class="text-slate-300 font-semibold">${c.assigned_user}</span></span>` : '<span class="text-amber-400/90 font-bold truncate">• Fila</span>')}
                            </div>
                            <div class="chat-card-actions shrink-0">
                                ${(currentQueue === 'resolvidos' || (query && c.status === 'Resolvido')) && !isGroupChat(c) ? `<button type="button" class="chat-card-action reopen" title="Reabrir atendimento" aria-label="Reabrir atendimento" onclick="reabrirAtendimentoCard(${c.id}, event)"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v8h8"/><path d="M12 8v4l3 2"/></svg></button>` : ''}
                                ${(c.status === 'Resolvido' || currentQueue === 'resolvidos') && c.whatsapp_cliente && !isGroupChat(c) ? `<button type="button" class="chat-card-action new-chat" title="Iniciar nova conversa com este contato" aria-label="Nova conversa" onclick="iniciarNovaConversaComContato('${escapeHtml(c.whatsapp_cliente)}', '${escapeHtml(c.usuario || '')}', '${escapeHtml(c.whatsapp_instance || '')}', event)"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="12"/></svg></button>` : ''}
                                ${!c.assigned_user && !isReception && !isGroupChat(c) && c.status !== 'Resolvido' ? `<button type="button" class="chat-card-action assume" title="Assumir atendimento" aria-label="Assumir atendimento" onclick="assumirAtendimentoCard(${c.id}, event)"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="m16 11 2 2 4-4"/></svg></button>` : ''}
                                ${currentQueue !== 'resolvidos' && !isGroupChat(c) && c.status !== 'Resolvido' ? `<button type="button" class="chat-card-action close" title="Fechar atendimento" aria-label="Fechar atendimento" onclick="fecharAtendimentoCard(${c.id}, event)">
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6 6 18"/></svg>
                                </button>` : ''}
                            </div>
                        </div>
                    </div>
                </div>
            `;
            listDiv.appendChild(card);
        });

        // Se houver contatos da agenda encontrados na busca
        if (matchingContacts.length > 0) {
            const sectionHeader = document.createElement('div');
            sectionHeader.className = `px-2 pt-3 pb-1.5 flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-400 ${filtered.length > 0 ? 'border-t border-white/5 mt-3' : ''}`;
            sectionHeader.innerHTML = `
                <span class="flex items-center gap-1.5 text-emerald-400">
                    <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                    Contatos da Agenda (${matchingContacts.length})
                </span>
                <span class="text-[9px] text-slate-500 font-normal">Clique para conversar</span>
            `;
            listDiv.appendChild(sectionHeader);

            matchingContacts.slice(0, 30).forEach(contact => {
                const card = document.createElement('div');
                card.className = 'chat-card contact-item relative p-3 border-b border-white/5 cursor-pointer flex items-center justify-between gap-3 hover:bg-white/5 rounded-xl transition-all';

                const photoUrl = contact.profile_picture || contactPhotoMap.get(contactPhoneKey(contact.number)) || contactPictureUrl(contact.number, contact.instance);
                const nameInitial = (contact.name || 'WA').substring(0, 2).toUpperCase();
                const avatarContent = photoUrl
                    ? `<img src="${photoUrl}" alt="" class="h-full w-full rounded-full object-cover" onerror="this.replaceWith(Object.assign(document.createElement('span'), {textContent:'${nameInitial}'}))">`
                    : nameInitial;

                card.innerHTML = `
                    <div class="flex items-center gap-3 min-w-0 w-full">
                        <div class="w-11 h-11 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-300 font-bold flex-shrink-0 text-base overflow-hidden border border-emerald-500/20">
                            ${avatarContent}
                        </div>
                        <div class="min-w-0 flex-grow">
                            <div class="flex items-center justify-between w-full mb-0.5">
                                <span class="chat-name text-[14px] font-semibold text-white truncate">${escapeHtml(contact.name || 'Sem nome')}</span>
                                <span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">${contact.local ? 'Local' : 'Agenda'}</span>
                            </div>
                            <div class="flex items-center justify-between w-full gap-2">
                                <span class="text-xs text-slate-400 font-mono">${formatDisplayPhone(contact.number)}</span>
                                <button type="button" class="shrink-0 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 text-[10px] font-black uppercase tracking-wider flex items-center gap-1 transition-all">
                                    <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                                    Conversar
                                </button>
                            </div>
                            ${contact.company ? `<div class="text-[10px] text-slate-500 truncate mt-0.5">${escapeHtml(contact.company)}</div>` : ''}
                        </div>
                    </div>
                `;

                card.onclick = () => iniciarAtendimentoComContato(contact);
                listDiv.appendChild(card);
            });
        }

        // Se o usuário digitou um telefone direto (10 a 13 dígitos) que não está na lista
        if (isDirectNumber) {
            const directCard = document.createElement('div');
            directCard.className = 'chat-card contact-item relative p-3 border-b border-white/5 cursor-pointer flex items-center justify-between gap-3 hover:bg-white/5 rounded-xl transition-all border border-emerald-500/20 mt-2';
            directCard.innerHTML = `
                <div class="flex items-center gap-3 min-w-0 w-full">
                    <div class="w-11 h-11 rounded-full bg-emerald-500/20 flex items-center justify-center text-emerald-300 font-bold flex-shrink-0 text-base">
                        💬
                    </div>
                    <div class="min-w-0 flex-grow">
                        <div class="text-[13px] font-bold text-white">Conversar com este número</div>
                        <div class="text-xs text-emerald-400 font-mono">${formatDisplayPhone(queryDigits)}</div>
                    </div>
                    <button type="button" class="shrink-0 px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-black text-[10px] uppercase tracking-wider flex items-center gap-1">
                        Iniciar
                    </button>
                </div>
            `;
            directCard.onclick = () => iniciarAtendimentoComContato({ number: queryDigits, name: formatDisplayPhone(queryDigits) });
            listDiv.appendChild(directCard);
        }
    }

    function toggleSidebarCompact() {
        const container = document.querySelector('.atend-container');
        const button = document.getElementById('sidebar-compact-toggle');
        if (!container) return;
        const collapsed = container.classList.toggle('sidebar-collapsed');
        try { localStorage.setItem('atendimento_sidebar_compact', collapsed ? '1' : '0'); } catch (_) {}
        if (button) {
            button.title = collapsed ? 'Mostrar lista de conversas' : 'Recolher lista de conversas';
            button.setAttribute('aria-label', button.title);
        }
    }

    try {
        if (localStorage.getItem('atendimento_sidebar_compact') === '1') {
            document.querySelector('.atend-container')?.classList.add('sidebar-collapsed');
            const button = document.getElementById('sidebar-compact-toggle');
            if (button) {
                button.title = 'Mostrar lista de conversas';
                button.setAttribute('aria-label', button.title);
            }
        }
    } catch (_) {}

    function changeQueueTab(tabName) {
        clearActiveConversation();
        currentQueue = tabName;
        document.querySelectorAll('.atend-tab').forEach(t => t.classList.remove('active'));
        document.getElementById(`tab-${tabName}`).classList.add('active');
        renderChatsList();
    }

    function toggleQueueMenu() {
        document.getElementById('queue-menu')?.classList.toggle('is-open');
    }

    function selectQueueMenu(tabName) {
        changeQueueTab(tabName);
        document.getElementById('queue-menu')?.classList.remove('is-open');
    }

    document.addEventListener('click', (event) => {
        const menu = document.getElementById('queue-menu');
        if (!menu?.classList.contains('is-open')) return;
        if (event.target.closest?.('#queue-menu, [aria-label="Menu de atendimentos"]')) return;
        menu.classList.remove('is-open');
    }, true);

    async function sairDaCentral(event) {
        event?.stopPropagation();
        document.getElementById('queue-menu')?.classList.remove('is-open');
        // A navegação não deve ficar esperando o servidor terminar outras
        // consultas (conversas, presença ou fotos).
        markSessionExpired();
        try { fetch('/api/auth/logout', { method: 'POST', keepalive: true }); } catch (_) {}
        document.cookie = 'user_id=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
        document.cookie = 'user_role=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
        document.cookie = 'user_name=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
        document.cookie = 'username=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
        document.cookie = 'user_perms=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
        window.location.replace('/atendimento/login?desktop=1');
    }
    window.sairDaCentral = sairDaCentral;

    function clearActiveConversation() {
        activeTicketId = null;
        remoteTyping = false;
        clearTimeout(remoteTypingTimeout);
        document.getElementById('no-chat-screen')?.classList.remove('opacity-0', 'pointer-events-none');
        const mainHdr = document.getElementById('chat-main-header');
        if (mainHdr) {
            mainHdr.classList.add('hidden');
            mainHdr.classList.remove('flex');
            mainHdr.style.setProperty('display', 'none', 'important');
        }
        document.getElementById('chat-transfer-bar')?.classList.add('hidden');
        document.getElementById('header-btn-assumir')?.classList.add('hidden');
        document.getElementById('typing-indicator')?.classList.add('hidden');
        document.getElementById('reply-preview')?.classList.add('hidden');
        document.getElementById('message-selection-bar')?.classList.add('hidden');
        document.getElementById('scroll-latest-button')?.classList.add('hidden');
        try { clearAttachmentPreview(true); } catch (_) {}
        try { fecharMenusMensagem(); } catch (_) {}
        document.querySelectorAll('body > .message-menu').forEach(m => m.remove());
        const timeline = document.getElementById('chat-timeline');
        if (timeline) timeline.innerHTML = '';
        const input = document.getElementById('msg-input');
        const send = document.getElementById('send-message');
        if (input) { input.disabled = true; input.value = ''; input.placeholder = 'Selecione uma conversa para responder'; }
        if (send) send.disabled = true;
        const actions = document.getElementById('assumir-btn-area');
        if (actions) actions.innerHTML = '';
        document.querySelectorAll('.chat-card').forEach(c => c.classList.remove('active'));

        const contactName = document.getElementById('contact-name');
        if (contactName) contactName.textContent = '--';
        const contactPhone = document.getElementById('contact-phone');
        if (contactPhone) contactPhone.textContent = '--';
        const contactInstance = document.getElementById('contact-instance');
        if (contactInstance) contactInstance.textContent = '--';
        const contactStatus = document.getElementById('contact-status');
        if (contactStatus) contactStatus.textContent = '--';
        const contactAssigned = document.getElementById('contact-assigned');
        if (contactAssigned) contactAssigned.textContent = '--';
    }

    function filterChatList() {
        const query = (document.getElementById('chat-search')?.value || '').trim();
        // Atualiza a agenda uma vez ao iniciar uma pesquisa, evitando lista antiga em cache.
        if (query && !contactSearchRefreshDone) {
            contactPhotosLoaded = false;
            contactSearchRefreshDone = true;
        }
        if (!contactPhotosLoaded) {
            loadContactPhotos().then(() => renderChatsList());
        }
        renderChatsList();
    }

    function clearChatSearch() {
        const input = document.getElementById('chat-search');
        if (input) {
            input.value = '';
            input.focus();
        }
        contactSearchRefreshDone = false;
        filterChatList();
    }

    function iniciarConversaContato(phone, name) {
        if (!phone) return;
        iniciarAtendimentoComContato({ number: phone, name: name || `Contato ${phone}` });
    }

    async function iniciarAtendimentoComContato(contact) {
        if (!contact || !contact.number) return;

        // Se já houver um chamado ativo (não resolvido) para esse telefone no chatsData
        const key = contactPhoneKey(contact.number);
        const existingChat = chatsData.find(c => contactPhoneKey(c.whatsapp_cliente) === key && c.status !== 'Resolvido');
        if (existingChat) {
            await openChat(existingChat.id);
            return;
        }

        try {
            mostrarToast(`Iniciando atendimento com ${contact.name || contact.number}...`);
            const res = await fetch('/api/whatsapp/contacts/start', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    number: contact.number,
                    name: contact.name || `Contato ${contact.number}`,
                    instance: contact.instance || '',
                    force_new: true
                })
            });

            const data = await res.json().catch(() => ({}));
            const ticketId = data.ticket_id || data.id;
            if (!res.ok && !ticketId) {
                mostrarToast(data.detail || data.message || 'Não foi possível iniciar o atendimento');
                return;
            }

            await loadChats();
            changeQueueTab('atendendo');
            if (ticketId) {
                await openChat(ticketId);
            }
        } catch (error) {
            console.error('Erro ao iniciar atendimento:', error);
            mostrarToast('Erro ao iniciar conversa com o contato');
        }
    }

    async function assumirAtendimentoCard(ticketId, event) {
        event?.stopPropagation();
        await assumirTicket(ticketId);
    }

    async function fecharAtendimentoCard(ticketId, event) {
        event?.stopPropagation();
        await openChat(ticketId);
        openSolutionModal();
    }

    async function reabrirAtendimentoCard(ticketId, event) {
        event?.stopPropagation();
        if (!confirm('Reabrir este atendimento?')) return;
        const form = new FormData();
        form.append('id', ticketId);
        try {
            const res = await fetch('/api/tickets/reabrir', { method: 'POST', body: form, redirect: 'manual' });
            if (!res.ok && res.type !== 'opaqueredirect') throw new Error('Falha ao reabrir atendimento');
            mostrarToast('Atendimento reaberto');
            await loadChats();
            changeQueueTab('atendendo');
            await openChat(ticketId);
        } catch (error) {
            mostrarToast(error.message || 'Não foi possível reabrir o atendimento');
        }
    }

    async function iniciarNovaConversaComContato(number, name, instance, event) {
        event?.stopPropagation();
        if (!number) return;
        try {
            mostrarToast(`Iniciando nova conversa com ${name || number}...`);
            const res = await fetch('/api/whatsapp/contacts/start', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    number: number,
                    name: name || `Contato ${number}`,
                    instance: instance || '',
                    force_new: true
                })
            });

            const data = await res.json().catch(() => ({}));
            const ticketId = data.ticket_id || data.id;
            if (!res.ok && !ticketId) {
                mostrarToast(data.detail || data.message || 'Não foi possível iniciar a conversa');
                return;
            }

            await loadChats();
            changeQueueTab('atendendo');
            if (ticketId) {
                await openChat(ticketId);
            }
        } catch (error) {
            console.error('Erro ao iniciar nova conversa:', error);
            mostrarToast('Erro ao iniciar nova conversa com o contato');
        }
    }

    function setAvatar(elementId, name, photoUrl) {
        const element = document.getElementById(elementId);
        if (!element) return;
        const initials = (name || 'WA').substring(0, 2).toUpperCase();
        element.innerHTML = '';
        if (!photoUrl) {
            element.textContent = initials;
            return;
        }
        const photoStr = String(photoUrl).trim();
        const normalizedPhotoUrl = (/^(https?:\/\/|blob:|data:|\/)/i.test(photoStr))
            ? photoStr
            : `/${photoStr}`;
        const image = document.createElement('img');
        image.src = normalizedPhotoUrl;
        image.alt = '';
        image.className = 'h-full w-full cursor-zoom-in rounded-full object-cover';
        image.title = 'Clique para ampliar a foto';
        image.onclick = (event) => {
            event.stopPropagation();
            openImagePreview(normalizedPhotoUrl);
        };
        image.onerror = () => {
            element.innerHTML = '';
            element.textContent = initials;
        };
        element.appendChild(image);
    }

    // --- Abertura do Chat e Detalhes ---

    async function openChatInternal(ticketId) {
        // O anexo pendente pertence somente à conversa atual. Ao trocar de
        // conversa, guarda o rascunho e remove a prévia do atendimento anterior.
        if (activeTicketId != null && !sameTicket(activeTicketId, ticketId)) {
            savePendingMessageDraft(activeTicketId);
            savePendingAttachment(activeTicketId);
            clearAttachmentPreview(true);
        }
        activeTicketId = ticketId;
        restorePendingAttachment(ticketId);
        remoteTyping = false;
        clearTimeout(remoteTypingTimeout);
        closeMobileDrawers();

        const chat = chatsData.find(c => sameTicket(c.id, ticketId));
        if (!chat) return;

        document.getElementById('no-chat-screen').classList.add('opacity-0', 'pointer-events-none');
        const mainHdr = document.getElementById('chat-main-header');
        if (mainHdr) {
            mainHdr.classList.remove('hidden');
            mainHdr.classList.add('flex');
            mainHdr.style.removeProperty('display');
        }
        const messageInput = document.getElementById('msg-input');
        const sendButton = document.getElementById('send-message');
        if (messageInput) {
            messageInput.disabled = false;
            messageInput.placeholder = (chat.status === 'Resolvido') ? 'Digite para reabrir e responder...' : 'Digite uma mensagem';
            restorePendingMessageDraft(ticketId);
        }
        if (sendButton) sendButton.disabled = false;
        
        // Atualiza a seleção visual na lista lateral instantaneamente sem travar a interface
        document.querySelectorAll('.chat-card').forEach(c => c.classList.toggle('active', c.id === `chat-card-${ticketId}`));
        const timeline = document.getElementById('chat-timeline');
        if (timeline) {
            timeline.innerHTML = '<div class="flex h-full items-center justify-center p-6 text-center text-xs text-slate-500 font-bold"><div class="animate-pulse">Carregando mensagens...</div></div>';
        }
        
        // Preenche o Header do Chat
        const displayName = getChatDisplayName(chat);
        const displayPhone = formatDisplayPhone(chat.whatsapp_cliente);
        const nameHeader = document.getElementById('chat-header-name');
        if (nameHeader) {
            nameHeader.innerText = displayName;
            nameHeader.title = `${displayName} · ${displayPhone}${chat.whatsapp_instance ? ` (${chat.whatsapp_instance})` : ''}`;
        }
        const phoneElem = document.getElementById('chat-header-phone');
        if (phoneElem) {
            phoneElem.innerText = displayPhone;
        }
        setAvatar('chat-header-avatar', displayName, chat.empresa_logo || chat.profile_picture || contactPhotoMap.get(contactPhoneKey(chat.whatsapp_cliente)) || contactPictureUrl(chat.whatsapp_cliente, chat.whatsapp_instance));
        // Instância e número de envio
        const instanceBadge = document.getElementById('chat-header-instance');
        const senderInfo = document.getElementById('chat-header-sender-info');
        const instLabel = chat.whatsapp_instance_label || chat.whatsapp_instance || 'Principal';
        if (instanceBadge) {
            instanceBadge.innerHTML = `<span>📱</span> ${escapeHtml(instLabel)}`;
            instanceBadge.style.color = chat.instance_color || '#00a884';
            instanceBadge.style.borderColor = `${chat.instance_color || '#00a884'}44`;
            instanceBadge.style.backgroundColor = `${chat.instance_color || '#00a884'}18`;
            instanceBadge.title = `Mensagens serão enviadas por: ${instLabel}${chat.instance_owner_number ? ' (' + formatDisplayPhone(chat.instance_owner_number) + ')' : ''}`;
        }
        if (senderInfo) {
            if (chat.instance_owner_number) {
                senderInfo.innerText = `• Enviando por: ${formatDisplayPhone(chat.instance_owner_number)}`;
                senderInfo.classList.remove('hidden');
            } else {
                senderInfo.innerText = `• Canal: ${instLabel}`;
                senderInfo.classList.remove('hidden');
            }
        }
        
        const operatorSpan = document.getElementById('chat-header-operator');
        const transferBar = document.getElementById('chat-transfer-bar');
        const transferSelect = document.getElementById('transfer-operator');
        const transferButton = document.getElementById('transfer-button');
        const btnResolver = document.getElementById('btn-resolver');
        const headerBtnAssumir = document.getElementById('header-btn-assumir');
        const mobileTransferSelect = document.getElementById('transfer-operator-mobile');
        const mobileTransferButton = document.getElementById('transfer-button-mobile');
        const isGroupConversation = _isGroupChat(chat);

        // Reset inicial de visibilidade
        if (transferBar) transferBar.classList.add('hidden');
        if (headerBtnAssumir) {
            headerBtnAssumir.classList.add('hidden');
            headerBtnAssumir.classList.remove('inline-flex');
        }
        if (btnResolver) btnResolver.disabled = true;

        if (chat.status === 'Resolvido') {
            operatorSpan.innerHTML = `<span class="px-3 py-1 bg-rose-500/10 border border-rose-500/20 rounded-full text-[9px] font-black text-rose-400 uppercase tracking-widest">Finalizado</span>`;
        } else if (chat.assigned_user) {
            operatorSpan.innerHTML = `<span class="px-3 py-1 bg-white/5 border border-white/5 rounded-full text-[9px] font-black text-slate-400 uppercase tracking-widest">Operador: ${escapeHtml(chat.assigned_user)}</span>`;
            if (!isGroupConversation) {
                transferBar?.classList.remove('hidden');
                if (transferSelect) transferSelect.disabled = false;
                if (transferButton) transferButton.disabled = false;
                if (btnResolver) btnResolver.disabled = false;
                if (mobileTransferSelect) mobileTransferSelect.disabled = false;
                if (mobileTransferButton) mobileTransferButton.disabled = false;
                fillTransferOperators(chat.assigned_user);
            }
        } else if (isGroupConversation) {
            // Grupos ficam abertos e podem receber respostas sem assumir atendimento.
            operatorSpan.innerHTML = `<span class="px-3 py-1 bg-emerald-500/10 border border-emerald-500/20 rounded-full text-[9px] font-black text-emerald-300 uppercase tracking-widest">Grupo aberto</span>`;
            if (transferSelect) transferSelect.disabled = true;
            if (transferButton) transferButton.disabled = true;
            if (mobileTransferSelect) mobileTransferSelect.disabled = true;
            if (mobileTransferButton) mobileTransferButton.disabled = true;
        } else {
            operatorSpan.innerHTML = `<span class="px-3 py-1 bg-amber-500/10 border border-amber-500/20 rounded-full text-[9px] font-black text-amber-400 uppercase tracking-widest animate-pulse">Aguardando</span>`;
            if (isReception && !isGroupConversation) {
                transferBar?.classList.remove('hidden');
                fillTransferOperators('');
                if (transferSelect) transferSelect.disabled = false;
                if (transferButton) transferButton.disabled = false;
                if (mobileTransferSelect) mobileTransferSelect.disabled = false;
                if (mobileTransferButton) mobileTransferButton.disabled = false;
            } else if (!isGroupConversation) {
                // Operador comum: exibe botão limpo de assumir no header
                if (headerBtnAssumir) {
                    headerBtnAssumir.classList.remove('hidden');
                    headerBtnAssumir.classList.add('inline-flex');
                }
            }
        }
        
        // Preenche o Painel de Ações e Detalhes
        document.getElementById('detail-ticket-id').innerText = `#${chat.id}`;
        document.getElementById('detail-ticket-date').innerText = chat.data_abertura;
        document.getElementById('detail-priority').value = chat.prioridade;
        document.getElementById('detail-category').value = chat.status === 'Aberto' && chat.categoria === 'Outros' ? 'WhatsApp' : chat.categoria;
        
        // Configura Botão Assumir
        const assumirArea = document.getElementById('assumir-btn-area');
        const promoteButton = chat.visivel_suporte === false ? `
            <div class="mb-2 rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-center">
                <span class="block text-[9px] font-black uppercase tracking-widest text-amber-300">Sem chamado técnico</span>
                <button onclick="promoverChamado(${chat.id})" class="mt-2 w-full rounded-lg bg-amber-500 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-slate-950 hover:bg-amber-400">Abrir chamado técnico</button>
            </div>
        ` : '';
        if (isGroupConversation) {
            assumirArea.innerHTML = `
                ${promoteButton}
                <div class="text-center p-3 rounded-xl bg-emerald-500/5 border border-emerald-500/10">
                    <span class="block text-[8px] text-emerald-400 font-black uppercase tracking-widest">Grupo aberto</span>
                    <span class="block text-xs font-black text-slate-300">Responda sem assumir a conversa</span>
                </div>
            `;
            document.getElementById('btn-resolver').disabled = true;
            document.getElementById('btn-resolver').classList.add('hidden');
        } else if (chat.status === 'Resolvido') {
            assumirArea.innerHTML = `
                ${promoteButton}
                <div class="mb-3 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-center">
                    <span class="block text-[9px] text-rose-400 font-black uppercase tracking-widest">Atendimento Finalizado</span>
                    <span class="block text-[11px] text-slate-300 mt-0.5">Esta conversa foi encerrada. Escolha uma opção:</span>
                </div>
                <div class="flex flex-col gap-2">
                    <button type="button" onclick="reabrirAtendimentoCard(${chat.id}, event)" class="w-full py-3 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-wider rounded-xl transition-all shadow-lg flex items-center justify-center gap-2">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v8h8"/><path d="M12 8v4l3 2"/></svg>
                        Reabrir Atendimento
                    </button>
                    <button type="button" onclick="iniciarNovaConversaComContato('${escapeHtml(chat.whatsapp_cliente || '')}', '${escapeHtml(chat.usuario || '')}', '${escapeHtml(chat.whatsapp_instance || '')}', event)" class="w-full py-3 px-3 bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs uppercase tracking-wider rounded-xl transition-all shadow-lg flex items-center justify-center gap-2">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="12"/></svg>
                        Iniciar Nova Conversa
                    </button>
                </div>
            `;
            document.getElementById('btn-resolver').disabled = true;
            document.getElementById('btn-resolver').classList.add('hidden');
        } else if (!chat.assigned_user) {
            assumirArea.innerHTML = isReception ? `
                <div class="w-full py-4 bg-amber-500/10 border border-amber-500/20 text-amber-300 font-black text-xs uppercase tracking-widest rounded-xl text-center">
                    Triagem: selecione o atendente acima
                </div>
            ` : `
                ${promoteButton}
                <button onclick="assumirTicket(${chat.id})" class="w-full py-4 bg-indigo-600 hover:bg-indigo-500 text-white font-black text-xs uppercase tracking-widest rounded-xl transition-all shadow-lg">
                    👋 Assumir Conversa
                </button>
            `;
            document.getElementById('btn-resolver').disabled = true;
            document.getElementById('btn-resolver').classList.toggle('hidden', _isGroupChat(chat));
        } else {
            assumirArea.innerHTML = `
                ${promoteButton}
                <div class="text-center p-3 rounded-xl bg-indigo-500/5 border border-indigo-500/10">
                    <span class="block text-[8px] text-indigo-400 font-black uppercase tracking-widest">Em Atendimento</span>
                    <span class="block text-xs font-black text-white">${chat.assigned_user}</span>
                </div>
            `;
            // Apenas quem assumiu (ou Admin) pode resolver
            document.getElementById('btn-resolver').disabled = chat.assigned_user !== currentUser && !is_admin;
            document.getElementById('btn-resolver').classList.toggle('hidden', _isGroupChat(chat));
        }
        
        // Carrega o histórico de mensagens
        await loadMessages(ticketId);
        // Carrega painel de contato
        loadContactPanel(ticketId);
        
        // Limpa a leitura no backend
        markAsRead(ticketId);
    }

    // Evita que o clique manual e a abertura automática do Tauri carreguem
    // o mesmo atendimento duas vezes ao mesmo tempo.
    let activeOpenPromise = null;
    let activeOpenTicketId = null;
    function openChat(ticketId) {
        if (activeOpenPromise && sameTicket(activeOpenTicketId, ticketId)) {
            return activeOpenPromise;
        }

        activeOpenTicketId = ticketId;
        const promise = openChatInternal(ticketId);
        activeOpenPromise = promise;
        promise.then(() => {
            if (activeOpenPromise === promise) {
                activeOpenPromise = null;
                activeOpenTicketId = null;
            }
        }, () => {
            if (activeOpenPromise === promise) {
                activeOpenPromise = null;
                activeOpenTicketId = null;
            }
        });
        return promise;
    }

    async function promoverChamado(ticketId) {
        try {
            const res = await fetch(`/api/whatsapp/promover/${ticketId}`, {method: 'POST'});
            if (!res.ok) throw new Error('Falha ao promover conversa');
            await loadChats();
            await openChat(ticketId);
        } catch (e) {
            alert('Não foi possível abrir o chamado técnico.');
        }
    }

    async function loadMessages(ticketId) {
        const loadToken = ++messageHistoryLoadToken;
        try {
            const res = await fetchWithTimeout(`/api/tickets/chat?chamado_id=${encodeURIComponent(ticketId)}`, {
                credentials: 'include',
                cache: 'no-store',
                headers: { 'Accept': 'application/json' }
            });
            if (!res.ok) throw new Error(`Falha ao carregar histórico (${res.status})`);
            const payload = await res.json();
            if (loadToken !== messageHistoryLoadToken || !sameTicket(ticketId, activeTicketId)) return;
            const messages = Array.isArray(payload) ? payload : (payload.messages || []);
            messageHistoryHasMore = !Array.isArray(payload) && payload.has_more === true;
            
            fecharMenusMensagem();
            document.querySelectorAll('body > .message-menu').forEach(m => m.remove());
            const timeline = document.getElementById('chat-timeline');
            cancelarSelecaoMensagens();
            timeline.innerHTML = '';
            lastTimelineMessageId = 0;
            messages.forEach(m => appendMessageToTimeline(m, false));
            
            setTimeout(() => {
                timeline.scrollTop = timeline.scrollHeight;
                updateLatestMessageButton();
            }, 50);
        } catch(e) {
            if (loadToken !== messageHistoryLoadToken) return;
            console.error("Erro ao carregar mensagens:", e);
            const timeline = document.getElementById('chat-timeline');
            if (timeline && sameTicket(ticketId, activeTicketId)) {
                timeline.innerHTML = '<div class="flex h-full items-center justify-center p-6 text-center text-xs text-amber-300">Não foi possível carregar as mensagens. Tentando novamente...</div>';
            }
        }
    }

    async function loadOlderMessages() {
        const timeline = document.getElementById('chat-timeline');
        const oldestRow = timeline?.querySelector('.message-row');
        const oldestId = Number(oldestRow?.dataset.messageId || 0);
        if (!activeTicketId || !oldestId || !messageHistoryHasMore || messageHistoryLoading) return;

        messageHistoryLoading = true;
        const previousHeight = timeline.scrollHeight;
        try {
            const res = await fetchWithTimeout(
                `/api/tickets/chat?chamado_id=${encodeURIComponent(activeTicketId)}&before_id=${oldestId}&limit=50`,
                { credentials: 'include', cache: 'no-store', headers: { 'Accept': 'application/json' } }
            );
            if (!res.ok) return;
            const payload = await res.json();
            const messages = Array.isArray(payload) ? payload : (payload.messages || []);
            messageHistoryHasMore = !Array.isArray(payload) && payload.has_more === true;
            messages.slice().reverse().forEach(message => {
                const row = appendMessageToTimeline(message, false);
                if (row) timeline.prepend(row);
            });
            timeline.scrollTop += timeline.scrollHeight - previousHeight;
        } catch (error) {
            console.warn('Não foi possível carregar mensagens antigas:', error);
        } finally {
            messageHistoryLoading = false;
        }
    }

    function updateLatestMessageButton() {
        const timeline = document.getElementById('chat-timeline');
        const button = document.getElementById('scroll-latest-button');
        if (!timeline || !button) return;
        const awayFromBottom = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
        const show = awayFromBottom > 100;
        button.classList.toggle('hidden', !show);
        button.classList.toggle('flex', show);
    }

    function isTauriDesktopApp() {
        return !!(window.__TAURI_INTERNALS__ || window.__TAURI__);
    }

    async function focarAtendimentoRecebidoNoTauri(ticketId) {
        if (!isTauriDesktopApp() || !ticketId) return;

        if (sameTicket(ticketId, activeTicketId)) {
            scrollToLatestMessage();
            return;
        }

        // Se o operador já está em outro atendimento ativo, não troca a conversa
        // abruptamente. Abre automaticamente apenas se nenhuma conversa estiver selecionada.
        if (activeTicketId != null) {
            return;
        }

        // A fila pode estar sendo atualizada pelo próprio evento. Aguarda o
        // atendimento entrar em chatsData antes de abri-lo.
        for (let tentativa = 0; tentativa < 20; tentativa++) {
            const chat = chatsData.find(item => sameTicket(item.id, ticketId));
            if (chat) {
                await openChat(ticketId);
                return;
            }
            if (!chatsLoading) await loadChats();
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    function scrollToLatestMessage() {
        const timeline = document.getElementById('chat-timeline');
        if (!timeline) return;
        timeline.scrollTo({top: timeline.scrollHeight, behavior: 'smooth'});
        setTimeout(updateLatestMessageButton, 350);
    }

    function renderWhatsAppStatusIcon(status) {
        const normalizedStatus = String(status || 'sent').toLowerCase();
        const colorClass = normalizedStatus === 'read' ? 'text-[#53bdeb]' : (normalizedStatus === 'failed' ? 'text-rose-400' : 'text-slate-400');
        const paths = normalizedStatus === 'failed'
            ? '<path fill="currentColor" d="M4.2 3 8 6.8 11.8 3 13 4.2 9.2 8 13 11.8 11.8 13 8 9.2 4.2 13 3 11.8 6.8 8 3 4.2z"></path>'
            : normalizedStatus === 'sent'
            ? '<path fill="currentColor" d="M5.2 12.2 1.4 8.4l1.2-1.2 2.6 2.6L13.5 1.5l1.2 1.2z"></path>'
            : '<path fill="currentColor" d="M15.01 3.316l-.478-.372a.365.365 0 00-.51.063L8.666 9.879a.32.32 0 01-.484.033l-.358-.325a.319.319 0 00-.484.032l-.378.483a.418.418 0 00.036.541l1.32 1.266c.143.14.361.125.484-.033l6.272-8.048a.366.366 0 00-.064-.512zm-4.1 0l-.478-.372a.365.365 0 00-.51.063L4.566 9.879a.32.32 0 01-.484.033L1.891 7.769a.366.366 0 00-.515.006l-.423.433a.364.364 0 00.006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 00-.063-.51z"></path>';
        const label = normalizedStatus === 'read' ? 'Lida' : normalizedStatus === 'delivered' ? 'Entregue' : normalizedStatus === 'failed' ? 'Falha no envio' : 'Enviada';
        return `<svg viewBox="0 0 16 15" width="16" height="15" class="wa-tick-icon ml-1 inline-block align-middle shrink-0 ${colorClass}" aria-label="${label}" title="${label}">${paths}</svg>`;
    }

    function updateTimelineMessageStatus(messageId, status) {
        const normalizedStatus = String(status || '').toLowerCase();
        if (!['delivered', 'read'].includes(normalizedStatus)) return;
        const msgRow = document.querySelector(`[data-message-id="${CSS.escape(String(messageId))}"]`);
        if (!msgRow) return;
        const cachedMessage = window.__messageCache?.[messageId];
        const previousStatus = String(cachedMessage?.whatsapp_status || '').toLowerCase();
        if (previousStatus === 'read' && normalizedStatus === 'delivered') return;
        if (cachedMessage) cachedMessage.whatsapp_status = normalizedStatus;
        const meta = msgRow.querySelector('.bubble-meta');
        if (!meta) return;
        const tick = meta.querySelector('.wa-tick-icon') || meta.querySelector('svg');
        if (tick) {
            tick.outerHTML = renderWhatsAppStatusIcon(normalizedStatus);
        } else {
            meta.insertAdjacentHTML('beforeend', renderWhatsAppStatusIcon(normalizedStatus));
        }
    }

    function formatMediaFileSize(size) {
        const bytes = Number(size);
        if (!Number.isFinite(bytes) || bytes <= 0) return '';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    function appendMessageToTimeline(m, smoothScroll = true) {
        const timeline = document.getElementById('chat-timeline');
        if (!timeline) return;
        if (m.id && Array.from(timeline.querySelectorAll('.message-row')).some(row => String(row.dataset.messageId) === String(m.id))) return null;
        const row = document.createElement('div');
        window.__messageCache = window.__messageCache || {};
        if (m.id) window.__messageCache[m.id] = m;
        row.className = `message-row flex ${m.is_me ? 'justify-end' : 'justify-start'} w-full mb-1 relative z-10`;
        row.dataset.messageId = m.id || '';
        row.dataset.messageText = m.mensagem || '';
        const mediaInfo = parseTimelineMedia(m.mensagem);
        if (mediaInfo?.type === 'image') {
            row.dataset.albumImage = 'true';
            row.dataset.albumSender = m.is_me ? 'me' : String(m.whatsapp_participant || m.usuario || 'cliente').trim().toLowerCase();
            row.dataset.albumSide = m.is_me ? 'sent' : 'received';
            row.dataset.albumTime = String(parseTimelineTimestamp(m.data_hora));
        }
        row.addEventListener('click', (event) => {
            if (!messageSelectionMode || event.target.closest('button, a, input, audio, video')) return;
            event.stopPropagation();
            toggleSelecaoMensagem(m.id);
        });
        if (messageSelectionMode && selectedMessageIds.has(String(m.id))) row.classList.add('message-selected');
        
        const bubble = document.createElement('div');
        bubble.className = `bubble ${m.is_me ? 'sent' : 'received'} relative`;
        if (mediaInfo?.type === 'document') bubble.classList.add('has-document');
        if (mediaInfo?.type === 'image') bubble.classList.add('has-image');
        
        const messageText = String(m.mensagem || '[Mensagem recebida]') === '[Mensagem]'
            ? 'Mensagem recebida'
            : String(m.mensagem || '[Mensagem recebida]');
        const media = mediaInfo;

        let formattedMsg = messageText.replace(/\n/g, '<br>');
        if (media) {
            let mediaUrl = media.url;
            if (mediaUrl && mediaUrl.startsWith('/')) {
                media.url = new URL(mediaUrl, window.location.origin).href;
            }
            // Evita que o Tauri reutilize uma miniatura antiga em cache.
            if (media.url && m.id) {
                media.url += `${media.url.includes('?') ? '&' : '?'}v=${encodeURIComponent(m.id)}`;
            }
            const caption = media.caption ? `<div class="mt-2 text-sm">${media.caption}</div>` : '';
            const direction = m.is_me ? 'enviado' : 'recebido';
            const directionF = m.is_me ? 'enviada' : 'recebida';
            if (media.url && String(media.url).includes('/uploads/whatsapp_media/')) {
                const mediaFilename = String(media.url).split('/').pop().split('?')[0];
                media.url = new URL(`/api/whatsapp/media/${encodeURIComponent(mediaFilename)}`, window.location.origin).href;
            }
            if (media.type === 'image') {
                formattedMsg = `<div class="media-type-label mb-2 text-[10px] font-black uppercase tracking-wider text-slate-400">📷 Foto ${directionF}</div><a href="${escapeHtml(media.url)}" class="media-image-trigger" data-image-url="${escapeHtml(media.url)}" aria-label="Ampliar imagem"><img src="${escapeHtml(media.url)}" class="rounded-xl object-contain" alt="Imagem ${directionF}">${caption}</a>`;
            } else if (media.type === 'gif') {
                const isVideoGif = String(media.mime || '').startsWith('video/');
                formattedMsg = isVideoGif
                    ? `<div class="mb-2 text-xs font-black uppercase tracking-wider text-slate-400">GIF ${direction}</div><video autoplay loop muted playsinline controls preload="metadata" src="${media.url}" class="max-w-full rounded-xl"></video>${caption}`
                    : `<div class="mb-2 text-xs font-black uppercase tracking-wider text-slate-400">GIF ${direction}</div><a href="${escapeHtml(media.url)}" class="media-image-trigger" data-image-url="${escapeHtml(media.url)}" aria-label="Ampliar GIF"><img src="${escapeHtml(media.url)}" class="rounded-xl object-contain" alt="GIF ${direction}">${caption}</a>`;
            } else if (media.type === 'sticker') {
                formattedMsg = `<div class="mb-2 text-[10px] font-black uppercase tracking-wider text-slate-400">🙂 Sticker ${direction}</div><a href="${escapeHtml(media.url)}" class="media-image-trigger" data-image-url="${escapeHtml(media.url)}" aria-label="Ampliar sticker"><img src="${escapeHtml(media.url)}" class="max-w-[220px] rounded-xl object-contain" alt="Sticker ${direction}">${caption}</a>`;
            } else if (media.type === 'video') {
                formattedMsg = `<div class="mb-2 text-[10px] font-black uppercase tracking-wider text-slate-400">🎥 Vídeo ${direction}</div><video controls preload="auto" src="${media.url}" class="max-h-64 max-w-full rounded-xl"></video>${caption}`;
            } else if (media.type === 'audio') {
                formattedMsg = `<div class="mb-2 text-[10px] font-black uppercase tracking-wider text-slate-400">🎧 Áudio ${direction}</div><audio controls preload="auto" class="max-w-full"><source src="${media.url}" type="${media.mime || 'audio/ogg'}">Seu navegador não conseguiu reproduzir este áudio.</audio>${caption}`;
            } else if (media.type === 'document') {
                const fileName = String(media.filename || 'Documento');
                const extension = fileName.includes('.') ? fileName.split('.').pop() : '';
                const fileType = String(extension || media.mime?.split('/').pop() || 'ARQUIVO').toUpperCase().slice(0, 4);
                const fileMeta = [fileType, formatMediaFileSize(media.size)].filter(Boolean).join(' · ');
                const documentCard = `<span class="wa-document-icon">${escapeHtml(fileType)}</span><span class="wa-document-details"><span class="wa-document-name">${escapeHtml(fileName)}</span><span class="wa-document-meta">${escapeHtml(fileMeta)}</span></span>`;
                formattedMsg = media.url
                    ? `<a href="${escapeHtml(media.url)}" target="_blank" rel="noopener" class="wa-document-card" title="Abrir ${escapeHtml(fileName)}">${documentCard}</a>${caption}`
                    : `<div class="wa-document-card">${documentCard}</div>${caption}`;
            }
        }
        
        // Mantém a data e o horário no histórico da conversa.
        // O endpoint legado já retorna DD/MM HH:mm; mensagens em tempo real
        // recebem a data completa logo abaixo.
        let timeStr = String(m.data_hora || '');

        const ticks = m.is_me ? renderWhatsAppStatusIcon(m.whatsapp_status) : '';

        const isDeleted = m.mensagem === '[Mensagem excluída]';
        const canEdit = m.can_edit ?? m.is_me;
        const canDelete = m.can_delete ?? (m.is_me || is_admin);
        const replyAction = !isDeleted ? `<button type="button" onclick="replyToMessage(${m.id})" class="reply-action text-[10px] font-bold text-slate-400 hover:text-emerald-300" title="Responder">Responder</button>` : '';
        const messageActions = !isDeleted
            ? `<div class="message-actions absolute right-2 top-2 z-20"><button type="button" onclick="toggleMessageMenu(${m.id}, event)" class="flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-white/10 hover:text-white" title="Opções"><svg class="w-3.5 h-3.5 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg></button><div id="message-menu-${m.id}" class="message-menu hidden min-w-[175px] max-w-[240px] overflow-hidden rounded-xl border border-white/10 bg-slate-900 shadow-2xl py-1.5 backdrop-blur-md"></div></div>`
            : '';
        if (isDeleted) formattedMsg = '<span class="italic text-slate-500">Mensagem excluída</span>';

        // ── Contact card rendering ──────────────────────────────────────────
        if (!isDeleted && !media && messageText.startsWith('[Contato:')) {
            try {
                const contactJson = messageText.slice(9, -1);
                const ct = JSON.parse(contactJson);
                const ctName = escapeHtml(ct.name || 'Contato');
                const ctPhone = ct.phone || '';
                const initials = (ct.name || 'C').trim().split(/\s+/).slice(0, 2)
                    .map(w => w[0]).join('').toUpperCase();
                formattedMsg = `
                <div class="contact-card-bubble">
                    <div class="contact-card-header">
                        <div class="contact-card-avatar">${initials}</div>
                        <div class="contact-card-info">
                            <div class="contact-card-name">${ctName}</div>
                            ${ctPhone ? `<div class="contact-card-phone">${escapeHtml(ctPhone)}</div>` : ''}
                        </div>
                    </div>
                    ${ctPhone ? `<button type="button"
                        class="contact-card-action"
                        onclick="iniciarConversaContato('${escapeHtml(ct.phone)}','${escapeHtml(ct.name || '')}')">
                        💬 Conversar
                    </button>` : ''}
                </div>`;
            } catch (_) {
                formattedMsg = '<span class="text-slate-400">📇 Contato recebido</span>';
            }
        }

        // Monta preview de link (extendedTextMessage com OG data)
        let linkPreviewHtml = '';
        if (!isDeleted && m.link_preview) {
            try {
                const lp = typeof m.link_preview === 'string' ? JSON.parse(m.link_preview) : m.link_preview;
                const lpUrl = lp.url ? escapeHtml(lp.url) : '';
                const lpTitle = lp.title ? escapeHtml(lp.title) : '';
                const lpDesc = lp.description ? escapeHtml(lp.description) : '';
                const lpDomain = lpUrl ? (() => { try { return new URL(lp.url).hostname; } catch { return lp.url; } })() : '';
                const lpImg = lp.image ? `<img src="${escapeHtml(lp.image)}" alt="" class="w-full h-28 object-cover" onerror="this.closest('.link-preview-img-wrap')?.remove()">` : '';
                linkPreviewHtml = `
                <a href="${lpUrl}" target="_blank" rel="noopener noreferrer" class="link-preview-card mt-2 flex flex-col overflow-hidden rounded-xl border border-white/10 bg-black/20 hover:bg-black/30 transition-all no-underline" title="${lpTitle}">
                    ${lp.image ? `<div class="link-preview-img-wrap">${lpImg}</div>` : ''}
                    <div class="p-2.5 flex flex-col gap-0.5">
                        ${lpDomain ? `<span class="text-[10px] font-black uppercase tracking-wider text-emerald-400 opacity-80">${escapeHtml(lpDomain)}</span>` : ''}
                        ${lpTitle ? `<span class="text-[12px] font-bold text-white leading-snug line-clamp-2">${lpTitle}</span>` : ''}
                        ${lpDesc ? `<span class="text-[11px] text-slate-400 leading-snug line-clamp-2">${lpDesc}</span>` : ''}
                    </div>
                </a>`;
            } catch (_) {}
        }

        bubble.innerHTML = `
            ${m.whatsapp_message_id ? `<button type="button" class="reaction-trigger flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-slate-800 text-sm text-slate-300 shadow-lg" onclick="reactToMessage(${m.id})" title="Reagir">☺</button>` : ''}
            ${m.is_forwarded ? `<div class="forwarded-label flex items-center gap-1 mb-1 text-[10px] text-slate-400 italic"><svg class="w-3 h-3 opacity-70" viewBox="0 0 24 24" fill="currentColor"><path d="M14.6 11.4 10 6.8V10H6a4 4 0 0 0-4 4v4h2v-4a2 2 0 0 1 2-2h4v3.2l4.6-4.6a.5.5 0 0 1 .8.4v9.6a.5.5 0 0 1-.8.4L10 16.8V20H6a6 6 0 0 1-6-6v-4h10V6.8l4.6 4.6Z"/></svg>Encaminhada</div>` : ''}
            <div class="message-sender-label mb-1 text-[10px] font-black uppercase tracking-wider ${m.is_me ? 'text-emerald-300' : 'text-slate-400'}">${m.is_me ? 'Atendente · ' + currentUser : (m.usuario || 'Cliente')}</div>
            ${m.responde_a_id ? `<div class="mb-2 rounded-lg border-l-2 border-emerald-400 bg-black/10 px-2 py-1"><div class="text-[9px] font-black text-emerald-300">${escapeHtml(m.responde_a_usuario || 'Mensagem')}</div><div class="truncate text-[10px] text-slate-400">${renderReplyQuote(m.responde_a_texto || '')}</div></div>` : ''}
            <div class="message-content text-[14.2px]">${formattedMsg}</div>
            ${linkPreviewHtml}
            ${m.reacao ? `<button type="button" class="message-reaction absolute -bottom-2 left-3 inline-flex items-center gap-0.5 rounded-full border border-white/10 bg-slate-800 px-1.5 py-0.5 text-sm leading-none shadow hover:border-emerald-400/60" title="${escapeHtml(reactionPeopleTitle(m))}" onclick="showReactionPeople(${m.id}, event)"><span>${escapeHtml(m.reacao)}</span>${Number(m.reacao_quantidade || 0) > 1 ? `<span class="text-[10px] font-black text-slate-300">${Number(m.reacao_quantidade)}</span>` : ''}</button>` : ''}
            ${m.favorito ? `<span class="favorite-message-indicator" title="Mensagem favoritada" aria-label="Mensagem favoritada">★</span>` : ''}
            ${messageActions}
            <div class="flex items-end justify-between gap-4 mt-1">
                <div class="flex items-center gap-2">
                    ${replyAction}
                    ${media?.url ? `<button type="button" onclick="downloadMediaUrl('${escapeHtml(media.url)}', '${escapeHtml(media.filename || 'foto.jpg')}')" class="text-[10px] font-bold text-slate-400 hover:text-emerald-300 flex items-center gap-1" title="Baixar foto"><svg class="w-3 h-3 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>Baixar</button>` : ''}
                </div>
                <div class="bubble-meta ml-auto shrink-0">
                    <span>${timeStr}</span>
                    ${ticks}
                </div>
            </div>
        `;
        
        const optionsButton = bubble.querySelector('.message-actions > button');
        if (optionsButton) {
            optionsButton.title = 'Abrir opções';
            optionsButton.classList.add(m.is_me ? 'text-emerald-300' : 'text-slate-400', 'hover:text-white');
        }
        const optionsMenu = bubble.querySelector('.message-menu');
        if (optionsMenu && !optionsMenu.dataset.enhanced) {
            optionsMenu.dataset.enhanced = 'true';
            optionsMenu.innerHTML = '';
            optionsMenu.style.pointerEvents = 'auto';
            optionsMenu.addEventListener('click', event => event.stopPropagation());
            const addOption = (label, handler, color = 'text-slate-200') => {
                const option = document.createElement('button');
                option.type = 'button';
                option.className = `flex items-center gap-2.5 w-full px-3.5 py-2 text-left text-[11px] font-medium ${color} hover:bg-white/10 transition-colors`;
                option.style.pointerEvents = 'auto';
                option.textContent = label;
                option._messageAction = handler;
                option.onclick = async (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    fecharMenusMensagem();
                    try {
                        await handler();
                    } catch (error) {
                        console.error('Erro na ação da mensagem:', error);
                        mostrarToast('Não foi possível executar esta ação.');
                    }
                };
                optionsMenu.appendChild(option);
            };
            addOption('↶  Responder', () => replyToMessage(m.id));
            if (media?.url) {
                const mediaFilename = media.filename || (media.url.split('/').pop().split('?')[0]) || 'foto.jpg';
                addOption('⬇  Baixar mídia', () => downloadMediaUrl(media.url, mediaFilename));
            }
            addOption('▣  Copiar', () => copyMessageText(m.id));
            if (!m.is_me) addOption('Marcar como não lida', () => marcarComoNaoLida(activeTicketId));
            if (m.whatsapp_message_id) addOption('☺  Reagir', () => reactToMessage(m.id));
            if (canEdit) addOption('✎  Editar', () => editarMensagem(m.id));
            if (canDelete) addOption('⌫  Apagar', () => excluirMensagem(m.id), 'text-rose-300 hover:bg-rose-500/20');
            // Encaminhar uma mensagem deve abrir diretamente o destinatário.
            // A seleção múltipla continua disponível na opção abaixo.
            addOption('↗  Encaminhar', () => encaminharMensagem(m.id));
            addOption('☷  Selecionar mensagens', () => iniciarSelecaoMensagem(m.id));
            addOption('⚑  Fixar', () => mostrarToast('Mensagem fixada neste atendimento.'));
            addOption(m.favorito ? '⌁  Desfavoritar' : '★  Favoritar', () => alternarFavoritoMensagem(m.id));
        }
        row.appendChild(bubble);
        timeline.appendChild(row);
        agruparFotoConsecutiva(row);
        if (messageSelectionMode) adicionarCheckboxSelecao(row);
        if (m.id) lastTimelineMessageId = Math.max(lastTimelineMessageId, Number(m.id));

        if (smoothScroll) {
            timeline.scrollTo({
                top: timeline.scrollHeight,
                behavior: 'smooth'
            });
            setTimeout(updateLatestMessageButton, 350);
        }
        return row;
    }

    function parseTimelineMedia(message) {
        try {
            const parsed = JSON.parse(String(message || ''));
            return parsed?.__wa_media__ ? parsed : null;
        } catch (_) {
            return null;
        }
    }

    function parseTimelineTimestamp(value) {
        const match = String(value || '').match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/);
        if (!match) return Number.NaN;
        return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), Number(match[4]), Number(match[5]), Number(match[6])).getTime();
    }

    function agruparFotoConsecutiva(row) {
        if (row.dataset.albumImage !== 'true') return;
        const previous = row.previousElementSibling;
        const previousRows = previous?.matches('.media-album') ? Array.from(previous.querySelectorAll(':scope > .message-row')) : [];
        const previousRow = previousRows.length ? previousRows[previousRows.length - 1] : previous;
        if (!previousRow?.matches('.message-row[data-album-image="true"]')) return;
        if (previousRow.dataset.albumSender !== row.dataset.albumSender || previousRow.dataset.albumSide !== row.dataset.albumSide) return;

        const previousTime = Number(previousRow.dataset.albumTime);
        const currentTime = Number(row.dataset.albumTime);
        const interval = Math.abs(currentTime - previousTime);
        if (!Number.isFinite(interval) || interval > 600000) return;

        let album = previous?.matches('.media-album') ? previous : null;
        if (!album) {
            // Agrupa fotos consecutivas enviadas no mesmo bloco (a partir de 2 fotos)
            const chain = [previousRow];
            let cursor = previousRow.previousElementSibling;
            while (cursor?.matches('.message-row[data-album-image="true"]')) {
                if (cursor.dataset.albumSender !== row.dataset.albumSender || cursor.dataset.albumSide !== row.dataset.albumSide) break;
                const cursorTime = Number(cursor.dataset.albumTime);
                const nextTime = Number(chain[chain.length - 1].dataset.albumTime);
                if (!Number.isFinite(cursorTime) || !Number.isFinite(nextTime) || Math.abs(nextTime - cursorTime) > 600000) break;
                chain.push(cursor);
                cursor = cursor.previousElementSibling;
            }
            if (chain.length < 1) return;
            chain.reverse();

            album = document.createElement('div');
            album.className = 'media-album';
            album.dataset.albumSide = row.dataset.albumSide;
            const senderLabel = chain[0].querySelector('.message-sender-label');
            if (senderLabel && row.dataset.albumSide === 'received') {
                const header = document.createElement('div');
                header.className = 'media-album-header';
                header.dataset.albumSide = row.dataset.albumSide;
                header.textContent = senderLabel.textContent;
                album.appendChild(header);
            }
            chain[0].before(album);
            chain.forEach(item => album.appendChild(item));
            const footer = document.createElement('div');
            footer.className = 'media-album-footer';
            album.appendChild(footer);
        }

        const footer = album.querySelector(':scope > .media-album-footer');
        album.insertBefore(row, footer);
        atualizarVisualAlbum(album);
    }

    function replyToAlbum(album, messageId) {
        const rows = Array.from(album.querySelectorAll(':scope > .message-row[data-album-image="true"]'));
        const count = rows.length;
        const targetRow = (messageId ? album.querySelector(`:scope > [data-message-id="${messageId}"]`) : null) || rows.at(-1);
        if (!targetRow) return;
        const targetId = targetRow.dataset.messageId;
        const sender = album.querySelector('.media-album-header')?.textContent?.trim() || targetRow.querySelector('.message-sender-label')?.textContent?.trim() || 'Cliente';
        const label = count > 1 ? `📷 ${count} fotos` : '📷 Foto';
        replyToMessageState = { id: targetId, text: label, user: sender };
        const userEl = document.getElementById('reply-preview-user');
        const textEl = document.getElementById('reply-preview-text');
        if (userEl) userEl.textContent = replyToMessageState.user;
        if (textEl) textEl.textContent = replyToMessageState.text;
        const preview = document.getElementById('reply-preview');
        if (preview) {
            preview.classList.remove('hidden');
            preview.classList.add('flex');
        }
        document.getElementById('msg-input')?.focus();
    }

    function atualizarVisualAlbum(album) {
        const rows = Array.from(album.querySelectorAll(':scope > .message-row[data-album-image="true"]'));
        const total = rows.length;
        album.dataset.count = String(total);

        rows.forEach((item, index) => {
            const overflow = index >= 4;
            item.classList.toggle('media-album-overflow', overflow);
            item.style.display = overflow ? 'none' : 'block';
            item.style.visibility = overflow ? 'hidden' : 'visible';
            item.querySelectorAll('.media-album-more').forEach(el => el.remove());
        });

        // Overlay idêntico ao WhatsApp na 4ª foto se houver mais de 4 fotos (ex: +13 para 16 fotos)
        if (total > 4 && rows[3]) {
            const fourthLink = rows[3].querySelector('.media-image-trigger');
            if (fourthLink) {
                const overlay = document.createElement('span');
                overlay.className = 'media-album-more';
                overlay.textContent = `+${total - 3}`;
                overlay.title = `Ver mais ${total - 3} fotos (${total} fotos no total)`;
                fourthLink.appendChild(overlay);
            }
        }

        const footer = album.querySelector(':scope > .media-album-footer');
        const latestRow = rows.at(-1);
        if (footer && latestRow) {
            footer.innerHTML = '';
            const leftContainer = document.createElement('div');
            leftContainer.className = 'flex items-center gap-2';

            const latestMsgId = latestRow.dataset.messageId;
            if (latestMsgId) {
                const replyBtn = document.createElement('button');
                replyBtn.type = 'button';
                replyBtn.className = 'reply-action text-[11px] font-bold text-slate-400 hover:text-emerald-300 transition-colors';
                replyBtn.title = total > 1 ? `Responder a estas ${total} fotos` : 'Responder';
                replyBtn.textContent = 'Responder';
                replyBtn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    replyToAlbum(album, latestMsgId);
                };
                leftContainer.appendChild(replyBtn);
            }

            const downloadBtn = document.createElement('button');
            downloadBtn.type = 'button';
            downloadBtn.className = 'album-download-btn text-[11px] font-bold text-slate-400 hover:text-emerald-300 transition-colors';
            downloadBtn.title = total > 1 ? `Baixar todas as ${total} fotos` : 'Baixar foto';
            downloadBtn.innerHTML = `<svg class="w-3.5 h-3.5 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg><span>${total > 1 ? `Baixar fotos (${total})` : 'Baixar'}</span>`;
            downloadBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                downloadAlbumPhotos(album);
            };
            leftContainer.appendChild(downloadBtn);

            footer.appendChild(leftContainer);

            const latestMetadata = latestRow.querySelector('.bubble-meta');
            if (latestMetadata) {
                const metaClone = latestMetadata.cloneNode(true);
                metaClone.style.display = 'flex';
                footer.appendChild(metaClone);
            }
        }
    }

    function copyMessageText(messageId) {
        const row = document.querySelector(`[data-message-id="${messageId}"]`);
        const text = row?.dataset.messageText || '';
        if (!text) return;
        navigator.clipboard?.writeText(text).then(() => mostrarToast('Mensagem copiada'));
    }

    async function alternarFavoritoMensagem(messageId) {
        const messageData = window.__messageCache?.[messageId];
        const favorito = !Boolean(messageData?.favorito);
        const response = await fetch(`/api/tickets/chat/message/${messageId}/favorite`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({favorito})
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) throw new Error('Não foi possível atualizar o favorito.');
        if (messageData) messageData.favorito = Boolean(result.favorito);
        const row = document.querySelector(`[data-message-id="${messageId}"]`);
        const bubble = row?.querySelector('.bubble');
        const indicator = bubble?.querySelector('.favorite-message-indicator');
        if (result.favorito && bubble && !indicator) {
            const star = document.createElement('span');
            star.className = 'favorite-message-indicator';
            star.title = 'Mensagem favoritada';
            star.setAttribute('aria-label', 'Mensagem favoritada');
            star.textContent = '★';
            bubble.appendChild(star);
        } else if (!result.favorito) {
            indicator?.remove();
        }
        const menu = document.getElementById(`message-menu-${messageId}`);
        menu?.querySelectorAll('button').forEach(button => {
            if (button.textContent.includes('Favoritar') || button.textContent.includes('Desfavoritar')) {
                button.textContent = result.favorito ? '⌁  Desfavoritar' : '★  Favoritar';
            }
        });
        mostrarToast(result.favorito ? 'Mensagem adicionada aos favoritos.' : 'Mensagem removida dos favoritos.');
    }

    async function reactToMessage(messageId) {
        const row = document.querySelector(`[data-message-id="${messageId}"]`);
        if (!row) return;
        document.querySelectorAll('.reaction-picker').forEach(picker => picker.remove());
        const picker = document.createElement('div');
        picker.className = 'reaction-picker fixed z-[80] flex gap-1 rounded-full border border-white/10 bg-slate-800 px-2 py-1 shadow-2xl';
        const anchorRect = row.querySelector('.reaction-trigger')?.getBoundingClientRect() || row.getBoundingClientRect();
        const pickerTop = anchorRect.top > 70 ? anchorRect.top - 52 : anchorRect.bottom + 8;
        picker.style.top = `${Math.max(8, pickerTop)}px`;
        picker.style.left = `${Math.max(8, Math.min(window.innerWidth - 250, anchorRect.left - 190))}px`;
        ['👍', '❤️', '😂', '😮', '😢', '🙏', '✅'].forEach(emoji => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'rounded-full p-1 text-lg leading-none transition hover:scale-125 hover:bg-white/10';
            button.textContent = emoji;
            button.onclick = async (event) => {
                event.preventDefault();
                event.stopPropagation();
                const messageData = window.__messageCache?.[messageId];
                if (!messageData?.whatsapp_message_id) {
                    picker.remove();
                    mostrarToast('Esta mensagem não pode receber reação no WhatsApp.');
                    return;
                }
                try {
                    const response = await fetch('/api/whatsapp/message/reaction', {
                        method: 'POST', headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({ticket_id: activeTicketId, message_id: messageId, reaction: emoji})
                    });
                    if (!response.ok) {
                        let reactionError = '';
                        try { reactionError = (await response.json()).detail || ''; } catch (_) {}
                        picker.remove();
                        if (reactionError) {
                            mostrarToast(reactionError);
                            return;
                        }
                        mostrarToast('Não foi possível enviar a reação ao WhatsApp.');
                        return;
                    }
                    row.querySelector('.message-reaction')?.remove();
                    const cachedMessage = window.__messageCache?.[messageId];
                    if (cachedMessage) {
                        cachedMessage.reacao = emoji;
                        cachedMessage.reacao_quantidade = 1;
                        cachedMessage.reacao_detalhes = JSON.stringify([{name: currentUser || 'Você', emoji}]);
                    }
                    const badge = document.createElement('button');
                    badge.type = 'button';
                    badge.className = 'message-reaction absolute -bottom-2 left-3 inline-flex items-center gap-0.5 rounded-full border border-white/10 bg-slate-800 px-1.5 py-0.5 text-sm leading-none shadow';
                    badge.innerHTML = `<span>${escapeHtml(emoji)}</span><span class="text-[10px] font-black text-slate-300">1</span>`;
                    badge.onclick = (click) => showReactionPeople(messageId, click);
                    row.querySelector('.bubble')?.appendChild(badge);
                    picker.remove();
                    mostrarToast(`Reação ${emoji} adicionada`);
                } catch (error) {
                    console.error('Erro ao reagir à mensagem:', error);
                    picker.remove();
                    mostrarToast('Não foi possível enviar a reação. Verifique a conexão com o WhatsApp.');
                }
            };
            picker.appendChild(button);
        });
        document.body.appendChild(picker);
        picker.addEventListener('click', event => event.stopPropagation());
        if (!document.body.dataset.reactionDismiss) {
            document.body.dataset.reactionDismiss = 'true';
            document.addEventListener('click', event => {
                if (!event.target.closest('.reaction-picker, .reaction-trigger')) {
                    document.querySelectorAll('.reaction-picker').forEach(item => item.remove());
                }
            });
        }
    }

    async function editarMensagem(messageId) {
        const current = document.querySelector(`[data-message-id="${messageId}"]`);
        const text = prompt('Edite a mensagem:', current?.dataset.messageText || '');
        if (text === null || !text.trim()) return;
        const res = await fetch(`/api/tickets/chat/message/${messageId}`, {
            method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({mensagem: text.trim()})
        });
        if (!res.ok) { mostrarToast('Não foi possível editar a mensagem.'); return; }
        const result = await res.json().catch(() => ({}));
        mostrarToast(result.whatsapp_synced === false
            ? 'Corrigida nesta Central. O WhatsApp não permite editar a mensagem original.'
            : 'Mensagem editada com sucesso.');
        await loadMessages(activeTicketId);
    }

    async function encaminharMensagensPorNumeroLegacy(messageIds) {
        const ids = [...new Set((messageIds || []).map(Number).filter(Boolean))].slice(0, 50);
        if (!ids.length) return mostrarToast('Selecione pelo menos uma mensagem.');
        const target = prompt('Informe o nÃºmero do WhatsApp de destino com DDD (ou o JID do grupo):');
        if (!target || !target.trim()) return;
        try {
            const res = await fetch(`/api/tickets/chat/message/${ids[0]}/forward`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({number: target.trim(), message_ids: ids})
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) throw new Error(data.detail || 'NÃ£o foi possÃ­vel encaminhar');
            mostrarToast(`${data.count || ids.length} mensagem(ns) encaminhada(s) com sucesso.`);
            return true;
        } catch (error) {
            mostrarToast(error.message || 'NÃ£o foi possÃ­vel encaminhar a mensagem.');
        }
    }

    async function encaminharMensagem(messageId) {
        return encaminharMensagens([messageId]);
    }

    async function encaminharMensagensSelecionadas() {
        const ids = Array.from(selectedMessageIds).map(Number);
        if (!ids.length) return mostrarToast('Selecione pelo menos uma mensagem.');
        const sent = await encaminharMensagens(ids);
        if (sent) cancelarSelecaoMensagens();
    }

    function fecharDestinatarioForward(value = null) {
        const modal = document.getElementById('forward-recipient-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
            modal.style.display = 'none';
        }
        if (forwardRecipientResolver) {
            const resolve = forwardRecipientResolver;
            forwardRecipientResolver = null;
            resolve(value);
        }
    }

    function renderDestinatariosForward(query = '') {
        const list = document.getElementById('forward-recipient-list');
        if (!list) return;
        const term = String(query || '').toLowerCase().trim();
        const recipients = forwardRecipientItems.filter(item =>
            !term || `${item.name} ${item.number}`.toLowerCase().includes(term)
        );
        list.innerHTML = '';
        if (!recipients.length) {
            list.innerHTML = '<div class="px-3 py-5 text-center text-xs text-slate-500">Nenhum contato ou grupo encontrado.</div>';
            return;
        }
        recipients.forEach(item => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'flex w-full items-center justify-between rounded-xl px-3 py-2 text-left hover:bg-white/10';
            button.innerHTML = `<span class="min-w-0"><strong class="block truncate text-xs text-slate-100">${escapeHtml(item.name)}</strong><small class="block truncate text-[10px] text-slate-500">${escapeHtml(item.number)}</small></span><span class="text-lg text-indigo-300">↗</span>`;
            button.onclick = () => {
                forwardRecipientInstance = item.instance || '';
                fecharDestinatarioForward(item.number);
            };
            list.appendChild(button);
        });
    }

    async function carregarDestinatariosForward() {
        const unique = new Map();
        const addRecipient = (number, name, instance = '') => {
            number = String(number || '').trim();
            if (!number || number === 'null' || number === 'undefined' || number.toLowerCase().includes('@lid')) return;
            if (Number(activeTicketId) && chatsData.some(chat => Number(chat.id) === Number(activeTicketId) && String(chat.whatsapp_cliente || '').trim() === number)) return;
            if (!unique.has(number)) unique.set(number, {number, name: name || number, instance: instance || ''});
        };

        chatsData.forEach(chat => addRecipient(
            chat.whatsapp_cliente,
            getChatDisplayName(chat),
            chat.whatsapp_instance
        ));

        const activeChat = chatsData.find(chat => Number(chat.id) === Number(activeTicketId));
        const instance = activeChat?.whatsapp_instance || '';
        try {
            const url = instance
                ? `/api/whatsapp/contacts?instance=${encodeURIComponent(instance)}`
                : '/api/whatsapp/contacts';
            const response = await fetch(url, {credentials: 'include', cache: 'no-store'});
            if (response.ok) {
                const contacts = await response.json();
                (Array.isArray(contacts) ? contacts : []).forEach(contact => addRecipient(
                    contact.number || contact.id,
                    contact.name || contact.pushName,
                    contact.instance || instance
                ));
            }
        } catch (_) {
            // As conversas carregadas continuam disponíveis mesmo se a sincronização falhar.
        }
        forwardRecipientItems = [...unique.values()];
        renderDestinatariosForward(document.getElementById('forward-recipient-search')?.value || '');
    }

    function filtrarDestinatariosForward(query) {
        renderDestinatariosForward(query);
    }

    function confirmarDestinatarioForward() {
        const input = document.getElementById('forward-recipient-number');
        const value = String(input?.value || '').trim();
        if (!value) return mostrarToast('Informe um número ou JID de grupo.');
        forwardRecipientInstance = '';
        fecharDestinatarioForward(value);
    }

    function selecionarDestinatarioForward() {
        const modal = document.getElementById('forward-recipient-modal');
        const input = document.getElementById('forward-recipient-number');
        const search = document.getElementById('forward-recipient-search');
        if (!modal) return Promise.resolve(null);
        if (input) input.value = '';
        if (search) search.value = '';
        forwardRecipientItems = [];
        forwardRecipientInstance = '';
        renderDestinatariosForward();
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        modal.style.display = 'flex';
        modal.style.zIndex = '9999';
        carregarDestinatariosForward();
        setTimeout(() => search?.focus(), 50);
        return new Promise(resolve => { forwardRecipientResolver = resolve; });
    }

    // Substitui o prompt antigo por uma lista visual de contatos e grupos.
    async function encaminharMensagens(messageIds) {
        const ids = [...new Set((messageIds || []).map(Number).filter(Boolean))].slice(0, 50);
        if (!ids.length) return mostrarToast('Selecione pelo menos uma mensagem.');
        if (forwardInProgress) return false;
        const target = await selecionarDestinatarioForward();
        if (!target || !target.trim()) return false;
        forwardInProgress = true;
        mostrarToast('Encaminhando mensagem...');
        try {
            const res = await fetchWithTimeout(`/api/tickets/chat/message/${ids[0]}/forward`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({number: target.trim(), message_ids: ids, instance: forwardRecipientInstance || undefined})
            // Arquivos como PDF, vídeo e áudio podem levar mais tempo para
            // subir até o WhatsApp do que uma mensagem de texto.
            }, 60000);
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) throw new Error(data.detail || `O WhatsApp recusou o encaminhamento (${data.sent_count || 0}/${data.count || ids.length}).`);
            mostrarToast(`${data.count || ids.length} mensagem(ns) encaminhada(s) com sucesso.`);
            return true;
        } catch (error) {
            mostrarToast(error.name === 'AbortError'
                ? 'O WhatsApp demorou para responder. Verifique a conexão e tente novamente.'
                : (error.message || 'Nao foi possivel encaminhar a mensagem.'));
            return false;
        } finally {
            forwardInProgress = false;
        }
    }

    function toggleMessageMenu(messageId, event) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        const menu = document.getElementById(`message-menu-${messageId}`);
        if (!menu) return;

        // Se este menu específico já estiver visível, fecha e sai (toggle)
        const isCurrentlyOpen = !menu.classList.contains('hidden') && menu.style.display !== 'none';
        fecharMenusMensagem();
        if (isCurrentlyOpen) return;

        // Anexa ao body para não ser cortado por overflow-hidden ou afetado por backdrop-filter de pais
        if (menu.parentElement !== document.body) {
            document.body.appendChild(menu);
        }

        const triggerButton = event?.currentTarget || (event?.target?.closest ? event.target.closest('button') : null) || document.querySelector(`[data-message-id="${messageId}"] .message-actions button`);
        const bubble = document.querySelector(`[data-message-id="${messageId}"] .bubble`);
        const anchorRect = triggerButton ? triggerButton.getBoundingClientRect() : (bubble ? bubble.getBoundingClientRect() : null);

        menu.classList.remove('hidden');
        menu.style.display = 'block';
        menu.style.position = 'fixed';
        menu.style.zIndex = '99999';
        menu.style.visibility = 'hidden';
        menu.style.left = '0px';
        menu.style.top = '0px';
        menu.style.right = 'auto';
        menu.style.bottom = 'auto';

        const menuRect = menu.getBoundingClientRect();
        menu.style.visibility = 'visible';

        const margin = 8;
        const menuWidth = menuRect.width || 175;
        const menuHeight = menuRect.height || 280;

        let left = anchorRect ? (anchorRect.right - menuWidth) : (window.innerWidth - menuWidth - 20);
        left = Math.max(margin, Math.min(left, window.innerWidth - menuWidth - margin));

        let top;
        if (anchorRect) {
            const spaceBelow = window.innerHeight - anchorRect.bottom - margin;
            const spaceAbove = anchorRect.top - margin;
            // Abre para baixo se houver espaço suficiente; caso contrário, abre para cima
            if (spaceBelow >= menuHeight || spaceBelow >= spaceAbove) {
                top = anchorRect.bottom + 4;
            } else {
                top = anchorRect.top - menuHeight - 4;
            }
        } else {
            top = Math.max(margin, Math.min(100, window.innerHeight - menuHeight - margin));
        }

        top = Math.max(margin, Math.min(top, window.innerHeight - menuHeight - margin));

        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
    }

    function fecharMenusMensagem() {
        document.querySelectorAll('.message-menu').forEach(item => {
            item.classList.add('hidden');
            item.style.display = 'none';
        });
    }

    document.addEventListener('click', fecharMenusMensagem);
    window.addEventListener('resize', fecharMenusMensagem);
    window.addEventListener('blur', fecharMenusMensagem);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') fecharMenusMensagem();
    });

    async function excluirMensagem(messageId) {
        if (!confirm('Excluir esta mensagem da Central?')) return;
        const res = await fetch(`/api/tickets/chat/message/${messageId}`, {method: 'DELETE'});
        if (!res.ok) { mostrarToast('Não foi possível excluir a mensagem.'); return; }
        await loadMessages(activeTicketId);
        loadChats();
    }

    async function pollActiveMessages() {
        if (!activeTicketId || activeMessagesPollPromise) return;
        const ticketId = activeTicketId;
        const sinceId = lastTimelineMessageId;
        const request = (async () => {
        try {
            const res = await fetchWithTimeout(`/api/tickets/chat?chamado_id=${ticketId}&since_id=${sinceId}`);
            if (!res.ok) return;
            const data = await res.json();
            if (sameTicket(ticketId, activeTicketId)) {
                const newMessages = data.messages || [];
                newMessages.forEach(message => appendMessageToTimeline(message, true));
                (data.status_updates || []).forEach(update => updateTimelineMessageStatus(update.id, update.whatsapp_status));
                if (newMessages.some(message => !message.is_me)) markAsRead(ticketId);
            }
        } catch (_) {}
        })();
        activeMessagesPollPromise = request;
        try { await request; } finally {
            if (activeMessagesPollPromise === request) activeMessagesPollPromise = null;
        }
    }

    async function markAsRead(ticketId) {
        try {
            await fetch(`/api/tickets/chat/mark_read?chamado_id=${ticketId}`, { method: 'POST' });
            const chat = chatsData.find(c => c.id === ticketId);
            if (chat) chat.unread_admin = 0;
            const badge = document.getElementById(`badge-container-${ticketId}`);
            if (badge) badge.innerHTML = '';
            const card = document.getElementById(`chat-card-${ticketId}`);
            if (card) card.classList.remove('unread', 'mychat-unread');
        } catch(e) {}
    }

    async function marcarComoNaoLida(ticketId) {
        if (!ticketId) return;
        try {
            const res = await fetch(`/api/tickets/chat/mark_unread?chamado_id=${ticketId}`, {method: 'POST'});
            if (!res.ok) throw new Error();
            const chat = chatsData.find(c => c.id === ticketId);
            if (chat) chat.unread_admin = Math.max(1, Number(chat.unread_admin || 0));
            renderChatsList();
            mostrarToast('Conversa marcada como não lida.');
        } catch (_) {
            mostrarToast('Não foi possível marcar a conversa como não lida.');
        }
    }

    // --- Envio de Mensagens e Ações ---

    const emojiCategories = [
        {
            id: 'faces',
            name: 'Expressões',
            icon: '😀',
            emojis: [
                '😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','🫠','😉','😊','😇',
                '🥰','😍','🤩','😘','😗','😚','😙','😋','😛','😜','🤪','😝','🤑','🤗',
                '🤭','🤫','🤔','🫣','🫡','🤐','🤨','😐','😑','😶','🫥','😏','😒','🙄',
                '😬','🤥','😌','😔','😪','🤤','😴','😷','🤒','🤕','🤢','🤮','🤧','🥵',
                '🥶','🥴','😵','🤯','🤠','🥳','🥸','😎','🤓','🧐','😕','🫤','😟','🙁',
                '😮','😯','😲','😳','🥺','🥹','😦','😧','😨','😰','😥','😢','😭','😱',
                '😖','😣','😞','😓','😩','😫','🥱','😤','😡','😠','🤬','😈','👿','💀',
                '☠️','💩','🤡','👹','👺','👻','👽','👾','🤖'
            ]
        },
        {
            id: 'gestures',
            name: 'Mãos & Gestos',
            icon: '👍',
            emojis: [
                '👍','👎','👌','🤌','🤏','✌️','🤞','🫰','🤟','🤘','🤙','👈','👉','👆',
                '👇','☝️','🫵','👋','🤚','🖐️','✋','🖖','🫱','🫲','🫳','🫴','✊','👊',
                '🤛','🤜','👏','🙌','🫶','👐','🤲','🤝','🙏','✍️','💅','🤳','💪','🦾',
                '🦿','🦵','🦶','👂','🦻','👃','🧠','🫀','🫁','👀','👁️','👅','👄','💋'
            ]
        },
        {
            id: 'work',
            name: 'Atendimento & Escritório',
            icon: '💼',
            emojis: [
                '✅','✔️','☑️','❌','✖️','⚠️','🚨','💡','📌','📍','📎','📄','📑','🧾',
                '📊','📈','📉','📅','📆','⏰','⏱️','⏳','⌛','💬','🗨️','💭','📢','📣',
                '🔔','🔕','✉️','📧','📦','📬','📮','💼','📁','📂','🗂️','📋','📝','✏️',
                '✒️','🖋️','🖊️','🔍','🔎','🔒','🔓','🔑','🗝️','🛠️','🔧','🔨','⚙️','💻',
                '🖥️','🖨️','⌨️','🖱️','📱','☎️','📞','📠','🔋','🔌','💰','💳','💵'
            ]
        },
        {
            id: 'hearts',
            name: 'Corações & Reações',
            icon: '❤️',
            emojis: [
                '❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❤️‍🔥','❤️‍🩹','❣️','💕',
                '💞','💓','💗','💖','💘','💝','💟','✨','⭐','🌟','💫','💥','🔥','💯',
                '💢','💨','💤','🎉','🎊','🎈','🎁','🏆','🥇','🥈','🥉','🎯'
            ]
        },
        {
            id: 'objects',
            name: 'Objetos & Símbolos',
            icon: '☕',
            emojis: [
                '☕','🍵','🥤','🧃','🍺','🍻','🥂','🍷','🍾','🍕','🍔','🍟','🥪','🌮',
                '🍣','🍫','🍿','🍩','🎂','🍰','🍦','🚀','✈️','🚗','🚕','🚙','🚌','🛵',
                '🚲','🛴','🛒','☀️','🌤️','⛅','☁️','🌧️','⛈️','⚡','❄️','🌈','☂️','⛱️'
            ]
        }
    ];

    function initEmojiPicker() {
        const picker = document.getElementById('emoji-picker');
        if (!picker || picker.dataset.initialized) return;
        picker.dataset.initialized = 'true';

        const tabsContainer = document.getElementById('emoji-category-tabs');
        const scrollContainer = document.getElementById('emoji-list-scroll');
        if (!tabsContainer || !scrollContainer) return;

        tabsContainer.innerHTML = '';
        scrollContainer.innerHTML = '';

        emojiCategories.forEach((cat, index) => {
            // Tab button
            const tabBtn = document.createElement('button');
            tabBtn.type = 'button';
            tabBtn.className = `flex-1 py-1 rounded-lg text-sm text-center transition-all ${index === 0 ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-white hover:bg-white/5'}`;
            tabBtn.title = cat.name;
            tabBtn.textContent = cat.icon;
            tabBtn.onclick = () => {
                const section = document.getElementById(`cat-${cat.id}`);
                if (section) {
                    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
                tabsContainer.querySelectorAll('button').forEach(b => {
                    b.className = 'flex-1 py-1 rounded-lg text-sm text-center transition-all text-slate-400 hover:text-white hover:bg-white/5';
                });
                tabBtn.className = 'flex-1 py-1 rounded-lg text-sm text-center transition-all bg-white/10 text-white';
            };
            tabsContainer.appendChild(tabBtn);

            // Category section
            const section = document.createElement('div');
            section.id = `cat-${cat.id}`;
            section.className = 'emoji-category-section';

            const header = document.createElement('div');
            header.className = 'text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5';
            header.innerHTML = `<span>${cat.icon}</span> <span>${cat.name}</span>`;
            section.appendChild(header);

            const grid = document.createElement('div');
            grid.className = 'grid grid-cols-8 gap-1';

            cat.emojis.forEach(emoji => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'h-8 w-8 flex items-center justify-center text-lg rounded-lg hover:bg-white/10 transition-all select-none cursor-pointer';
                btn.textContent = emoji;
                btn.onclick = () => insertEmoji(emoji);
                grid.appendChild(btn);
            });

            section.appendChild(grid);
            scrollContainer.appendChild(section);
        });
    }

    function insertEmoji(emoji) {
        const input = document.getElementById('msg-input');
        if (!input || input.disabled) return;
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        input.value = input.value.slice(0, start) + emoji + input.value.slice(end);
        input.focus();
        input.selectionStart = input.selectionEnd = start + emoji.length;
    }

    function onEmojiSearch(query) {
        const q = (query || '').trim().toLowerCase();
        const scrollContainer = document.getElementById('emoji-list-scroll');
        if (!scrollContainer) return;

        scrollContainer.querySelectorAll('.emoji-category-section').forEach(section => {
            let hasVisible = false;
            section.querySelectorAll('.grid > button').forEach(btn => {
                const emoji = btn.textContent;
                if (!q || emoji.includes(q)) {
                    btn.classList.remove('hidden');
                    hasVisible = true;
                } else {
                    btn.classList.add('hidden');
                }
            });
            if (hasVisible) {
                section.classList.remove('hidden');
            } else {
                section.classList.add('hidden');
            }
        });
    }

    function toggleEmojiPicker() {
        const picker = document.getElementById('emoji-picker');
        const input = document.getElementById('msg-input');
        if (!picker || !input || input.disabled) return;
        document.getElementById('gif-picker')?.classList.add('hidden');
        if (!picker.dataset.initialized) {
            initEmojiPicker();
        }
        picker.classList.toggle('hidden');
        if (!picker.classList.contains('hidden')) {
            const searchInput = document.getElementById('emoji-search-input');
            if (searchInput) {
                searchInput.value = '';
                onEmojiSearch('');
                setTimeout(() => searchInput.focus(), 50);
            }
        }
    }

    const gifCatalog = [
        'https://media.giphy.com/media/111ebonMs90YLu/giphy.gif',
        'https://media.giphy.com/media/3o7aD2saalBwwftBIY/giphy.gif',
        'https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/giphy.gif',
        'https://media.giphy.com/media/26BRrSvJUa0crqw4E/giphy.gif',
        'https://media.giphy.com/media/5GoVLqeAOo6PK/giphy.gif',
        'https://media.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.gif',
        'https://media.giphy.com/media/26AHONQ79FdWZhAI0/giphy.gif',
        'https://media.giphy.com/media/l46CyJmS9KUbokzsI/giphy.gif',
        'https://media.giphy.com/media/3o6ZsYeltfhsqPF6A8/giphy.gif',
        'https://media.giphy.com/media/edE0oMB7nDYIdMeQph/giphy.gif',
        'https://media.giphy.com/media/l77h85YxJpdfpqv8nh/giphy.gif',
        'https://media.giphy.com/media/njIhgNElKSj6vYKFff/giphy.gif',
        'https://media.giphy.com/media/RfF4fXRvVVIEumYLoB/giphy.gif',
        'https://media.giphy.com/media/BLy2B7ue1djmAEnRHi/giphy.gif',
        'https://media.giphy.com/media/4VSuZmB6p8RDwM1fxB/giphy.gif',
        'https://media.giphy.com/media/u4ARuKtC4OQXkeMKhh/giphy.gif',
        'https://media.giphy.com/media/DfwlVzwwScDjsb0yCj/giphy.gif',
        'https://media.giphy.com/media/2mEfLz2zLRJZH0iMfq/giphy.gif',
        'https://media.giphy.com/media/TJrS7r0f6SOthGTiPe/giphy.gif'
    ];

    function renderGifCatalog() {
        const grid = document.getElementById('gif-grid');
        if (!grid) return;
        grid.innerHTML = '';
        [...new Set(gifCatalog)].forEach(url => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'overflow-hidden rounded-lg border border-white/10 bg-black/20 transition hover:border-emerald-400';
            button.innerHTML = `<img src="${url}" alt="GIF" loading="lazy" onerror="this.closest('button')?.remove()" class="h-20 w-full object-cover">`;
            button.onclick = () => sendGif(url);
            grid.appendChild(button);
        });
    }

    function toggleGifPicker() {
        const picker = document.getElementById('gif-picker');
        const input = document.getElementById('msg-input');
        if (!picker || !input || input.disabled) return;
        document.getElementById('emoji-picker')?.classList.add('hidden');
        renderGifCatalog();
        picker.classList.toggle('hidden');
    }

    async function sendGif(url) {
        const picker = document.getElementById('gif-picker');
        if (!activeTicketId) return;
        try {
            // O WhatsApp só aceita arquivos MP4 para tocar como GIF animado nativo.
            // O Giphy (onde os GIFs estão hospedados) fornece a versão MP4 automaticamente!
            let finalUrl = url.replace('.gif', '.mp4');
            let isMp4 = true;
            let response = await fetch(finalUrl);
            
            if (!response.ok) {
                // Fallback de segurança se o mp4 falhar
                finalUrl = url;
                isMp4 = false;
                response = await fetch(finalUrl);
                if (!response.ok) throw new Error('GIF indisponível');
            }
            
            const blob = await response.blob();
            const filename = isMp4 ? `gif-${Date.now()}.mp4` : `gif-${Date.now()}.gif`;
            const mimeType = isMp4 ? 'video/mp4' : 'image/gif';
            
            const file = new File([blob], filename, { type: mimeType });
            const transfer = new DataTransfer();
            transfer.items.add(file);
            const attachmentInput = document.getElementById('attachment-input');
            attachmentInput.files = transfer.files;
            picker?.classList.add('hidden');
            await sendMessage();
        } catch (_) {
            mostrarToast('Não foi possível carregar este GIF.');
        }
    }

    // Fechar modais de Emoji e GIF ao clicar fora ou apertar ESC
    document.addEventListener('click', (event) => {
        const emojiPicker = document.getElementById('emoji-picker');
        const emojiBtn = document.getElementById('emoji-picker-btn');
        if (emojiPicker && !emojiPicker.classList.contains('hidden')) {
            if (!emojiPicker.contains(event.target) && !emojiBtn?.contains(event.target)) {
                emojiPicker.classList.add('hidden');
            }
        }

        const gifPicker = document.getElementById('gif-picker');
        const gifBtn = document.getElementById('gif-picker-btn');
        if (gifPicker && !gifPicker.classList.contains('hidden')) {
            if (!gifPicker.contains(event.target) && !gifBtn?.contains(event.target)) {
                gifPicker.classList.add('hidden');
            }
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            document.getElementById('emoji-picker')?.classList.add('hidden');
            document.getElementById('gif-picker')?.classList.add('hidden');
        }
    });

    async function sendMessage() {
        if (!activeTicketId) return;
        
        const input = document.getElementById('msg-input');
        const attachmentInput = document.getElementById('attachment-input');
        const text = input.value.trim();
        const files = attachmentInput && attachmentInput.files ? Array.from(attachmentInput.files) : [];
        if (!text && !files.length) return;
        
        try {
            const items = files.length ? files : [null];
            for (let index = 0; index < items.length; index += 1) {
                const form = new FormData();
                form.append('mensagem', index === 0 ? text : '');
                if (index === 0 && replyToMessageState?.id) form.append('reply_to_id', replyToMessageState.id);
                if (items[index]) form.append('anexo', items[index]);
                const res = await fetch(`/api/tickets/chat/send?chamado_id=${activeTicketId}`, {
                    method: 'POST',
                    body: form
                });
                if (!res.ok) {
                    const detail = await res.text();
                    throw new Error(detail || 'Falha ao enviar mensagem.');
                }
                // Mostra imediatamente a mensagem enviada no Tauri. O webhook
                // do WhatsApp pode demorar ou não retornar eventos fromMe.
                const sentPayload = await res.json().catch(() => null);
                if (sentPayload?.message) {
                    appendMessageToTimeline({
                        ...sentPayload.message,
                        is_me: true,
                    }, true);
                }
                if (sentPayload?.warning) mostrarToast(sentPayload.warning);
            }
            input.value = '';
            pendingMessageDrafts.delete(String(activeTicketId));
            await loadMessages(activeTicketId);
            cancelReply();
            loadChats();
            if (attachmentInput) attachmentInput.value = '';
            clearAttachmentPreview();
            const attachmentName = document.getElementById('attachment-name');
            if (attachmentName) { attachmentName.textContent = ''; attachmentName.classList.add('hidden'); }
        } catch(e) {
            mostrarToast(e.message || 'Erro de rede ao enviar.');
        }
    }

    let audioRecorder = null;
    let audioStream = null;
    let audioChunks = [];
    let audioTimer = null;
    let audioStartedAt = 0;

    async function toggleAudioRecording() {
        if (audioRecorder && audioRecorder.state === 'recording') {
            audioRecorder.stop();
            return;
        }
        if (!activeTicketId) return mostrarToast('Selecione uma conversa primeiro.');
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
            mostrarToast('A gravação direta exige HTTPS. Selecione um áudio já gravado pelo botão de anexo.');
            document.getElementById('attachment-input')?.click();
            return;
        }
        if (!window.MediaRecorder) {
            return mostrarToast('Seu navegador não suporta gravação de áudio. Use o botão de anexo.');
        }
        try {
            audioStream = await navigator.mediaDevices.getUserMedia({audio: true});
            const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type)) || '';
            audioRecorder = new MediaRecorder(audioStream, mimeType ? {mimeType} : undefined);
            audioChunks = [];
            audioRecorder.ondataavailable = event => { if (event.data.size) audioChunks.push(event.data); };
            audioRecorder.onstop = async () => {
                clearInterval(audioTimer);
                const blob = new Blob(audioChunks, {type: audioRecorder.mimeType || 'audio/webm'});
                audioStream?.getTracks().forEach(track => track.stop());
                audioStream = null;
                const input = document.getElementById('attachment-input');
                if (blob.size && input) {
                    const file = new File([blob], `audio-${Date.now()}.webm`, {type: blob.type});
                    const transfer = new DataTransfer();
                    transfer.items.add(file);
                    input.files = transfer.files;
                    await sendMessage();
                }
                finishAudioRecordingUi();
            };
            audioRecorder.start();
            audioStartedAt = Date.now();
            const timer = document.getElementById('audio-recording-time');
            const button = document.getElementById('record-audio');
            timer?.classList.remove('hidden');
            if (button) { button.classList.add('bg-rose-500/20', 'text-rose-300'); button.title = 'Parar gravação'; }
            audioTimer = setInterval(() => {
                const elapsed = Math.floor((Date.now() - audioStartedAt) / 1000);
                if (timer) timer.textContent = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
            }, 250);
        } catch (_) {
            audioStream?.getTracks().forEach(track => track.stop());
            audioStream = null;
            mostrarToast('Permita o acesso ao microfone para gravar áudio.');
        }
    }

    function finishAudioRecordingUi() {
        clearInterval(audioTimer);
        const timer = document.getElementById('audio-recording-time');
        const button = document.getElementById('record-audio');
        timer?.classList.add('hidden');
        if (timer) timer.textContent = '00:00';
        button?.classList.remove('bg-rose-500/20', 'text-rose-300');
        if (button) button.title = 'Gravar áudio';
        audioRecorder = null;
    }

    function showAttachmentPreview(file) {
        const preview = document.getElementById('attachment-preview');
        const image = document.getElementById('attachment-preview-image');
        const name = document.getElementById('attachment-preview-name');
        if (!preview || !name) return;
        name.textContent = file?.name || 'Arquivo selecionado';
        if (file?.type?.startsWith('image/') && image) {
            image.src = URL.createObjectURL(file);
            image.classList.remove('hidden');
        } else {
            image?.classList.add('hidden');
        }
        preview.classList.remove('hidden');
        preview.classList.add('flex');
    }

    function savePendingAttachment(ticketId) {
        const input = document.getElementById('attachment-input');
        const files = input?.files ? Array.from(input.files) : [];
        if (ticketId == null) return;
        if (files.length) pendingAttachments.set(String(ticketId), files);
        else pendingAttachments.delete(String(ticketId));
    }

    function restorePendingAttachment(ticketId) {
        const files = pendingAttachments.get(String(ticketId)) || [];
        const input = document.getElementById('attachment-input');
        if (!input || !files.length) return;
        const transfer = new DataTransfer();
        files.forEach(file => transfer.items.add(file));
        input.files = transfer.files;
        showAttachmentPreview(files[0]);
    }

    function savePendingMessageDraft(ticketId) {
        const input = document.getElementById('msg-input');
        if (ticketId == null) return;
        const draft = String(input?.value || '');
        if (draft) pendingMessageDrafts.set(String(ticketId), draft);
        else pendingMessageDrafts.delete(String(ticketId));
    }

    function restorePendingMessageDraft(ticketId) {
        const input = document.getElementById('msg-input');
        if (!input) return;
        input.value = pendingMessageDrafts.get(String(ticketId)) || '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function clearAttachmentPreview(preserveDraft = false) {
        const input = document.getElementById('attachment-input');
        if (input) input.value = '';
        if (!preserveDraft && activeTicketId != null) {
            pendingAttachments.delete(String(activeTicketId));
        }
        document.getElementById('attachment-preview')?.classList.add('hidden');
        document.getElementById('attachment-preview')?.classList.remove('flex');
        document.getElementById('attachment-name')?.classList.add('hidden');
    }

    document.getElementById('attachment-input')?.addEventListener('change', function () {
        const label = document.getElementById('attachment-name');
        const files = this.files ? Array.from(this.files) : [];
        const file = files[0] || null;
        if (!label) return;
        label.textContent = file ? `📎 ${file.name}` : '';
        label.replaceChildren();
        if (file && file.type.startsWith('image/')) {
            const preview = document.createElement('img');
            preview.src = URL.createObjectURL(file);
            preview.alt = file.name;
            preview.className = 'h-7 w-7 rounded object-cover';
            label.appendChild(preview);
        }
        const name = document.createElement('span');
        name.textContent = files.length === 1 ? file?.name || '' : (files.length ? `${files.length} arquivos selecionados` : '');
        label.appendChild(name);
        label.classList.toggle('hidden', !files.length);
        label.classList.toggle('inline-flex', !!files.length);
        label.classList.add('hidden');
        if (file) showAttachmentPreview(file);
    });

    // Permite colar um print diretamente no campo da conversa (Ctrl+V).
    document.getElementById('msg-input')?.addEventListener('paste', function (event) {
        const clipboardItems = Array.from(event.clipboardData?.items || []);
        const imageItem = clipboardItems.find(item => item.kind === 'file' && item.type.startsWith('image/'));
        if (!imageItem) return;

        const pastedBlob = imageItem.getAsFile();
        const attachmentInput = document.getElementById('attachment-input');
        if (!pastedBlob || !attachmentInput) return;

        event.preventDefault();
        const extension = (pastedBlob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const pastedFile = new File([pastedBlob], `print-${Date.now()}.${extension}`, { type: pastedBlob.type });
        const transfer = new DataTransfer();
        transfer.items.add(pastedFile);
        attachmentInput.files = transfer.files;

        const label = document.getElementById('attachment-name');
        if (label) {
            label.replaceChildren();
            const preview = document.createElement('img');
            preview.src = URL.createObjectURL(pastedFile);
            preview.alt = 'Prévia do print';
            preview.className = 'h-7 w-7 rounded object-cover';
            label.appendChild(preview);
            const name = document.createElement('span');
            name.textContent = pastedFile.name;
            label.appendChild(name);
            label.classList.remove('hidden');
            label.classList.add('inline-flex');
            label.classList.add('hidden');
            showAttachmentPreview(pastedFile);
        }
        mostrarToast('Print anexado. Clique em enviar.');
    });

    async function notifyTyping() {
        if (!activeTicketId) return;
        try {
            await fetch(`/api/tickets/chat/typing?chamado_id=${activeTicketId}`, { method: 'POST' });
        } catch (_) {}
    }

    async function pollTyping() {
        if (!activeTicketId || typingPolling || document.hidden) return;
        typingPolling = true;
        try {
            const res = await fetch(`/api/tickets/chat/get_typing?chamado_id=${activeTicketId}`);
            if (!res.ok) return;
            const data = await res.json();
            const indicator = document.getElementById('typing-indicator');
            if (!indicator) return;
            if (data.typing && data.typing.length) {
                indicator.textContent = data.media ? '🎙️ gravando áudio...' : `${data.typing.join(', ')} digitando...`;
                indicator.classList.remove('hidden');
            } else if (!remoteTyping) {
                indicator.classList.add('hidden');
            }
        } catch (_) {}
        finally { typingPolling = false; }
    }

    function handleInputKeydown(event) {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            sendMessage();
        }
    }

    async function loadChatBackground() {
        try {
            const localBackground = JSON.parse(localStorage.getItem('whatsapp_chat_background') || 'null');
            if (localBackground) {
                const localChat = document.querySelector('.col-chat');
                localChat?.style.setProperty('--chat-bg-color', localBackground.color || '#0b141a');
                if (localChat) {
                    localChat.style.setProperty('--chat-bg-image', localBackground.image ? `url("${localBackground.image}")` : 'none');
                    if (localBackground.image) {
                        localChat.style.backgroundRepeat = 'no-repeat';
                        localChat.style.backgroundPosition = 'center';
                        localChat.style.backgroundSize = 'cover';
                    }
                }
                return;
            }
            const res = await fetch('/api/whatsapp/instances');
            if (!res.ok) return;
            const data = await res.json();
            const chat = document.querySelector('.col-chat');
            if (!chat) return;
            chat.style.setProperty('--chat-bg-color', data.chat_background_color || '#0b141a');
            const image = String(data.chat_background_image || '').trim();
            chat.style.setProperty('--chat-bg-image', image ? `url("${image.replace(/["\\)]/g, '')}")` : 'none');
            if (image) {
                chat.style.backgroundRepeat = 'no-repeat';
                chat.style.backgroundPosition = 'center';
                chat.style.backgroundSize = 'cover';
            }
        } catch (_) {}
    }

    async function assumirTicket(ticketId) {
        try {
            const res = await fetch(`/api/whatsapp/assumir/${ticketId}`, { method: 'POST' });
            if (res.ok) {
                mostrarToast('Você assumiu esta conversa!');
                await loadChats();
                openChat(ticketId);
            }
        } catch(e) {
            mostrarToast('Erro ao assumir chamado.');
        }
    }

    let atendimentoOperators = [];

    async function loadAtendimentoOperators() {
        try {
            const res = await fetch('/api/whatsapp/operators');
            if (res.ok) atendimentoOperators = await res.json();
        } catch (e) {
            console.warn('Não foi possível carregar atendentes', e);
        }
    }

    function fillTransferOperators(currentAssigned) {
        [document.getElementById('transfer-operator'), document.getElementById('transfer-operator-mobile')].forEach(select => {
            if (!select) return;
            select.innerHTML = '<option value="">Transferir para...</option>';
            atendimentoOperators.filter(operator => operator.name !== currentAssigned).forEach(operator => {
                const option = document.createElement('option');
                option.value = operator.name;
                option.textContent = operator.name;
                select.appendChild(option);
            });
        });
    }

    async function transferirTicket(ticketId) {
        const select = document.getElementById('transfer-operator');
        const mobileSelect = document.getElementById('transfer-operator-mobile');
        const assignedUser = select?.value || mobileSelect?.value;
        if (!assignedUser) return mostrarToast('Selecione um atendente');
        try {
            const res = await fetch(`/api/whatsapp/transferir/${ticketId}`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ assigned_user: assignedUser })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) throw new Error(data.detail || 'Falha ao transferir atendimento');
            mostrarToast(`Atendimento transferido para ${data.assigned_user}`);
            await loadChats();
            openChat(ticketId);
        } catch (e) {
            mostrarToast(e.message || 'Erro ao transferir atendimento');
        }
    }

    async function updateTicketField(field, value) {
        if (!activeTicketId) return;

        try {
            const chamado = chatsData.find(c => c.id === activeTicketId);
            if (!chamado) return;

            const res = await fetch('/api/whatsapp/ticket/update', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ ticket_id: activeTicketId, [field]: value })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
                throw new Error(data.detail || 'Não foi possível salvar a alteração.');
            }

            chamado[field] = value;
            mostrarToast(field === 'prioridade' ? 'Prioridade salva' : 'Categoria salva');
            renderChatsList();
        } catch(e) {
            mostrarToast(e.message || 'Erro ao salvar alteração');
            const chamado = chatsData.find(c => c.id === activeTicketId);
            if (chamado) {
                const inputId = field === 'prioridade' ? 'detail-priority' : 'detail-category';
                const input = document.getElementById(inputId);
                if (input) input.value = chamado[field] || input.value;
            }
        }
    }

    // --- Modal do Encerramento (Resolver) ---

    function openSolutionModal() {
        if (!activeTicketId) return;
        document.getElementById('atendSolutionModal').classList.remove('hidden');
    }

    function closeSolutionModal() {
        document.getElementById('atendSolutionModal').classList.add('hidden');
    }

    async function resolverChamadoSubmit(e) {
        e.preventDefault();
        if (!activeTicketId) return;
        
        const sendMsgCb = document.getElementById('send-closing-msg');
        const sendMsg = sendMsgCb ? sendMsgCb.checked : true;
        await finalizarAtendimento('', sendMsg);
    }

    async function finalizarAtendimento(nota, sendMsg = true) {
        if (!activeTicketId) return;
        const ticketIdToFinalize = activeTicketId;

        // Fecha o modal e atualiza a interface IMEDIATAMENTE (zero espera para o operador)
        closeSolutionModal();

        // Marca localmente como resolvido e limpa rascunhos
        const finalizedChat = chatsData.find(chat => sameTicket(chat.id, ticketIdToFinalize));
        if (finalizedChat) finalizedChat.status = 'Resolvido';
        pendingMessageDrafts.delete(String(ticketIdToFinalize));
        pendingAttachments.delete(String(ticketIdToFinalize));

        // Limpa o chat ativo e atualiza a fila lateral na hora (instantâneo)
        clearActiveConversation();
        renderChatsList();
        mostrarToast('Finalizando chamado...');

        try {
            const res = await fetch('/api/tickets/finalizar', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({id: ticketIdToFinalize, nota_tecnica: nota, send_message: sendMsg})
            });
            
            if (res.ok) {
                mostrarToast('Chamado finalizado!');
                loadChats();
            } else {
                const data = await res.json().catch(() => ({}));
                mostrarToast(data.detail || 'Falha ao encerrar chamado.');
                loadChats();
            }
        } catch(e) {
            mostrarToast('Erro de rede ao finalizar.');
            loadChats();
        }
    }

    // --- WebSockets e Tempo Real ---

    function connectWebSocket() {
        if (sessionExpired) return;
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
        if (wsReconnectTimer) {
            clearTimeout(wsReconnectTimer);
            wsReconnectTimer = null;
        }
        const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
        ws = new WebSocket(`${proto}://${window.location.host}/ws`);
        ws.onopen = function() {
            wsConnected = true;
            wsLastPongAt = Date.now();
            clearInterval(wsHeartbeat);
            clearInterval(wsWatchdog);
            wsHeartbeat = setInterval(() => {
                if (!ws || ws.readyState !== WebSocket.OPEN) return;
                try { ws.send('ping'); } catch (_) {}
            }, 20000);
            wsWatchdog = setInterval(() => {
                if (wsConnected && Date.now() - wsLastPongAt > 60000) {
                    try { ws.close(); } catch (_) {}
                }
            }, 10000);
            loadChats();
            if (activeTicketId) loadMessages(activeTicketId);
        };
        
        ws.onmessage = function(event) {
            if (event.data === "pong") {
                wsLastPongAt = Date.now();
                return;
            }
            
            try {
                const data = JSON.parse(event.data);
                
                if (data.event === "whatsapp_typing") {
                    if (sameTicket(data.ticket_id, activeTicketId)) {
                        remoteTyping = !!data.typing;
                        clearTimeout(remoteTypingTimeout);
                        const indicator = document.getElementById('typing-indicator');
                        if (indicator) {
                            indicator.textContent = data.media ? '🎙️ gravando áudio...' : 'digitando...';
                            indicator.classList.toggle('hidden', !data.typing);
                        }
                        if (data.typing) {
                            remoteTypingTimeout = setTimeout(() => {
                                remoteTyping = false;
                                document.getElementById('typing-indicator')?.classList.add('hidden');
                            }, 5000);
                        }
                    }
                }
                else if (data.event === "whatsapp_message_status") {
                    if (sameTicket(data.ticket_id, activeTicketId)) {
                        const msgId = data.msg_id || data.message_id || data.id;
                        const messageStatus = String(data.status || '').toLowerCase();
                        updateTimelineMessageStatus(msgId, messageStatus);
                    }
                }
                else if (data.event === "whatsapp_reaction") {
                    if (sameTicket(data.ticket_id, activeTicketId)) loadMessages(activeTicketId);
                }
                else if (data.event === "message_edited") {
                    if (sameTicket(data.chamado_id, activeTicketId)) loadMessages(activeTicketId);
                    loadChats();
                }
                else if (data.event === "new_appointment") {
                    if (currentTenantId != null && data.empresa_atendimento_id != null && Number(data.empresa_atendimento_id) !== Number(currentTenantId)) {
                        return;
                    }
                    notifyAppointmentConfirmation(data, 'confirmado');
                    focusDesktopAgendaAppointment(data.data_hora);
                    loadChats();
                }
                else if (data.event === "appointment_rescheduled") {
                    if (currentTenantId != null && data.empresa_atendimento_id != null && Number(data.empresa_atendimento_id) !== Number(currentTenantId)) {
                        return;
                    }
                    notifyAppointmentConfirmation(data, 'remarcado');
                    focusDesktopAgendaAppointment(data.data_hora);
                    loadDesktopAgenda().catch(() => {});
                    loadChats();
                }
                else if (data.event === "new_whatsapp_message" || data.event === "new_message") {
                    if (currentTenantId != null && data.empresa_atendimento_id != null && Number(data.empresa_atendimento_id) !== Number(currentTenantId)) {
                        return;
                    }
                    if (sameTicket(data.ticket_id, activeTicketId) || sameTicket(data.chamado_id, activeTicketId)) {
                        remoteTyping = false;
                        document.getElementById('typing-indicator')?.classList.add('hidden');
                    }
                    const tId = data.chamado_id || data.ticket_id;
                    if (!data.is_me && data.usuario !== currentUser) notifyIncomingMessage(data);

                    if (sameTicket(tId, activeTicketId)) {
                        const activeMessageId = data.msg_id || data.message_id || data.id;
                        const existingRow = activeMessageId ? document.querySelector(`[data-message-id="${CSS.escape(String(activeMessageId))}"]`) : null;
                        if (!existingRow) {
                            appendMessageToTimeline({
                                id: activeMessageId,
                                is_me: data.is_me || data.usuario === currentUser,
                                usuario: data.usuario || 'Cliente',
                                mensagem: data.preview || data.mensagem || '...',
                                whatsapp_status: data.whatsapp_status || (data.is_me || data.usuario === currentUser ? 'sent' : ''),
                                data_hora: new Date().toLocaleString('pt-BR', {
                                    day: '2-digit', month: '2-digit', year: 'numeric',
                                    hour: '2-digit', minute: '2-digit'
                                })
                            }, true);
                        }
                        // Recarrega o histórico completo para garantir que a conversa aberta
                        // mostre mensagens recebidas mesmo quando o payload do WebSocket
                        // chega incompleto ou antes de a lista de mensagens estar sincronizada.
                        setTimeout(() => {
                            if (sameTicket(activeTicketId, tId)) loadMessages(tId);
                        }, 180);

                        if (data.usuario !== currentUser) {
                            markAsRead(tId);
                        }
                    } else {
                        if (data.usuario !== currentUser) {
                            const c = chatsData.find(x => sameTicket(x.id, tId));
                            if(c) {
                                c.unread_admin = (c.unread_admin || 0) + 1;
                                notificationSnapshot.set(String(tId), Number(c.unread_admin || 0));
                            }
                        }
                    }

                    const c = chatsData.find(x => sameTicket(x.id, tId));
                    if(c) {
                        c.ultima_mensagem = data.preview || data.mensagem || '...';
                        const d = new Date();
                        c.data_ultima_mensagem = `${d.getDate().toString().padStart(2, '0')}/${(d.getMonth()+1).toString().padStart(2, '0')} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
                        c.data_ultima_mensagem_iso = d.toISOString();
                        
                        chatsData = chatsData.filter(x => !sameTicket(x.id, tId));
                        chatsData.unshift(c);
                        renderChatsList();
                    } else {
                        if (tId) notificationSnapshot.set(String(tId), 1);
                        loadChats();
                    }

                    if (!data.is_me && data.usuario !== currentUser) {
                        void focarAtendimentoRecebidoNoTauri(tId);
                    }
                } 
                else if (data.event === "new_whatsapp_chat") {
                    if (currentTenantId != null && data.empresa_atendimento_id != null && Number(data.empresa_atendimento_id) !== Number(currentTenantId)) {
                        return;
                    }
                    notifyIncomingMessage(data, true);
                    if (data.ticket_id) notificationSnapshot.set(String(data.ticket_id), 1);
                    loadChats();
                    if (data.ticket_id) void focarAtendimentoRecebidoNoTauri(data.ticket_id);
                } 
                else if (data.event === "whatsapp_chat_assigned") {
                    loadChats();
                    if (activeTicketId === data.ticket_id) {
                        openChat(activeTicketId);
                    }
                }
                else if (data.event === "ticket_resolved") {
                    const resolvedId = data.ticket_id;
                    const c = chatsData.find(x => sameTicket(x.id, resolvedId));
                    if (c) c.status = 'Resolvido';
                    if (sameTicket(resolvedId, activeTicketId)) {
                        clearActiveConversation();
                    }
                    renderChatsList();
                    loadChats();
                }
            } catch(e) {
                console.error("Erro ao interpretar dados do WebSocket:", e);
            }
        };

        ws.onclose = function() {
            wsConnected = false;
            clearInterval(wsHeartbeat);
            clearInterval(wsWatchdog);
            wsHeartbeat = null;
            wsWatchdog = null;
            console.log("Conexão WebSocket fechada. Reconectando em 5 segundos...");
            if (!wsReconnectTimer) {
                wsReconnectTimer = setTimeout(() => {
                    wsReconnectTimer = null;
                    connectWebSocket();
                }, 5000);
            }
        };
    }

    function ensureWebSocketConnection() {
        if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
            connectWebSocket();
        }
    }

    let desktopAgendaMonth = new Date();
    desktopAgendaMonth.setDate(1);
    let desktopAgendaDays = [];
    const desktopToday = new Date();
    let desktopAgendaSelectedDate = `${desktopToday.getFullYear()}-${String(desktopToday.getMonth() + 1).padStart(2, '0')}-${String(desktopToday.getDate()).padStart(2, '0')}`;

    function renderDesktopAgenda(data) {
        desktopAgendaDays = data.days || [];
        document.body.classList.toggle('desktop-agenda-hidden', data.enabled === false);
        const status = document.getElementById('desktop-agenda-status');
        status.textContent = data.enabled ? 'Agenda ativada' : 'Agenda desativada — horários apenas para consulta';
        status.className = data.enabled
            ? 'mb-2 rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2 py-1.5 text-[9px] font-bold text-emerald-200'
            : 'mb-2 rounded-lg border border-amber-400/20 bg-amber-500/10 px-2 py-1.5 text-[9px] font-bold text-amber-200';
        if (!desktopAgendaDays.some((day) => day.date === desktopAgendaSelectedDate)) {
            desktopAgendaSelectedDate = desktopAgendaDays.find((day) => day.available)?.date
                || desktopAgendaDays[0]?.date
                || '';
        }
        document.getElementById('desktop-agenda-month').textContent = new Date(
            data.year, data.month - 1, 1
        ).toLocaleDateString('pt-BR', {month: 'long', year: 'numeric'});

        const firstWeekday = (new Date(data.year, data.month - 1, 1).getDay() + 6) % 7;
        const cells = Array(firstWeekday).fill('<span aria-hidden="true"></span>');
        desktopAgendaDays.forEach((day) => {
            const dayNumber = Number(day.date.slice(-2));
            const selected = day.date === desktopAgendaSelectedDate;
            const available = day.available;
            const busy = day.open && !day.past && !available;
            const stateClass = available
                ? 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                : busy
                    ? 'border-amber-400/20 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                    : 'border-white/5 bg-slate-900/50 text-slate-500 hover:bg-white/10';
            const selectedClass = selected ? ' ring-1 ring-white/70' : '';
            const status = available ? 'com horários livres' : busy ? 'sem horários livres' : 'fechado';
            cells.push(`<button type="button" aria-pressed="${selected}" aria-label="${dayNumber}, ${status}"
                onclick="selectDesktopAgendaDate('${day.date}')"
                class="relative flex aspect-square items-center justify-center rounded-lg border text-[10px] font-bold ${stateClass}${selectedClass}">
                ${dayNumber}${day.appointments && day.appointments.length ? '<i class="absolute bottom-1 h-1 w-1 rounded-full bg-indigo-300"></i>' : ''}
            </button>`);
        });
        document.getElementById('desktop-agenda-calendar').innerHTML = cells.join('');

        renderDesktopAgendaDay();
    }

    function renderDesktopAgendaDay() {
        const day = desktopAgendaDays.find((item) => item.date === desktopAgendaSelectedDate);
        const heading = document.getElementById('desktop-agenda-selected-day');
        const content = document.getElementById('desktop-agenda-day-content');
        if (!day) {
            heading.textContent = 'Nenhum dia disponível';
            content.innerHTML = '';
            return;
        }

        heading.textContent = new Date(`${day.date}T12:00:00`).toLocaleDateString('pt-BR', {
            weekday: 'long', day: 'numeric', month: 'long'
        });
        const appointments = Array.isArray(day.appointments) ? day.appointments : [];
        const slots = Array.isArray(day.slots) ? day.slots : [];
        const status = day.available
            ? '<p class="text-emerald-300">Horários livres</p>'
            : day.open && !day.past
                ? '<p class="text-amber-300">Sem horários livres</p>'
                : '<p class="text-slate-500">Fora do expediente</p>';
        const slotList = slots.length
            ? `<div class="flex flex-wrap gap-1">${slots.map((slot) => `<span class="rounded-md bg-emerald-500/10 px-1.5 py-1 font-bold text-emerald-200">${escapeHtml(slot)}</span>`).join('')}</div>`
            : '';
        const appointmentList = appointments.length
            ? `<div class="space-y-1">${appointments.map((item) => `<p class="truncate rounded-md bg-indigo-500/10 px-2 py-1 text-slate-300"><strong class="text-indigo-200">${escapeHtml(item.time)}</strong> · ${escapeHtml(item.nome_cliente)} — ${escapeHtml(item.titulo)}</p>`).join('')}</div>`
            : '<p class="text-slate-600">Nenhum atendimento marcado.</p>';
        content.innerHTML = `${status}${slotList}<div class="border-t border-white/5 pt-2"><p class="mb-1 font-black uppercase tracking-wide text-slate-500">Marcados</p>${appointmentList}</div>`;
    }

    function selectDesktopAgendaDate(date) {
        desktopAgendaSelectedDate = date;
        const data = {
            year: desktopAgendaMonth.getFullYear(),
            month: desktopAgendaMonth.getMonth() + 1,
            days: desktopAgendaDays
        };
        renderDesktopAgenda(data);
    }

    function focusDesktopAgendaAppointment(dateTimeText) {
        const value = String(dateTimeText || '');
        const match = value.match(/(\d{2})\/(\d{2})(?:\/(\d{4}))?/);
        if (!match) return;
        const year = Number(match[3] || new Date().getFullYear());
        const month = Number(match[2]) - 1;
        const day = Number(match[1]);
        desktopAgendaMonth = new Date(year, month, 1);
        desktopAgendaSelectedDate = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        loadDesktopAgenda().catch(() => {});
    }

    async function loadDesktopAgenda() {
        if (!document.body.classList.contains('desktop-focus')) return;
        const error = document.getElementById('desktop-agenda-error');
        error.classList.add('hidden');
        const year = desktopAgendaMonth.getFullYear();
        const month = desktopAgendaMonth.getMonth() + 1;
        const response = await fetch(`/api/atendimento/agenda/calendar?year=${year}&month=${month}`, {
            credentials: 'include'
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail || 'Não foi possível carregar a agenda.');
        renderDesktopAgenda(data);
    }

    function showDesktopAgendaError(message) {
        const error = document.getElementById('desktop-agenda-error');
        error.textContent = message;
        error.classList.remove('hidden');
    }

    function changeDesktopAgendaMonth(amount) {
        desktopAgendaMonth.setMonth(desktopAgendaMonth.getMonth() + amount);
        desktopAgendaSelectedDate = '';
        loadDesktopAgenda().catch((error) => showDesktopAgendaError(error.message));
    }

    // Inicialização
    document.addEventListener('DOMContentLoaded', () => {
        if (document.body.classList.contains('desktop-focus')) {
            loadDesktopAgenda().catch((error) => showDesktopAgendaError(error.message));
            setInterval(() => loadDesktopAgenda().catch((error) => showDesktopAgendaError(error.message)), 60000);
            document.addEventListener('visibilitychange', () => {
                if (!document.hidden) loadDesktopAgenda().catch((error) => showDesktopAgendaError(error.message));
            });
        }
        if (!activeTicketId) clearActiveConversation();
        document.getElementById('chat-timeline')?.addEventListener('scroll', (event) => {
            fecharMenusMensagem();
            updateLatestMessageButton();
            if (event.currentTarget.scrollTop <= 80) loadOlderMessages();
        }, {passive: true});
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                stopTitleBlink();
                loadChats();
                ensureWebSocketConnection();
            }
        });
        window.addEventListener('online', () => {
            ensureWebSocketConnection();
            loadChats();
        });
        // Para o piscar ao clicar na janela
        document.addEventListener('click', stopTitleBlink, { capture: true, passive: true });
        window.addEventListener('focus', stopTitleBlink);
        document.addEventListener('click', () => {
            try {
                audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
                if (audioContext.state === 'suspended') audioContext.resume();
            } catch (_) {}
            if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
        }, {once: true});

        // Solicita permissão de notificação assim que a página carrega
        function notificationsWereConfigured() {
            try {
                if (localStorage.getItem('central_atendimento_native_notifications') === '1') return true;
            } catch (_) {}
            return document.cookie.split(';').some(item => item.trim().startsWith('central_atendimento_native_notifications=1'));
        }

        function rememberNotificationPermission() {
            try { localStorage.setItem('central_atendimento_native_notifications', '1'); } catch (_) {}
            document.cookie = 'central_atendimento_native_notifications=1; Max-Age=31536000; Path=/; SameSite=Lax';
        }

        async function pedirPermissaoNotificacao() {
            if (isDesktopApp) {
                const banner = document.getElementById('notif-permission-banner');
                const nativeNotifications = window.__TAURI__?.notification;
                try {
                    if (nativeNotifications?.isPermissionGranted) {
                        const granted = await nativeNotifications.isPermissionGranted();
                        if (granted) {
                            rememberNotificationPermission();
                            banner?.classList.add('hidden');
                        } else {
                            if (!notificationsWereConfigured()) banner?.classList.remove('hidden');
                        }
                    } else {
                        // Algumas versões do Tauri não expõem a consulta do
                        // plugin no WebView remoto. Nesse caso, respeitamos
                        // a autorização persistida para não pedir toda vez.
                        let nativeEnabled = false;
                        try { nativeEnabled = localStorage.getItem('central_atendimento_native_notifications') === '1'; } catch (_) {}
                        if (!notificationsWereConfigured()) banner?.classList.remove('hidden');
                    }
                } catch (_) {
                    if (!notificationsWereConfigured()) banner?.classList.remove('hidden');
                }
                return;
            }
            if (!('Notification' in window)) return;
            if (Notification.permission === 'granted') {
                document.getElementById('notif-permission-banner')?.remove();
                return;
            }
            if (Notification.permission === 'default') {
                // Mostra o banner visível
                const banner = document.getElementById('notif-permission-banner');
                if (banner) banner.classList.remove('hidden');
            }
        }
        // Chama logo ao abrir
        setTimeout(pedirPermissaoNotificacao, 1500);

        document.getElementById('btn-allow-notif')?.addEventListener('click', () => {
            const nativeTauri = !!(window.__TAURI_INTERNALS__ || window.__TAURI__);
            if (nativeTauri) {
                const tauri = window.__TAURI__ || {};
                const nativeNotifications = tauri.notification;
                const invoke = window.__TAURI_INTERNALS__?.invoke || tauri.core?.invoke;
                const enableNativeNotifications = async () => {
                    // API oficial do plugin Tauri. Ela funciona melhor no instalador
                    // do Windows do que chamar somente o comando Rust personalizado.
                    if (nativeNotifications?.isPermissionGranted && nativeNotifications?.requestPermission && nativeNotifications?.sendNotification) {
                        let granted = await nativeNotifications.isPermissionGranted();
                        if (!granted) {
                            granted = (await nativeNotifications.requestPermission()) === 'granted';
                        }
                        if (!granted) throw new Error('Permissão de notificação negada');
                        nativeNotifications.sendNotification({
                            title: 'Central de Atendimento',
                            body: 'Notificações do Windows ativadas.'
                        });
                        return;
                    }
                    if (typeof invoke !== 'function') throw new Error('API Tauri indisponível');
                    await invoke('request_native_notification_permission');
                    await invoke('trigger_message_alert', { sender: 'Teste', preview: 'Notificações do Windows ativadas.' });
                };
                if (nativeNotifications || typeof invoke === 'function') {
                    enableNativeNotifications()
                        .then(() => {
                            rememberNotificationPermission();
                            document.getElementById('notif-permission-banner')?.remove();
                            mostrarToast('✅ Notificações do Windows ativadas!');
                        })
                        .catch(() => {
                            const banner = document.getElementById('notif-permission-banner');
                            if (banner) banner.innerHTML = `<span class="text-rose-300 text-xs font-bold">⚠️ Não foi possível ativar. Verifique as notificações do Windows.</span>`;
                        });
                    return;
                }
            }
            Notification.requestPermission().then(result => {
                const banner = document.getElementById('notif-permission-banner');
                if (result === 'granted') {
                    banner?.remove();
                    mostrarToast('✅ Notificações ativadas com sucesso!');
                } else {
                    if (banner) banner.innerHTML = `<span class="text-rose-300 text-xs font-bold">⚠️ Permissão negada. Ative nas configurações do navegador/Windows.</span>`;
                }
            });
        });
        loadChats().then(() => {
            const params = new URLSearchParams(window.location.search);
            const queueFromUrl = params.get('queue');
            if (['aguardando', 'atendendo', 'grupos', 'resolvidos'].includes(queueFromUrl)) {
                changeQueueTab(queueFromUrl);
            }
            const ticketFromUrl = Number(params.get('ticket'));
            if (ticketFromUrl) openChat(ticketFromUrl);
        });
        // Recupera a tela caso uma resposta antiga do túnel deixe o carregamento preso.
        setTimeout(() => {
            const list = document.getElementById('chats-list');
            if (list?.textContent.includes('Buscando conversas')) {
                chatsLoading = false;
                loadChats();
            }
        }, 8000);
        loadChatBackground();
        loadAtendimentoOperators();
        connectWebSocket();
        document.getElementById('msg-input')?.addEventListener('input', () => {
            clearTimeout(typingNotifyTimer);
            typingNotifyTimer = setTimeout(notifyTyping, 350);
        });

        // Polling de fallback apenas quando WebSocket nÃ£o estÃ¡ conectado
        fallbackPollTimer = setInterval(() => {
            if (!wsConnected) {
                pollTyping();
                pollActiveMessages();
                loadChats();
            }
        }, 7000);

        // Atualizacao periodica de conversas (mais espaçada para evitar lentidao no Tauri)
        chatsRefreshTimer = setInterval(() => {
            const isDesktop = isTauriDesktopApp() || isDesktopApp;
            if ((!document.hidden || isDesktop) && !chatsLoading) {
                loadChats();
                if (!wsConnected) pollActiveMessages();
            }
        }, 12000);
        activeMessagesRefreshTimer = setInterval(() => {
            const isDesktop = isTauriDesktopApp() || isDesktopApp;
            if (activeTicketId && (!document.hidden || isDesktop)) pollActiveMessages();
        }, 5000);
    });

    // --- Painel de Contato ---
    async function loadContactPanel(ticketId) {
        try {
            const res = await fetch(`/api/whatsapp/contact?ticket_id=${ticketId}`);
            if (!res.ok) return;
            const data = await res.json();

            setAvatar('contact-avatar', data.usuario || 'WA', data.profile_picture);
            setAvatar('chat-header-avatar', data.usuario || 'WA', data.profile_picture);
            document.getElementById('contact-name').innerText = data.usuario || '--';
            document.getElementById('contact-phone').innerText = formatDisplayPhone(data.phone);
            document.getElementById('contact-instance').innerText = data.instance || '--';
            document.getElementById('contact-status').innerText = data.status || '--';
            document.getElementById('contact-assigned').innerText = data.assigned_user || '---';
            document.getElementById('contact-note').value = data.nota_interna || '';
            const internalStatus = document.getElementById('contact-internal-status');
            if (internalStatus) {
                internalStatus.value = data.status_interno || 'Normal';
                internalStatus.dataset.lastValue = data.status_interno || 'Normal';
                internalStatus.disabled = false;
            }
            updateContactPresence(!!chatsData.find(chat => chat.id === Number(ticketId))?.connected);
            const statusAlert = document.getElementById('contact-status-alert');
            if (statusAlert && data.status_interno && data.status_interno !== 'Normal') {
                statusAlert.textContent = `Aviso: cliente marcado como ${data.status_interno}`;
                statusAlert.classList.remove('hidden');
            } else {
                statusAlert?.classList.add('hidden');
            }

            const history = document.getElementById('contact-history');
            if (history) {
                const tickets = data.previous_tickets || [];
                history.innerHTML = tickets.length
                    ? tickets.map(ticket => `
                        <div class="flex items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-3 py-2">
                            <div class="min-w-0"><div class="truncate text-[10px] font-bold text-slate-200">#${ticket.id} · ${ticket.titulo || 'Atendimento'}</div><div class="text-[9px] text-slate-500">${ticket.data_abertura}</div></div>
                            <span class="shrink-0 rounded-full px-2 py-1 text-[8px] font-black uppercase ${ticket.status === 'Resolvido' ? 'bg-emerald-500/10 text-emerald-300' : 'bg-amber-500/10 text-amber-300'}">${ticket.status}</span>
                        </div>`).join('')
                    : '<div class="py-3 text-center text-[10px] text-slate-500">Nenhum atendimento anterior</div>';
            }
        } catch(e) {
            console.warn('Erro ao carregar painel de contato', e);
        }
    }

    function updateContactPresence(online) {
        const badge = document.getElementById('contact-presence');
        const dot = document.getElementById('contact-presence-dot');
        const text = document.getElementById('contact-presence-text');
        if (!badge || !dot || !text) return;
        text.textContent = online ? 'Online' : 'Offline';
        dot.className = `h-1.5 w-1.5 rounded-full ${online ? 'bg-emerald-400' : 'bg-slate-500'}`;
        badge.className = `mt-1 inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[9px] font-black uppercase tracking-wide ${online ? 'bg-emerald-400/10 text-emerald-300' : 'bg-slate-800/70 text-slate-400'}`;
    }

    async function saveContactInternalStatus(status) {
        if (!activeTicketId) return;
        const selectElem = document.getElementById('contact-internal-status');
        const previousStatus = selectElem ? (selectElem.dataset.lastValue || 'Normal') : 'Normal';
        
        try {
            const res = await fetch('/api/whatsapp/contact/status', {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ ticket_id: activeTicketId, status })
            });
            if (!res.ok) throw new Error('status');
            
            if (selectElem) selectElem.dataset.lastValue = status;
            
            const statusAlert = document.getElementById('contact-status-alert');
            if (statusAlert && status !== 'Normal') {
                statusAlert.textContent = `Aviso: cliente marcado como ${status}`;
                statusAlert.classList.remove('hidden');
            } else {
                statusAlert?.classList.add('hidden');
            }
            mostrarToast('Status interno atualizado');
        } catch (e) {
            if (selectElem) selectElem.value = previousStatus;
            mostrarToast('Não foi possível salvar o status interno');
        }
    }

    function openInternalNote() {
        const modal = document.getElementById('internal-note-modal');
        if (!activeTicketId) {
            mostrarToast('Selecione uma conversa antes de abrir a nota.');
            return;
        }
        const chat = chatsData.find(c => c.id === activeTicketId);
        const context = document.getElementById('internal-note-context');
        if (context) context.textContent = chat ? `Nota privada de ${chat.usuario}` : 'Nota privada do atendimento selecionado.';
        modal?.classList.remove('hidden');
        modal?.classList.add('flex');
        document.getElementById('contact-note')?.focus();
    }

    function openContactHistory() {
        if (!activeTicketId) {
            mostrarToast('Selecione uma conversa para consultar o histórico.');
            return;
        }
        const details = document.getElementById('contact-history-details');
        if (details) {
            details.open = true;
            details.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }

    window.addEventListener('open-resolved-history', function() {
        if (typeof changeQueueTab === 'function') changeQueueTab('resolvidos');
    });

    function closeInternalNote() {
        const modal = document.getElementById('internal-note-modal');
        modal?.classList.add('hidden');
        modal?.classList.remove('flex');
    }

    window.addEventListener('open-internal-note', openInternalNote);

    async function saveContactNote() {
        if (!activeTicketId) return mostrarToast('Selecione um chamado antes.');
        const note = document.getElementById('contact-note').value || '';
        try {
            const res = await fetch('/api/whatsapp/contact/note', {
                method: 'POST', headers: {'Content-Type':'application/json'},
                body: JSON.stringify({ ticket_id: activeTicketId, note })
            });
            if (res.ok) {
                mostrarToast('Nota interna salva');
                closeInternalNote();
            } else {
                mostrarToast('Falha ao salvar nota');
            }
        } catch(e) {
            mostrarToast('Erro de rede ao salvar nota');
        }
    }

    function copyPhone() {
        const phone = document.getElementById('contact-phone').innerText.replace(/\D/g,'');
        navigator.clipboard?.writeText(phone).then(()=> mostrarToast('Telefone copiado'))
    }

    function toggleMobileDrawer(drawer) {
        const sidebar = document.querySelector('.col-sidebar');
        const actions = document.querySelector('.col-actions');
        const backdrop = document.getElementById('mobile-drawer-backdrop');
        closeMobileDrawers();
        const target = drawer === 'queue' ? sidebar : actions;
        target?.classList.add('active-mobile');
        backdrop?.classList.remove('hidden');
        backdrop?.classList.add('active-mobile');
    }

    function toggleDesktopDetails() {
        if (!document.body.classList.contains('desktop-focus')) return;
        document.body.classList.toggle('desktop-details-open');
    }

    function closeDetailsPanel() {
        document.body.classList.remove('desktop-details-open');
        document.querySelector('.col-actions')?.classList.remove('active-mobile');
        document.getElementById('mobile-drawer-backdrop')?.classList.add('hidden');
        document.getElementById('mobile-drawer-backdrop')?.classList.remove('active-mobile');
    }

    function closeMobileDrawers() {
        document.querySelector('.col-sidebar')?.classList.remove('active-mobile');
        document.querySelector('.col-actions')?.classList.remove('active-mobile');
        const backdrop = document.getElementById('mobile-drawer-backdrop');
        backdrop?.classList.add('hidden');
        backdrop?.classList.remove('active-mobile');
    }

    async function openTauriStatusModal() {
        const modal = document.getElementById('tauriStatusModal');
        if (!modal) return;
        modal.classList.remove('hidden'); modal.classList.add('flex');
        const res = await fetch('/api/status-empresa');
        const statuses = await res.json();
        document.getElementById('tauri-status-list').innerHTML = statuses.map(item => `<div class="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2"><span class="truncate text-xs text-white">${item.titulo}</span><button type="button" onclick="removeTauriStatus(${item.id})" class="text-[9px] font-black uppercase text-rose-400">Remover</button></div>`).join('') || '<span class="text-xs text-slate-500">Nenhum Status ativo.</span>';
    }
    function closeTauriStatusModal() { const modal = document.getElementById('tauriStatusModal'); modal?.classList.add('hidden'); modal?.classList.remove('flex'); }
    async function saveTauriStatus() {
        const form = new FormData();
        form.append('titulo', document.getElementById('tauri-status-title').value || 'Status da empresa');
        form.append('mensagem', document.getElementById('tauri-status-message').value || '');
        const file = document.getElementById('tauri-status-media').files[0];
        if (file) form.append('media', file);
        const res = await fetch('/api/status-empresa', { method: 'POST', body: form });
        if (!res.ok) { const data = await res.json().catch(() => ({})); mostrarToast(data.detail || 'Não foi possível publicar o Status.'); return; }
        document.getElementById('tauri-status-title').value = ''; document.getElementById('tauri-status-message').value = ''; document.getElementById('tauri-status-media').value = '';
        const result = await res.json().catch(() => ({}));
        mostrarToast(result.whatsapp?.ok === false
            ? 'Status interno publicado, mas não foi enviado ao WhatsApp: ' + (result.whatsapp.detail || 'verifique a conexão.')
            : 'Status publicado no portal e no WhatsApp por 24 horas.');
        openTauriStatusModal();
    }
    async function removeTauriStatus(id) {
        const res = await fetch('/api/status-empresa/' + id, { method: 'DELETE' });
        if (res.ok) openTauriStatusModal();
    }

    async function carregarEmpresasAtendimento() {
        const selector = document.getElementById('atendimento-empresa-selector');
        const select = document.getElementById('atendimento-empresa-select');
        if (!selector || !select) return;
        const response = await fetch('/api/atendimento/tenants/context');
        if (!response.ok) return;
        const context = await response.json();
        if (context.companies.length <= 1) {
            if (context.companies.length === 1 && !context.selected) {
                await fetch('/api/atendimento/tenants/context/select/' + context.companies[0].id, { method: 'POST' });
            }
            return;
        }
        select.innerHTML = context.companies.map(company => `<option value="${company.id}" ${company.id === context.selected ? 'selected' : ''}>${company.nome}</option>`).join('');
        selector.classList.remove('hidden');
    }
    async function selecionarEmpresaAtendimento() {
        const select = document.getElementById('atendimento-empresa-select');
        if (!select?.value) return;
        const response = await fetch('/api/atendimento/tenants/context/select/' + select.value, { method: 'POST' });
        if (response.ok) window.location.reload();
    }
    carregarEmpresasAtendimento();

;
