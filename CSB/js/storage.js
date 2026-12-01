// Quản lý Cookie & LocalStorage (không cần database)
// - Cookie: các tùy chọn giao diện (hệ chữ, cỡ chữ, độ dài, ngữ cảnh, tốc độ đọc)
// - LocalStorage: API Key (không gửi kèm request lên máy chủ như cookie) và lịch sử câu
const StorageManager = {
    COOKIE_PREFIX: 'cn_builder_',
    HISTORY_KEY: 'cn_builder_history_v1',
    API_KEY_KEY: 'cn_builder_api_key',
    MODEL_KEY: 'cn_builder_model',
    DEFAULT_MODEL: 'gemini-3.8-flash',
    MAX_HISTORY: 50,

    // Đường dẫn cookie giới hạn trong thư mục của trang (tránh dùng chung với repo khác trên *.github.io)
    cookiePath() {
        const p = window.location.pathname;
        return p.substring(0, p.lastIndexOf('/') + 1) || '/';
    },

    setCookie(name, value, days = 30) {
        const date = new Date();
        date.setTime(date.getTime() + days * 24 * 60 * 60 * 1000);
        document.cookie = `${this.COOKIE_PREFIX}${name}=${encodeURIComponent(value)};expires=${date.toUTCString()};path=${this.cookiePath()};SameSite=Lax`;
    },

    getCookie(name) {
        const target = `${this.COOKIE_PREFIX}${name}=`;
        const parts = document.cookie.split(';');
        for (const part of parts) {
            const c = part.trim();
            if (c.indexOf(target) === 0) {
                try {
                    return decodeURIComponent(c.substring(target.length));
                } catch (e) {
                    return '';
                }
            }
        }
        return '';
    },

    lsGet(key) {
        try { return localStorage.getItem(key); } catch (e) { return null; }
    },

    lsSet(key, value) {
        try {
            if (value === '' || value === null || value === undefined) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
            return true;
        } catch (e) {
            console.warn('Không ghi được LocalStorage:', e);
            return false;
        }
    },

    // Lưu cài đặt: chỉ ghi các trường được truyền vào
    saveSettings(settings = {}) {
        const { apiKey, model, scriptType, fontSize, length, context, speechRate } = settings;
        if (apiKey !== undefined) this.lsSet(this.API_KEY_KEY, apiKey);
        if (model !== undefined) this.lsSet(this.MODEL_KEY, model);
        if (scriptType !== undefined) this.setCookie('script_type', scriptType);
        if (fontSize !== undefined) this.setCookie('font_size', fontSize);
        if (length !== undefined) this.setCookie('length', length);
        if (context !== undefined) this.setCookie('context', context);
        if (speechRate !== undefined) this.setCookie('speech_rate', speechRate);
    },

    getSettings() {
        // Tương thích ngược: phiên bản cũ lưu API Key trong cookie -> chuyển sang LocalStorage
        let apiKey = this.lsGet(this.API_KEY_KEY) || '';
        const legacyKey = this.getCookie('api_key');
        if (!apiKey && legacyKey) {
            apiKey = legacyKey;
            this.lsSet(this.API_KEY_KEY, legacyKey);
        }
        if (legacyKey) {
            document.cookie = `${this.COOKIE_PREFIX}api_key=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/`;
            document.cookie = `${this.COOKIE_PREFIX}api_key=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=${this.cookiePath()}`;
        }

        const clampInt = (v, min, max, def) => {
            const n = parseInt(v, 10);
            return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
        };

        return {
            apiKey,
            model: this.lsGet(this.MODEL_KEY) || this.DEFAULT_MODEL,
            scriptType: this.getCookie('script_type') === 'TC' ? 'TC' : 'SC',
            fontSize: clampInt(this.getCookie('font_size'), 20, 42, 28),
            length: clampInt(this.getCookie('length'), 5, 50, 15),
            context: this.getCookie('context') || '',
            speechRate: this.getCookie('speech_rate') || ''
        };
    },

    // ===== Lịch sử câu (LocalStorage, tối đa 50 mục) =====
    getHistory() {
        try {
            const raw = this.lsGet(this.HISTORY_KEY);
            const data = raw ? JSON.parse(raw) : [];
            return Array.isArray(data) ? data : [];
        } catch (e) {
            console.error('Lỗi đọc lịch sử:', e);
            return [];
        }
    },

    saveHistory(history) {
        this.lsSet(this.HISTORY_KEY, JSON.stringify(history.slice(0, this.MAX_HISTORY)));
    },

    addHistoryItem(item) {
        const history = this.getHistory();
        const newItem = {
            ...item,
            id: Date.now() + Math.floor(Math.random() * 1000),
            createdAt: new Date().toLocaleString('vi-VN')
        };
        history.unshift(newItem);
        this.saveHistory(history);
        return newItem;
    },

    removeHistoryItem(id) {
        const history = this.getHistory().filter(h => h.id !== id);
        this.saveHistory(history);
        return history;
    },

    clearHistory() {
        try { localStorage.removeItem(this.HISTORY_KEY); } catch (e) { /* bỏ qua */ }
    }
};
