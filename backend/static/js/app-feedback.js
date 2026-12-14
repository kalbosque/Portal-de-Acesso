(() => {
    let toastContainer;
    let confirmDialog;
    let confirmQueue = Promise.resolve();

    const styles = `
        .app-feedback-toasts { position: fixed; top: 1.25rem; right: 1.25rem; z-index: 10050; display: grid; gap: .65rem; width: min(26rem, calc(100vw - 2rem)); pointer-events: none; }
        .app-feedback-toast { display: flex; align-items: flex-start; gap: .75rem; padding: .9rem 1rem; border: 1px solid rgba(148,163,184,.24); border-left: 3px solid #38bdf8; border-radius: .9rem; background: rgba(15,23,42,.97); color: #e2e8f0; box-shadow: 0 18px 45px rgba(0,0,0,.32); font: 500 .875rem/1.45 Inter, sans-serif; opacity: 0; transform: translateY(-.5rem); transition: opacity .18s ease, transform .18s ease; pointer-events: auto; }
        .app-feedback-toast.is-visible { opacity: 1; transform: translateY(0); }
        .app-feedback-toast-message { flex: 1; overflow-wrap: anywhere; }
        .app-feedback-toast-close { flex: 0 0 auto; border: 0; padding: 0 .1rem; background: transparent; color: #94a3b8; font: 700 1.1rem/1 Inter, sans-serif; cursor: pointer; }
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
        html.light-mode .app-feedback-toast { border-color: #cbd5e1; background: #fff; color: #0f172a; box-shadow: 0 18px 45px rgba(15,23,42,.16); }
        html.light-mode .app-feedback-toast-close { color: #64748b; }
        html.light-mode .app-confirm-dialog { border-color: #cbd5e1; background: #fff; color: #0f172a; }
        html.light-mode .app-confirm-title { color: #0f172a; }
        html.light-mode .app-confirm-message { color: #475569; }
        html.light-mode .app-confirm-cancel { border-color: #cbd5e1; background: #f1f5f9; color: #334155; }
        @media (max-width: 480px) { .app-feedback-toasts { top: .75rem; right: .75rem; width: calc(100vw - 1.5rem); } }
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

    function showToast(message) {
        ensureStyles();
        const toast = document.createElement('div');
        toast.className = 'app-feedback-toast';
        toast.setAttribute('role', 'status');
        const text = document.createElement('span');
        text.className = 'app-feedback-toast-message';
        text.textContent = String(message ?? '');
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'app-feedback-toast-close';
        close.setAttribute('aria-label', 'Fechar notificação');
        close.textContent = '×';
        const dismiss = () => {
            toast.classList.remove('is-visible');
            setTimeout(() => toast.remove(), 200);
        };
        close.addEventListener('click', dismiss);
        toast.append(text, close);
        getToastContainer().appendChild(toast);
        requestAnimationFrame(() => toast.classList.add('is-visible'));
        setTimeout(dismiss, 5000);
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

    window.appConfirm = showConfirm;
    window.appConfirmForm = (event, message, options = {}) => {
        event.preventDefault();
        const form = event.currentTarget;
        showConfirm(message, options).then(confirmed => {
            if (confirmed) form.submit();
        });
        return false;
    };
    window.appToast = showToast;
    window.alert = showToast;
})();
