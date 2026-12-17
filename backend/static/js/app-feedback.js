(() => {
    let toastContainer;
    let confirmDialog;
    let loadingOverlay;
    let confirmQueue = Promise.resolve();

    const styles = `
        .app-feedback-toasts {
            position: fixed;
            top: 4.85rem;
            left: 50%;
            transform: translateX(-50%);
            z-index: 10050;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: .75rem;
            width: min(30rem, calc(100vw - 1.5rem));
            pointer-events: none;
        }
        .app-feedback-toast {
            position: relative;
            overflow: hidden;
            display: flex;
            align-items: flex-start;
            gap: .85rem;
            width: 100%;
            padding: .95rem 1rem 1.05rem;
            border: 1px solid rgba(52,211,153,.45);
            border-radius: 1rem;
            background: rgba(15,23,42,.96);
            backdrop-filter: blur(16px);
            -webkit-backdrop-filter: blur(16px);
            color: #e2e8f0;
            box-shadow: 0 22px 50px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.04);
            font: 500 .875rem/1.45 Inter, sans-serif;
            opacity: 0;
            transform: translateY(-14px) scale(.97);
            transition: opacity .26s cubic-bezier(.16,1,.3,1), transform .26s cubic-bezier(.16,1,.3,1);
            pointer-events: auto;
            cursor: pointer;
        }
        .app-feedback-toast.is-visible { opacity: 1; transform: translateY(0) scale(1); }
        .app-feedback-toast.is-success { border-color: rgba(52,211,153,.5); box-shadow: 0 22px 50px rgba(16,185,129,.22); }
        .app-feedback-toast.is-info { border-color: rgba(56,189,248,.5); box-shadow: 0 22px 50px rgba(56,189,248,.22); }
        .app-feedback-toast.is-warning { border-color: rgba(251,191,36,.5); box-shadow: 0 22px 50px rgba(245,158,11,.22); }
        .app-feedback-toast.is-error { border-color: rgba(244,63,94,.55); box-shadow: 0 22px 50px rgba(244,63,94,.24); }

        .app-feedback-toast-icon {
            flex: 0 0 auto;
            display: flex;
            align-items: center;
            justify-content: center;
            width: 2.35rem;
            height: 2.35rem;
            border-radius: .78rem;
            font: 900 1rem/1 Inter, sans-serif;
        }
        .is-success .app-feedback-toast-icon { background: #10b981; color: #022c22; }
        .is-info .app-feedback-toast-icon { background: #38bdf8; color: #082f49; }
        .is-warning .app-feedback-toast-icon { background: #fbbf24; color: #451a03; }
        .is-error .app-feedback-toast-icon { background: #f43f5e; color: #fff; }

        .app-feedback-toast-body { flex: 1; min-width: 0; }
        .app-feedback-toast-title {
            margin: 0 0 .15rem;
            font: 800 .72rem/1.25 Inter, sans-serif;
            text-transform: uppercase;
            letter-spacing: .09em;
        }
        .is-success .app-feedback-toast-title { color: #6ee7b7; }
        .is-info .app-feedback-toast-title { color: #7dd3fc; }
        .is-warning .app-feedback-toast-title { color: #fcd34d; }
        .is-error .app-feedback-toast-title { color: #fda4af; }

        .app-feedback-toast-message {
            margin: 0;
            color: #f1f5f9;
            font: 600 .8125rem/1.45 Inter, sans-serif;
            overflow-wrap: anywhere;
        }
        .app-feedback-toast-close {
            flex: 0 0 auto;
            border: 0;
            padding: .15rem .3rem;
            border-radius: .45rem;
            background: transparent;
            color: #94a3b8;
            font: 700 1rem/1 Inter, sans-serif;
            cursor: pointer;
            transition: color .15s ease, background-color .15s ease;
        }
        .app-feedback-toast-close:hover { color: #fff; background: rgba(255,255,255,.08); }

        .app-feedback-toast-progress {
            position: absolute;
            left: 0;
            bottom: 0;
            height: 3px;
            width: 100%;
            transform-origin: left center;
            transition: transform linear;
        }
        .is-success .app-feedback-toast-progress { background: linear-gradient(90deg, #10b981, #34d399); }
        .is-info .app-feedback-toast-progress { background: linear-gradient(90deg, #0ea5e9, #38bdf8); }
        .is-warning .app-feedback-toast-progress { background: linear-gradient(90deg, #f59e0b, #fbbf24); }
        .is-error .app-feedback-toast-progress { background: linear-gradient(90deg, #e11d48, #fb7185); }

        .app-loading-overlay {
            position: fixed;
            inset: 0;
            z-index: 10060;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 1rem;
            background: rgba(2,6,23,.72);
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
            opacity: 0;
            transition: opacity .2s ease;
        }
        .app-loading-overlay.is-visible { opacity: 1; }
        .app-loading-card {
            width: min(26rem, calc(100vw - 2rem));
            padding: 1.5rem;
            border: 1px solid rgba(56,189,248,.35);
            border-radius: 1.25rem;
            background: rgba(15,23,42,.98);
            color: #f8fafc;
            box-shadow: 0 28px 80px rgba(0,0,0,.6), 0 0 0 1px rgba(255,255,255,.04);
            text-align: center;
            transform: scale(.96);
            transition: transform .22s cubic-bezier(.16,1,.3,1);
        }
        .app-loading-overlay.is-visible .app-loading-card { transform: scale(1); }
        .app-loading-spinner {
            width: 3rem;
            height: 3rem;
            margin: 0 auto .95rem;
            border-radius: 9999px;
            border: 3px solid rgba(56,189,248,.2);
            border-top-color: #38bdf8;
            border-right-color: #34d399;
            animation: appSpin .8s linear infinite;
        }
        .app-loading-badge {
            display: inline-block;
            margin-bottom: .35rem;
            font: 800 .65rem/1 Inter, sans-serif;
            text-transform: uppercase;
            letter-spacing: .16em;
            color: #38bdf8;
        }
        .app-loading-title {
            margin: 0;
            font: 800 1.05rem/1.35 Inter, sans-serif;
            color: #fff;
        }
        .app-loading-message {
            margin: .45rem 0 0;
            font: 500 .825rem/1.5 Inter, sans-serif;
            color: #94a3b8;
        }
        .app-loading-bar {
            position: relative;
            overflow: hidden;
            height: 4px;
            margin-top: 1.15rem;
            border-radius: 9999px;
            background: rgba(148,163,184,.18);
        }
        .app-loading-bar::after {
            content: '';
            position: absolute;
            inset: 0 auto 0 0;
            width: 42%;
            border-radius: 9999px;
            background: linear-gradient(90deg, #38bdf8, #34d399);
            animation: appBarSlide 1.3s ease-in-out infinite;
        }
        @keyframes appSpin { to { transform: rotate(360deg); } }
        @keyframes appBarSlide {
            0% { transform: translateX(-110%); }
            100% { transform: translateX(260%); }
        }

        .app-confirm-dialog { width: min(29rem, calc(100vw - 2rem)); max-width: none; padding: 0; border: 1px solid rgba(148,163,184,.24); border-radius: 1.15rem; background: #0f172a; color: #f8fafc; box-shadow: 0 28px 80px rgba(0,0,0,.55); }
        .app-confirm-dialog::backdrop { background: rgba(2,6,23,.72); backdrop-filter: blur(5px); }
        .app-confirm-content { padding: 1.4rem; }
        .app-confirm-title { margin: 0; color: #f8fafc; font: 800 1rem/1.35 Inter, sans-serif; }
        .app-confirm-message { margin: .55rem 0 0; color: #cbd5e1; font: 500 .875rem/1.55 Inter, sans-serif; overflow-wrap: anywhere; white-space: pre-wrap; }
        .app-confirm-actions { display: flex; justify-content: flex-end; gap: .6rem; padding: 0 1.4rem 1.3rem; }
        .app-confirm-button { min-height: 2.5rem; border: 1px solid rgba(148,163,184,.22); border-radius: .7rem; padding: .55rem .95rem; font: 750 .8rem/1 Inter, sans-serif; cursor: pointer; }
        .app-confirm-cancel { background: rgba(255,255,255,.06); color: #cbd5e1; }
        .app-confirm-cancel:hover { background: rgba(255,255,255,.12); }
        .app-confirm-accept { border-color: transparent; background: #0f9f6e; color: white; }
        .app-confirm-accept:hover { background: #059669; }
        .app-confirm-accept.is-danger { background: #e11d48; }
        .app-confirm-accept.is-danger:hover { background: #be123c; }

        html.light-mode .app-feedback-toast { border-color: #cbd5e1; background: rgba(255,255,255,.98); color: #0f172a; box-shadow: 0 18px 45px rgba(15,23,42,.16); }
        html.light-mode .app-feedback-toast-message { color: #1e293b; }
        html.light-mode .app-feedback-toast-close { color: #64748b; }
        html.light-mode .app-feedback-toast-close:hover { color: #0f172a; background: rgba(15,23,42,.06); }
        html.light-mode .is-success .app-feedback-toast-title { color: #047857; }
        html.light-mode .is-info .app-feedback-toast-title { color: #0369a1; }
        html.light-mode .is-warning .app-feedback-toast-title { color: #b45309; }
        html.light-mode .is-error .app-feedback-toast-title { color: #be123c; }
        html.light-mode .app-loading-card { background: #fff; border-color: #cbd5e1; color: #0f172a; }
        html.light-mode .app-loading-title { color: #0f172a; }
        html.light-mode .app-loading-message { color: #475569; }
        html.light-mode .app-confirm-dialog { border-color: #cbd5e1; background: #fff; color: #0f172a; }
        html.light-mode .app-confirm-title { color: #0f172a; }
        html.light-mode .app-confirm-message { color: #475569; }
        html.light-mode .app-confirm-cancel { border-color: #cbd5e1; background: #f1f5f9; color: #334155; }
        @media (max-width: 480px) { .app-feedback-toasts { top: 4.35rem; width: calc(100vw - 1.25rem); } }
    `;

    function ensureStyles() {
        if (document.getElementById('app-feedback-styles')) return;
        const style = document.createElement('style');
        style.id = 'app-feedback-styles';
        style.textContent = styles;
        document.head.appendChild(style);
    }

    function getToastContainer() {
        if (toastContainer?.isConnected) return toastContainer;
        toastContainer = document.createElement('div');
        toastContainer.className = 'app-feedback-toasts';
        toastContainer.setAttribute('aria-live', 'polite');
        toastContainer.setAttribute('aria-relevant', 'additions');
        document.body.appendChild(toastContainer);
        return toastContainer;
    }

    const TOAST_ICONS = {
        success: '✓',
        info: 'ℹ',
        warning: '!',
        error: '✕',
    };

    const TOAST_TITLES = {
        success: 'Concluído',
        info: 'Aviso',
        warning: 'Atenção',
        error: 'Atenção',
    };

    function showPopup(messageOrOptions, typeArg, durationArg) {
        ensureStyles();
        const opts = (typeof messageOrOptions === 'object' && messageOrOptions !== null)
            ? messageOrOptions
            : { message: messageOrOptions, type: typeArg, duration: durationArg };

        const tipo = TOAST_ICONS[opts.type] ? opts.type : 'info';
        const duracao = typeof opts.duration === 'number' ? opts.duration : 4500;
        const titulo = opts.title || TOAST_TITLES[tipo];

        const toast = document.createElement('div');
        toast.className = `app-feedback-toast is-${tipo}`;
        toast.setAttribute('role', tipo === 'error' ? 'alert' : 'status');

        const icon = document.createElement('div');
        icon.className = 'app-feedback-toast-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = TOAST_ICONS[tipo];

        const body = document.createElement('div');
        body.className = 'app-feedback-toast-body';

        if (titulo) {
            const titleEl = document.createElement('h5');
            titleEl.className = 'app-feedback-toast-title';
            titleEl.textContent = String(titulo);
            body.appendChild(titleEl);
        }

        const textEl = document.createElement('p');
        textEl.className = 'app-feedback-toast-message';
        textEl.textContent = String(opts.message ?? '');
        body.appendChild(textEl);

        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'app-feedback-toast-close';
        close.setAttribute('aria-label', 'Fechar notificação');
        close.textContent = '×';

        const progress = document.createElement('div');
        progress.className = 'app-feedback-toast-progress';

        let timerId = null;
        let dismissed = false;
        const dismiss = () => {
            if (dismissed) return;
            dismissed = true;
            if (timerId) clearTimeout(timerId);
            toast.classList.remove('is-visible');
            setTimeout(() => toast.remove(), 260);
        };

        close.addEventListener('click', (event) => {
            event.stopPropagation();
            dismiss();
        });
        toast.addEventListener('click', dismiss);

        toast.append(icon, body, close);
        if (duracao > 0) {
            toast.appendChild(progress);
        }

        getToastContainer().appendChild(toast);
        requestAnimationFrame(() => {
            toast.classList.add('is-visible');
            if (duracao > 0) {
                progress.style.transitionDuration = `${duracao}ms`;
                requestAnimationFrame(() => {
                    progress.style.transform = 'scaleX(0)';
                });
            }
        });

        if (duracao > 0) {
            let remaining = duracao;
            let startedAt = Date.now();
            const scheduleDismiss = (ms) => {
                clearTimeout(timerId);
                startedAt = Date.now();
                timerId = setTimeout(dismiss, ms);
            };
            scheduleDismiss(remaining);

            toast.addEventListener('mouseenter', () => {
                clearTimeout(timerId);
                remaining = Math.max(400, remaining - (Date.now() - startedAt));
                const pct = Math.max(0, Math.min(1, remaining / duracao));
                progress.style.transitionDuration = '0ms';
                progress.style.transform = `scaleX(${pct})`;
            });
            toast.addEventListener('mouseleave', () => {
                if (dismissed) return;
                progress.style.transitionDuration = `${remaining}ms`;
                requestAnimationFrame(() => {
                    progress.style.transform = 'scaleX(0)';
                });
                scheduleDismiss(remaining);
            });
        }
        return toast;
    }

    function showLoading(options = {}) {
        ensureStyles();
        hideLoading();
        const opts = typeof options === 'string' ? { title: options } : (options || {});
        loadingOverlay = document.createElement('div');
        loadingOverlay.className = 'app-loading-overlay';
        loadingOverlay.setAttribute('role', 'status');
        loadingOverlay.setAttribute('aria-live', 'assertive');

        const card = document.createElement('div');
        card.className = 'app-loading-card';

        const spinner = document.createElement('div');
        spinner.className = 'app-loading-spinner';
        spinner.setAttribute('aria-hidden', 'true');

        const badge = document.createElement('span');
        badge.className = 'app-loading-badge';
        badge.textContent = opts.badge || 'Em andamento';

        const title = document.createElement('h3');
        title.className = 'app-loading-title';
        title.textContent = opts.title || 'Processando...';

        const message = document.createElement('p');
        message.className = 'app-loading-message';
        message.textContent = opts.message || 'Aguarde alguns instantes enquanto concluímos sua solicitação.';

        const bar = document.createElement('div');
        bar.className = 'app-loading-bar';

        card.append(spinner, badge, title, message, bar);
        loadingOverlay.appendChild(card);
        document.body.appendChild(loadingOverlay);
        requestAnimationFrame(() => loadingOverlay?.classList.add('is-visible'));
    }

    function hideLoading() {
        if (!loadingOverlay) return;
        const current = loadingOverlay;
        loadingOverlay = null;
        current.remove();
    }

    function getConfirmDialog() {
        if (confirmDialog?.isConnected) return confirmDialog;
        confirmDialog = document.createElement('dialog');
        confirmDialog.className = 'app-confirm-dialog';
        confirmDialog.setAttribute('aria-labelledby', 'app-confirm-title');
        confirmDialog.setAttribute('aria-describedby', 'app-confirm-message');
        confirmDialog.innerHTML = `
            <div class="app-confirm-content">
                <h2 id="app-confirm-title" class="app-confirm-title"></h2>
                <p id="app-confirm-message" class="app-confirm-message"></p>
            </div>
            <div class="app-confirm-actions">
                <button type="button" class="app-confirm-button app-confirm-cancel">Cancelar</button>
                <button type="button" class="app-confirm-button app-confirm-accept">Confirmar</button>
            </div>`;
        document.body.appendChild(confirmDialog);
        return confirmDialog;
    }

    function showConfirm(message, options = {}) {
        const open = () => new Promise(resolve => {
            ensureStyles();
            const dialog = getConfirmDialog();
            const title = dialog.querySelector('.app-confirm-title');
            const body = dialog.querySelector('.app-confirm-message');
            const cancel = dialog.querySelector('.app-confirm-cancel');
            const accept = dialog.querySelector('.app-confirm-accept');
            title.textContent = options.title || 'Confirmar ação';
            body.textContent = String(message ?? '');
            cancel.textContent = options.cancelText || 'Cancelar';
            accept.textContent = options.confirmText || 'Confirmar';
            accept.classList.toggle('is-danger', Boolean(options.danger));

            let settled = false;
            const finish = value => {
                if (settled) return;
                settled = true;
                if (dialog.open) dialog.close();
                resolve(value);
            };
            cancel.onclick = () => finish(false);
            accept.onclick = () => finish(true);
            dialog.oncancel = event => {
                event.preventDefault();
                finish(false);
            };
            dialog.showModal();
            cancel.focus();
        });

        const pending = confirmQueue.then(open, open);
        confirmQueue = pending.then(() => undefined, () => undefined);
        return pending;
    }

    window.addEventListener('submit', (event) => {
        if (event.defaultPrevented) return;
        const form = event.target;
        if (!(form instanceof HTMLFormElement)) return;
        const progressTitle = form.dataset.progressTitle;
        if (!progressTitle) return;
        showLoading({
            title: progressTitle,
            message: form.dataset.progressMessage || 'Aguarde alguns instantes enquanto concluímos sua solicitação.',
        });
    });

    window.addEventListener('pageshow', () => {
        hideLoading();
    });

    window.appConfirm = showConfirm;
    window.appConfirmForm = (event, message, options = {}) => {
        event.preventDefault();
        const form = event.currentTarget;
        showConfirm(message, options).then(confirmed => {
            if (!confirmed) return;
            const progressTitle = options.loadingTitle || form?.dataset?.progressTitle;
            if (progressTitle) {
                showLoading({
                    title: progressTitle,
                    message: options.loadingMessage || form?.dataset?.progressMessage || 'Aguarde alguns instantes enquanto concluímos sua solicitação.',
                });
            }
            form.submit();
        });
        return false;
    };
    window.appNotify = showPopup;
    window.appToast = showPopup;
    window.appShowLoading = showLoading;
    window.appHideLoading = hideLoading;
    window.alert = (message) => showPopup(message, 'info');
})();
