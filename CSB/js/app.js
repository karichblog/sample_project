// Logic chính của ứng dụng Tạo Câu Tiếng Trung AI
// Mọi thành phần (radio hệ chữ, nút chuyển Giản/Phồn ở kết quả, nhãn nút đọc, cookie)
// đều đi qua một trạng thái chung `state` để luôn thống nhất.

const state = {
    displayMode: 'SC',   // 'SC' (Giản thể) | 'TC' (Phồn thể)
    currentResult: null,
    localDict: [],
    isGenerating: false
};

const $ = (id) => document.getElementById(id);

// ===================== Thư viện ngoài (có dự phòng) =====================
let converterToTC = (s) => s;
let converterToSC = (s) => s;
let openccReady = false;
try {
    if (window.OpenCC && typeof OpenCC.Converter === 'function') {
        converterToTC = OpenCC.Converter({ from: 'cn', to: 'twp' });
        converterToSC = OpenCC.Converter({ from: 'twp', to: 'cn' });
        openccReady = true;
    }
} catch (e) {
    console.warn('Không khởi tạo được OpenCC:', e);
}
const pinyinReady = !!(window.pinyinPro && typeof pinyinPro.pinyin === 'function');

// ===================== Tiện ích =====================
const HAN_RE = /\p{Script=Han}/u;
const HAN_RUN_RE = /\p{Script=Han}+|[^\p{Script=Han}]+/gu;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Bỏ dấu tiếng Việt & dấu thanh Pinyin, bỏ khoảng trắng -> dùng để tìm kiếm
function normalizeSearch(str) {
    return String(str || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/đ/g, 'd')
        .replace(/ü/g, 'u')
        .replace(/[\s'’\-]/g, '');
}

// Chỉ giữ lại một số thẻ định dạng an toàn trong phần giải thích ngữ pháp do AI trả về
function sanitizeHtml(html) {
    const allowed = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'UL', 'OL', 'LI', 'P', 'SPAN', 'CODE']);
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html || '');
    const walk = (node) => {
        Array.from(node.childNodes).forEach(child => {
            if (child.nodeType === Node.ELEMENT_NODE) {
                if (!allowed.has(child.tagName)) {
                    // Thay thẻ không cho phép bằng nội dung văn bản của nó
                    child.replaceWith(document.createTextNode(child.textContent));
                    return;
                }
                Array.from(child.attributes).forEach(a => child.removeAttribute(a.name));
                walk(child);
            } else if (child.nodeType !== Node.TEXT_NODE) {
                child.remove();
            }
        });
    };
    walk(tpl.content);
    return tpl.innerHTML;
}

function toSC(text) { return openccReady ? converterToSC(text) : text; }
function toTC(text) { return openccReady ? converterToTC(text) : text; }

// Pinyin từng chữ, trả về mảng cùng độ dài với Array.from(text)
// (chữ không phải Hán -> chuỗi rỗng). Tách theo cụm chữ Hán để giữ đúng ngữ cảnh đa âm.
function pinyinPerChar(text) {
    const result = [];
    const runs = String(text).match(HAN_RUN_RE) || [];
    runs.forEach(run => {
        const chars = Array.from(run);
        if (!HAN_RE.test(chars[0])) {
            chars.forEach(() => result.push(''));
            return;
        }
        let arr = [];
        if (pinyinReady) {
            try {
                arr = pinyinPro.pinyin(run, { type: 'array', toneType: 'symbol' });
            } catch (e) { arr = []; }
            if (arr.length !== chars.length) {
                arr = chars.map(ch => {
                    try { return pinyinPro.pinyin(ch, { toneType: 'symbol' }); } catch (e) { return ''; }
                });
            }
        }
        chars.forEach((_, i) => result.push(arr[i] || ''));
    });
    return result;
}

function pinyinSentence(text) {
    if (!pinyinReady) return '';
    try {
        return pinyinPro.pinyin(text, { toneType: 'symbol', type: 'string', nonZh: 'consecutive' });
    } catch (e) {
        return '';
    }
}

// ===================== Từ khóa gợi ý =====================
const PUNCT_SPACE_RE = /[\s\p{P}\p{S}]/gu;

function stripPunct(str) {
    return String(str || '').replace(PUNCT_SPACE_RE, '');
}

// Câu kết quả có chứa từ khóa không (bỏ qua dấu câu/khoảng trắng, so sánh trên bản Giản thể)
function containsTerm(sc, term) {
    if (!term) return false;
    return stripPunct(toSC(sc)).includes(stripPunct(toSC(term)));
}

// Tra từ điển chính xác (hỗ trợ nhiều cách viết ngăn bởi "/" hoặc ",")
function exactDictLookup(keyword) {
    const q = normalizeSearch(keyword);
    if (!q) return null;
    const alts = (s) => String(s || '').split(/[\/,;]/).map(normalizeSearch).filter(Boolean);
    return state.localDict.find(item =>
        alts(item.vi).includes(q) || alts(item.pinyin).includes(q) || alts(item.hv).includes(q)
    ) || null;
}

// Xác định dạng tiếng Trung (Giản thể) của từ/câu gợi ý.
// - Nhập chữ Hán: dùng chính nó (chuyển sang Giản thể)
// - Nhập tiếng Việt/Pinyin/Hán Việt: tra từ điển; không có thì để AI dịch
function resolveKeyword(keyword) {
    const raw = String(keyword || '').trim();
    const hanCount = (raw.match(/\p{Script=Han}/gu) || []).length;
    if (hanCount > 0) {
        const nonHan = stripPunct(raw).replace(/\p{Script=Han}/gu, '');
        if (!nonHan) {
            const zh = toSC(raw.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, ''));
            const entry = state.localDict.find(i => i.sc === zh) || null;
            const isSentence = !entry && (hanCount > 4 || /[，。！？；,.!?;]/.test(raw));
            return { zh, entry, source: 'han', isSentence };
        }
    }
    const entry = exactDictLookup(raw);
    if (entry) return { zh: entry.sc, entry, source: 'dict', isSentence: false };
    return { zh: '', entry: null, source: '', isSentence: false };
}

function textForMode(result, mode) {
    return mode === 'TC' ? result.tc : result.sc;
}

function getSpeechRate() {
    return $('speechRate').value;
}

// ===================== Khởi động =====================
document.addEventListener('DOMContentLoaded', async () => {
    showLibraryWarnings();
    initSettingsUI();
    initEventListeners();
    renderHistoryUI();
    await loadLocalDictionary();
});

function showLibraryWarnings() {
    const missing = [];
    if (!openccReady) missing.push('OpenCC-JS (chuyển Giản ↔ Phồn)');
    if (!pinyinReady) missing.push('pinyin-pro (phiên âm Pinyin)');
    if (!window.bootstrap) missing.push('Bootstrap JS (hộp thoại)');
    if (!missing.length) return;
    const box = $('libWarning');
    box.innerHTML = `<i class="bi bi-exclamation-triangle-fill me-1"></i>Không tải được: ${missing.map(escapeHtml).join(', ')}. Một số chức năng sẽ bị hạn chế.`;
    box.classList.remove('d-none');
}

async function loadLocalDictionary() {
    try {
        const res = await fetch('data/dict-sample.json', { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        state.localDict = (Array.isArray(data) ? data : []).map(item => ({
            ...item,
            _vi: normalizeSearch(item.vi),
            _py: normalizeSearch(item.pinyin),
            _hv: normalizeSearch(item.hv)
        }));
    } catch (e) {
        // Mở trực tiếp file index.html (file://) sẽ không fetch được -> cần chạy qua web server/GitHub Pages
        console.warn('Không thể tải từ điển cục bộ:', e);
    }
}

// Khôi phục cài đặt từ Cookie/LocalStorage
function initSettingsUI() {
    const s = StorageManager.getSettings();

    applyFontSize(s.fontSize);
    $('lengthSlider').value = s.length;
    $('lengthValue').textContent = `${s.length} chữ`;

    if (s.context && Array.from($('contextSelect').options).some(o => o.value === s.context)) {
        $('contextSelect').value = s.context;
    }
    if (s.speechRate && Array.from($('speechRate').options).some(o => o.value === s.speechRate)) {
        $('speechRate').value = s.speechRate;
    }

    fillSettingsModal();
    setDisplayMode(s.scriptType, { persist: false });
    updateApiStatusBadge();
}

function fillSettingsModal() {
    const s = StorageManager.getSettings();
    $('apiKeyInput').value = s.apiKey;
    $('modelInput').value = s.model;
    $('fontSizeSlider').value = s.fontSize;
    $('fontSizeVal').textContent = `${s.fontSize}px`;
}

function applyFontSize(px) {
    document.documentElement.style.setProperty('--hanzi-size', `${px}px`);
}

function updateApiStatusBadge() {
    const hasKey = !!StorageManager.getSettings().apiKey;
    const badge = $('apiStatusBadge');
    badge.textContent = hasKey ? 'AI: Gemini' : 'Chế độ Demo';
    badge.className = `badge rounded-pill ${hasKey ? 'bg-success' : 'bg-warning text-dark'}`;
}

// ===================== Trạng thái hệ chữ (điểm đồng bộ duy nhất) =====================
function setDisplayMode(mode, { persist = true } = {}) {
    mode = mode === 'TC' ? 'TC' : 'SC';
    state.displayMode = mode;

    // 1. Radio ở cột nhập liệu
    $(mode === 'TC' ? 'scriptTC' : 'scriptSC').checked = true;

    // 2. Nút chuyển ở thẻ kết quả
    const active = mode === 'TC' ? $('viewTCBtn') : $('viewSCBtn');
    const inactive = mode === 'TC' ? $('viewSCBtn') : $('viewTCBtn');
    active.classList.add('btn-danger', 'active');
    active.classList.remove('btn-outline-danger');
    active.setAttribute('aria-pressed', 'true');
    inactive.classList.remove('btn-danger', 'active');
    inactive.classList.add('btn-outline-danger');
    inactive.setAttribute('aria-pressed', 'false');

    // 3. Nhãn nút đọc
    $('speakLabel').textContent = mode === 'TC' ? 'Đọc (Đài Bắc)' : 'Đọc (Bắc Kinh)';

    // 4. Cookie
    if (persist) StorageManager.saveSettings({ scriptType: mode });

    // 5. Hiển thị lại kết quả hiện tại (nếu có) + từ điển gợi ý
    SpeechManager.stop();
    if (state.currentResult) renderResultCard(state.currentResult);
    handleDictionaryAutocomplete($('keywordInput').value.trim());
}

// ===================== Sự kiện =====================
function initEventListeners() {
    // Độ dài (5 - 50)
    $('lengthSlider').addEventListener('input', (e) => {
        $('lengthValue').textContent = `${e.target.value} chữ`;
    });
    $('lengthSlider').addEventListener('change', (e) => {
        StorageManager.saveSettings({ length: parseInt(e.target.value, 10) });
    });

    // Ngữ cảnh & tốc độ đọc -> nhớ lựa chọn
    $('contextSelect').addEventListener('change', (e) => StorageManager.saveSettings({ context: e.target.value }));
    $('speechRate').addEventListener('change', (e) => StorageManager.saveSettings({ speechRate: e.target.value }));

    // Hệ chữ: radio bên trái và nút bên phải dùng chung setDisplayMode
    document.querySelectorAll('input[name="scriptType"]').forEach(radio => {
        radio.addEventListener('change', (e) => setDisplayMode(e.target.value));
    });
    $('viewSCBtn').addEventListener('click', () => setDisplayMode('SC'));
    $('viewTCBtn').addEventListener('click', () => setDisplayMode('TC'));

    // ----- Hộp thoại Cài đặt -----
    const settingsModal = $('settingsModal');
    let savedFontSize = StorageManager.getSettings().fontSize;
    let settingsSaved = false;
    settingsModal.addEventListener('show.bs.modal', () => {
        fillSettingsModal();
        savedFontSize = StorageManager.getSettings().fontSize;
        settingsSaved = false;
    });
    settingsModal.addEventListener('hidden.bs.modal', () => {
        if (!settingsSaved) applyFontSize(savedFontSize); // Hủy xem trước nếu không lưu
    });
    $('fontSizeSlider').addEventListener('input', (e) => {
        $('fontSizeVal').textContent = `${e.target.value}px`;
        applyFontSize(e.target.value); // Xem trước ngay
    });
    $('loadModelsBtn').addEventListener('click', async () => {
        const apiKey = $('apiKeyInput').value.trim();
        const help = $('modelHelp');
        if (!apiKey) {
            help.innerHTML = '<span class="text-danger">Hãy nhập API Key trước.</span>';
            return;
        }
        const btn = $('loadModelsBtn');
        btn.disabled = true;
        help.textContent = 'Đang tải danh sách model...';
        try {
            const models = rankModels(await fetchAvailableModels(apiKey));
            if (!models.length) throw new Error('API Key này không có model nào hỗ trợ tạo văn bản.');
            $('modelOptions').innerHTML = models.map(m => `<option value="${escapeHtml(m)}">`).join('');
            const current = $('modelInput').value.trim();
            if (!models.includes(current)) $('modelInput').value = models[0];
            help.innerHTML = `<span class="text-success">Tìm thấy ${models.length} model. Đã chọn <b>${escapeHtml($('modelInput').value)}</b> (bấm vào ô để chọn model khác), nhớ bấm <b>Lưu Cài Đặt</b>.</span>`;
        } catch (e) {
            help.innerHTML = `<span class="text-danger">Không tải được danh sách model: ${escapeHtml(e.message)}</span>`;
        } finally {
            btn.disabled = false;
        }
    });
    $('toggleApiKeyBtn').addEventListener('click', () => {
        const input = $('apiKeyInput');
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        $('toggleApiKeyBtn').innerHTML = `<i class="bi ${show ? 'bi-eye-slash' : 'bi-eye'}"></i>`;
    });
    $('saveSettingsBtn').addEventListener('click', () => {
        const apiKey = $('apiKeyInput').value.trim();
        const model = $('modelInput').value.trim() || StorageManager.DEFAULT_MODEL;
        const fontSize = parseInt($('fontSizeSlider').value, 10);
        StorageManager.saveSettings({ apiKey, model, fontSize });
        applyFontSize(fontSize);
        settingsSaved = true;
        updateApiStatusBadge();
        hideModal('settingsModal');
        showToast('Đã lưu cài đặt.');
    });

    // ----- Từ điển gợi ý -----
    const keywordInput = $('keywordInput');
    keywordInput.addEventListener('input', (e) => handleDictionaryAutocomplete(e.target.value.trim()));
    keywordInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            handleGenerateSentence();
        } else if (e.key === 'Escape') {
            $('dictQuickBox').classList.add('d-none');
        }
    });
    $('dictQuickContent').addEventListener('click', (e) => {
        const speakBtn = e.target.closest('[data-speak]');
        if (speakBtn) {
            e.stopPropagation();
            SpeechManager.speak(speakBtn.dataset.speak, state.displayMode, getSpeechRate());
            return;
        }
        const item = e.target.closest('[data-word]');
        if (item) {
            keywordInput.value = item.dataset.word;
            $('dictQuickBox').classList.add('d-none');
            keywordInput.focus();
        }
    });

    // ----- Tạo câu -----
    $('generateBtn').addEventListener('click', handleGenerateSentence);

    // ----- Đọc cả câu -----
    $('speakBtn').addEventListener('click', () => {
        if (!state.currentResult) return;
        const btn = $('speakBtn');
        SpeechManager.speak(
            textForMode(state.currentResult, state.displayMode),
            state.displayMode,
            getSpeechRate(),
            () => btn.classList.add('speaking-pulse'),
            () => btn.classList.remove('speaking-pulse')
        );
    });

    // ----- Bấm từng chữ / từng từ vựng để nghe (event delegation, không dùng onclick nội tuyến) -----
    $('rubyOutput').addEventListener('click', (e) => {
        const ruby = e.target.closest('ruby[data-speak]');
        if (ruby) SpeechManager.speak(ruby.dataset.speak, state.displayMode, Math.min(parseFloat(getSpeechRate()), 0.85));
    });
    $('vocabTableBody').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-speak]');
        if (btn) SpeechManager.speak(btn.dataset.speak, state.displayMode, Math.min(parseFloat(getSpeechRate()), 0.85));
    });

    // ----- Sao chép -----
    $('copyBtn').addEventListener('click', async () => {
        if (!state.currentResult) return;
        const r = state.currentResult;
        const content = `${textForMode(r, state.displayMode)}\n${r.pinyin}\n${r.vietnamese}`;
        const ok = await copyToClipboard(content);
        showToast(ok ? 'Đã sao chép câu mẫu, Pinyin và nghĩa tiếng Việt!' : 'Không sao chép được, hãy bôi đen và sao chép thủ công.');
    });

    // ----- Lịch sử -----
    $('historyListContainer').addEventListener('click', (e) => {
        const delBtn = e.target.closest('[data-delete-id]');
        if (delBtn) {
            e.stopPropagation();
            StorageManager.removeHistoryItem(Number(delBtn.dataset.deleteId));
            renderHistoryUI();
            $('historyModal').focus(); // giữ focus trong hộp thoại để phím Esc vẫn hoạt động
            return;
        }
        const card = e.target.closest('[data-history-id]');
        if (card) loadFromHistory(Number(card.dataset.historyId));
    });
    $('clearHistoryBtn').addEventListener('click', () => {
        if (!StorageManager.getHistory().length) return;
        if (confirm('Bạn có chắc muốn xóa toàn bộ lịch sử?')) {
            StorageManager.clearHistory();
            renderHistoryUI();
        }
    });
    $('exportHistoryBtn').addEventListener('click', exportHistoryToTxt);
}

function hideModal(id) {
    const el = $(id);
    if (window.bootstrap && el) bootstrap.Modal.getOrCreateInstance(el).hide();
}

async function copyToClipboard(text) {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch (e) { /* dùng cách dự phòng */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch (e) {
        return false;
    }
}

let toastTimer = null;
function showToast(message) {
    const el = $('appToast');
    $('appToastBody').textContent = message;
    if (window.bootstrap) {
        bootstrap.Toast.getOrCreateInstance(el, { delay: 2500 }).show();
    } else {
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
    }
}

// ===================== Từ điển gợi ý =====================
function findDictMatches(query, limit = 5) {
    const q = normalizeSearch(query);
    if (!q) return [];
    const scored = [];
    state.localDict.forEach(item => {
        let score = 0;
        if (item.sc === query || item.tc === query) score = 100;
        else if (item._vi === q || item._py === q || item._hv === q) score = 90;
        else if (item.sc.includes(query) || item.tc.includes(query) || query.includes(item.sc) || query.includes(item.tc)) score = 70;
        else if (item._vi.startsWith(q) || item._py.startsWith(q) || item._hv.startsWith(q)) score = 60;
        else if (q.length >= 2 && (item._vi.includes(q) || item._py.includes(q) || item._hv.includes(q))) score = 40;
        if (score) scored.push({ item, score });
    });
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(s => s.item);
}

function handleDictionaryAutocomplete(query) {
    const quickBox = $('dictQuickBox');
    const quickContent = $('dictQuickContent');

    const hasHan = HAN_RE.test(query);
    if (!query || (!hasHan && query.length < 2)) {
        quickBox.classList.add('d-none');
        return;
    }

    const matches = findDictMatches(query, 3);
    if (!matches.length) {
        quickBox.classList.add('d-none');
        return;
    }

    const mode = state.displayMode;
    quickContent.innerHTML = matches.map(m => {
        const word = mode === 'TC' ? m.tc : m.sc;
        const other = mode === 'TC' ? m.sc : m.tc;
        return `
            <div class="dict-item d-flex justify-content-between align-items-center border-bottom py-1 gap-2" data-word="${escapeHtml(word)}" role="button" title="Bấm để dùng từ này">
                <span>
                    <strong lang="${mode === 'TC' ? 'zh-TW' : 'zh-CN'}">${escapeHtml(word)}</strong>${other !== word ? ` <span class="text-muted">/ ${escapeHtml(other)}</span>` : ''}
                    <span class="text-danger">(${escapeHtml(m.pinyin)})</span> – <em>${escapeHtml(m.hv)}</em>
                </span>
                <span class="d-flex align-items-center gap-2 text-nowrap">
                    <span class="text-muted">${escapeHtml(m.vi)}</span>
                    <button type="button" class="btn btn-sm btn-link p-0 text-success" data-speak="${escapeHtml(word)}" title="Nghe"><i class="bi bi-volume-up"></i></button>
                </span>
            </div>`;
    }).join('');
    quickBox.classList.remove('d-none');
}

// ===================== Tạo câu =====================
function setLoading(isLoading) {
    state.isGenerating = isLoading;
    const btn = $('generateBtn');
    btn.disabled = isLoading;
    btn.innerHTML = isLoading
        ? '<span class="spinner-border spinner-border-sm me-2"></span>Đang tạo...'
        : '<i class="bi bi-magic me-2"></i>Tạo Câu / Đoạn Văn Ví Dụ';

    if (isLoading) {
        $('emptyState').classList.add('d-none');
        $('resultCard').classList.add('d-none');
        $('loadingState').classList.remove('d-none');
        $('loadingState').classList.add('d-flex');
    } else {
        $('loadingState').classList.add('d-none');
        $('loadingState').classList.remove('d-flex');
    }
}

async function handleGenerateSentence() {
    if (state.isGenerating) return;
    const keyword = $('keywordInput').value.trim();
    if (!keyword) {
        showToast('Vui lòng nhập từ hoặc câu gợi ý!');
        $('keywordInput').focus();
        return;
    }

    const targetLength = parseInt($('lengthSlider').value, 10);
    const context = $('contextSelect').value;
    const { apiKey, model } = StorageManager.getSettings();

    StorageManager.saveSettings({ length: targetLength, context });
    $('dictQuickBox').classList.add('d-none');
    SpeechManager.stop();
    setLoading(true);

    try {
        const resolved = resolveKeyword(keyword);
        let data;
        let isDemo = false;
        if (apiKey) {
            data = await generateWithGemini(apiKey, model, keyword, resolved, targetLength, context);
        } else {
            await new Promise(r => setTimeout(r, 400));
            data = buildFallbackDemo(keyword, resolved, targetLength, context);
            isDemo = true;
        }

        state.currentResult = buildResult(keyword, data, { isDemo, targetLength, context });
        if (state.currentResult.term && !state.currentResult.termIncluded) {
            showToast(`Lưu ý: câu trả về chưa chứa nguyên văn "${state.currentResult.term}".`);
        }
        StorageManager.addHistoryItem(state.currentResult);
        renderHistoryUI();
        renderResultCard(state.currentResult);
    } catch (error) {
        console.error(error);
        showToast('Có lỗi khi tạo câu: ' + error.message);
        if (!state.currentResult) $('emptyState').classList.remove('d-none');
        else $('resultCard').classList.remove('d-none');
    } finally {
        setLoading(false);
    }
}

// Chuẩn hóa dữ liệu từ AI/Demo: luôn có đủ bản Giản thể, Phồn thể Đài Loan và Pinyin
function buildResult(keyword, data, meta = {}) {
    const sc = toSC(String(data.chinese || '').trim());
    const tc = toTC(sc);
    const generatedPinyin = pinyinSentence(sc);
    const vocab = (Array.isArray(data.vocab) ? data.vocab : [])
        .filter(v => v && v.hanzi)
        .map(v => ({
            hanzi: toSC(String(v.hanzi)),
            pinyin: String(v.pinyin || pinyinSentence(toSC(String(v.hanzi)))),
            hanviet: String(v.hanviet || ''),
            meaning: String(v.meaning || '')
        }));

    const term = toSC(String(data.keyword_zh || '').trim());

    return {
        keyword,
        term,
        termIncluded: term ? containsTerm(sc, term) : false,
        sc,
        tc,
        pinyin: String(data.pinyin || generatedPinyin || ''),
        vietnamese: String(data.vietnamese || ''),
        grammar: sanitizeHtml(data.grammar || ''),
        vocab,
        isDemo: !!meta.isDemo,
        targetLength: meta.targetLength,
        context: meta.context
    };
}

// Lấy JSON trong phản hồi (phòng khi AI vẫn bọc ```json ... ```)
function extractJson(rawText) {
    if (!rawText) throw new Error('AI không trả về nội dung.');
    let text = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try {
        return JSON.parse(text);
    } catch (e) {
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start !== -1 && end > start) return JSON.parse(text.slice(start, end + 1));
        throw new Error('Phản hồi của AI không đúng định dạng JSON.');
    }
}

// ===================== Model Gemini: tự dò model khả dụng =====================
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MODEL_EXCLUDE_RE = /(tts|image|live|audio|embedding|vision|computer|robotics|translate|omni|veo|imagen|aqa|learnlm|gemma|thinking|exp)/i;

// Lấy danh sách model mà API key này được phép dùng để sinh văn bản
async function fetchAvailableModels(apiKey) {
    const res = await fetch(`${GEMINI_BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': apiKey } });
    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error?.message || `HTTP ${res.status}`);
    }
    const json = await res.json();
    return (json.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => String(m.name || '').replace(/^models\//, ''))
        .filter(name => name.startsWith('gemini') && !MODEL_EXCLUDE_RE.test(name));
}

// Chọn model phù hợp nhất: Flash bản chính thức, phiên bản mới nhất
function rankModels(names) {
    const score = (name) => {
        const ver = parseFloat((name.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0');
        let s = ver * 100;
        if (/-flash(-\d+)?$/.test(name)) s += 30;          // Flash chuẩn: nhanh, rẻ, đủ tốt
        else if (/-flash-lite/.test(name)) s += 20;
        else if (/-pro/.test(name)) s += 10;
        if (/preview/.test(name)) s -= 50;                // Ưu tiên bản ổn định
        if (/latest/.test(name)) s = 1;                    // Alias: chỉ dùng khi không còn lựa chọn khác
        return s;
    };
    return [...new Set(names)].sort((a, b) => score(b) - score(a));
}

// Gọi Gemini, kiểm tra câu trả về có chứa từ/câu gợi ý; nếu không thì yêu cầu AI viết lại (tối đa 2 lần).
// Nếu model không tồn tại (404) -> tự dò model khả dụng, lưu lại và thử tiếp.
async function generateWithGemini(apiKey, model, keyword, resolved, targetLength, context) {
    let feedback = '';
    let data = null;
    const call = async () => {
        try {
            return await callGeminiAPI(apiKey, model, keyword, resolved, targetLength, context, feedback);
        } catch (e) {
            if (e.code !== 'MODEL_NOT_FOUND') throw e;
            let candidates = [];
            try {
                candidates = rankModels(await fetchAvailableModels(apiKey)).filter(m => m !== model);
            } catch (listErr) {
                throw new Error(`Model "${model}" không còn khả dụng và không lấy được danh sách model: ${listErr.message}`);
            }
            for (const next of candidates.slice(0, 3)) {
                try {
                    const result = await callGeminiAPI(apiKey, next, keyword, resolved, targetLength, context, feedback);
                    model = next;
                    StorageManager.saveSettings({ model: next });
                    showToast(`Model cũ không còn khả dụng – đã tự chuyển sang "${next}".`);
                    return result;
                } catch (e2) {
                    if (e2.code !== 'MODEL_NOT_FOUND') throw e2;
                }
            }
            throw new Error(`Không tìm thấy model khả dụng cho API Key này. Vào Cài đặt → "Tải danh sách model" để chọn thủ công.`);
        }
    };
    for (let attempt = 0; attempt < 3; attempt++) {
        data = await call();
        // Từ khóa đã biết (chữ Hán/từ điển) luôn được ưu tiên hơn bản dịch của AI
        const term = resolved.zh || toSC(String(data.keyword_zh || '').trim());
        data.keyword_zh = term;
        if (!term || containsTerm(toSC(data.chinese), term)) return data;
        feedback = `Câu bạn vừa tạo ("${data.chinese}") KHÔNG chứa nguyên văn "${term}". Hãy viết lại câu mới có chứa chính xác "${term}".`;
    }
    return data; // Vẫn trả kết quả, giao diện sẽ cảnh báo
}

async function callGeminiAPI(apiKey, model, keyword, resolved, targetLength, context, feedback = '') {
    const zh = resolved.zh;
    const minLen = zh ? Math.max(targetLength, Array.from(stripPunct(zh)).length + 2) : targetLength;
    let keywordRule;
    if (zh && resolved.isSentence) {
        keywordRule = `- BẮT BUỘC: kết quả phải chứa NGUYÊN VĂN câu "${zh}" (không sửa chữ nào), có thể thêm câu dẫn hoặc câu tiếp theo cho tự nhiên.`;
    } else if (zh) {
        keywordRule = `- BẮT BUỘC: câu phải chứa NGUYÊN VĂN từ "${zh}" (đúng từng chữ, không thay bằng từ đồng nghĩa).`;
    } else {
        keywordRule = `- Gợi ý "${keyword}" là tiếng Việt/Pinyin: hãy dịch sang từ/cụm từ tiếng Trung (Giản thể) chuẩn nhất, ghi vào trường "keyword_zh", và câu BẮT BUỘC chứa nguyên văn "keyword_zh" đó.`;
    }

    const prompt = `Bạn là giáo viên tiếng Trung chuyên dạy cho người Việt Nam.
Hãy tạo một câu hoặc đoạn văn ví dụ tiếng Trung tự nhiên dựa trên gợi ý sau:
- Từ/câu gợi ý đầu vào: "${keyword}"
${keywordRule}
- Độ dài mục tiêu: khoảng ${minLen} chữ Hán (cho phép sai số ±3 chữ, không tính dấu câu).
- Ngữ cảnh: ${context}
${feedback ? '- ' + feedback + '\n' : ''}
Trả về DUY NHẤT một đối tượng JSON hợp lệ (không bọc markdown) theo cấu trúc sau:
{
  "keyword_zh": "Từ/câu gợi ý ở dạng tiếng Trung Giản thể (đúng như xuất hiện trong câu)",
  "chinese": "Câu tiếng Trung viết bằng chữ Giản thể",
  "pinyin": "Phiên âm Pinyin có dấu thanh điệu đầy đủ",
  "vietnamese": "Bản dịch tiếng Việt tự nhiên, sát nghĩa",
  "grammar": "Giải thích cấu trúc ngữ pháp, cách dùng từ bằng tiếng Việt (chỉ dùng thẻ HTML <b>, <br>, <ul>, <li>)",
  "vocab": [
    { "hanzi": "Từ vựng (Giản thể)", "pinyin": "pinyin", "hanviet": "Âm Hán Việt", "meaning": "Nghĩa tiếng Việt" }
  ]
}
Mục đầu tiên trong "vocab" phải là từ gợi ý (keyword_zh).`;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    let response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey
            },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0.7, responseMimeType: 'application/json' }
            })
        });
    } catch (e) {
        throw new Error('Không kết nối được tới Gemini API (kiểm tra mạng).');
    }

    if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        const msg = errData.error?.message || `HTTP ${response.status}`;
        if (response.status === 400 && /API key/i.test(msg)) throw new Error('API Key không hợp lệ. Vui lòng kiểm tra trong Cài đặt.');
        if (response.status === 404 || (response.status === 400 && /model/i.test(msg) && /not (found|supported)|unsupported|no longer/i.test(msg))) {
            const err = new Error(`Không tìm thấy model "${model}".`);
            err.code = 'MODEL_NOT_FOUND';
            throw err;
        }
        if (response.status === 429) throw new Error('Đã vượt giới hạn lượt gọi miễn phí, vui lòng thử lại sau.');
        throw new Error(msg);
    }

    const resJson = await response.json();
    const candidate = resJson.candidates?.[0];
    const rawText = candidate?.content?.parts?.map(p => p.text || '').join('');
    if (!rawText) {
        const reason = resJson.promptFeedback?.blockReason || candidate?.finishReason || 'không rõ';
        throw new Error(`AI không trả về kết quả (lý do: ${reason}).`);
    }
    const data = extractJson(rawText);
    if (!data.chinese) throw new Error('Phản hồi AI thiếu trường "chinese".');
    return data;
}

// Dữ liệu mẫu khi chưa nhập API Key: luôn ghép đúng từ/câu gợi ý vào mẫu câu theo độ dài & ngữ cảnh
const DEMO_TEMPLATES = {
    word: [
        { max: 10, zh: '「{w}」这个词很常用。',
          vi: 'Từ "{w}"{m} rất thường dùng.',
          grammar: '<ul><li><b>「X」这个词:</b> "từ X này" – 这个 + lượng từ chỉ định, 词 = từ.</li><li><b>很 + Tính từ:</b> Rất… (很常用 = rất thường dùng).</li></ul>',
          extra: [['这个', 'zhège', 'Giá cá', 'Cái này'], ['常用', 'chángyòng', 'Thường dụng', 'Thường dùng']] },
        { max: 20, zh: '老师今天教我们「{w}」这个词，我觉得非常有用。',
          vi: 'Hôm nay thầy/cô dạy chúng tôi từ "{w}"{m}, tôi thấy vô cùng hữu ích.',
          grammar: '<ul><li><b>教 + Người + Nội dung:</b> Dạy ai cái gì (教我们「X」这个词).</li><li><b>我觉得 + Nhận xét:</b> Tôi thấy rằng…</li><li><b>非常 + Tính từ:</b> Vô cùng (非常有用).</li></ul>',
          extra: [['老师', 'lǎoshī', 'Lão sư', 'Giáo viên'], ['觉得', 'juéde', 'Giác đắc', 'Cảm thấy'], ['有用', 'yǒuyòng', 'Hữu dụng', 'Hữu ích']] },
        { max: 35, zh: '今天上中文课的时候，老师教了我们「{w}」这个词，还让我们用它造句，我觉得很有意思。',
          vi: 'Hôm nay trong giờ học tiếng Trung, thầy/cô dạy chúng tôi từ "{w}"{m}, còn bảo chúng tôi dùng nó để đặt câu, tôi thấy rất thú vị.',
          grammar: '<ul><li><b>…的时候:</b> Khi…, lúc… (上中文课的时候).</li><li><b>V + 了:</b> Hành động đã hoàn thành (教了).</li><li><b>让 + Người + V:</b> Bảo/để ai làm gì (让我们用它造句).</li></ul>',
          extra: [['的时候', 'de shíhou', 'Đích thời hậu', 'Khi, lúc'], ['造句', 'zàojù', 'Tạo cú', 'Đặt câu'], ['有意思', 'yǒu yìsi', 'Hữu ý tư', 'Thú vị']] },
        { max: 99, zh: '周末我在家复习中文的时候，特别练习了「{w}」这个词的用法。我发现只要多读、多写、多说，就能很快记住新的词语。',
          vi: 'Cuối tuần khi ôn tiếng Trung ở nhà, tôi đặc biệt luyện cách dùng từ "{w}"{m}. Tôi nhận ra chỉ cần đọc nhiều, viết nhiều, nói nhiều là có thể nhanh chóng nhớ được từ mới.',
          grammar: '<ul><li><b>在 + Nơi chốn + V:</b> Làm gì ở đâu (在家复习).</li><li><b>只要…就…:</b> Chỉ cần… thì… (điều kiện đủ).</li><li><b>多 + V:</b> Làm nhiều hơn (多读、多写、多说).</li></ul>',
          extra: [['复习', 'fùxí', 'Phục tập', 'Ôn tập'], ['用法', 'yòngfǎ', 'Dụng pháp', 'Cách dùng'], ['只要…就…', 'zhǐyào… jiù…', 'Chỉ yếu… tựu…', 'Chỉ cần… thì…']] }
    ],
    sentence: [
        { max: 99, zh: '老师说：“{w}。”我觉得这句话很有道理。',
          vi: 'Thầy/cô nói: "{w}" – tôi thấy câu này rất có lý.',
          grammar: '<ul><li><b>A 说：“…”:</b> Trích dẫn lời nói trực tiếp.</li><li><b>这句话:</b> Câu nói này (句 là lượng từ của câu).</li><li><b>很有道理:</b> Rất có lý.</li></ul>',
          extra: [['这句话', 'zhè jù huà', 'Giá cú thoại', 'Câu nói này'], ['道理', 'dàolǐ', 'Đạo lý', 'Lý lẽ, đạo lý']] }
    ]
};

function buildFallbackDemo(keyword, resolved, targetLength) {
    const note = ' (Chế độ Demo – nhập Gemini API Key trong Cài đặt để AI tạo câu tự nhiên hơn)';
    const w = resolved.zh;
    if (!w) {
        throw new Error(`Chế độ Demo chưa hiểu "${keyword}". Hãy nhập bằng chữ Hán (ví dụ: 时间 / 時間) hoặc từ có trong từ điển gợi ý, hoặc thêm Gemini API Key trong Cài đặt để AI tự dịch.`);
    }

    const list = resolved.isSentence ? DEMO_TEMPLATES.sentence : DEMO_TEMPLATES.word;
    const wLen = Array.from(stripPunct(w)).length;
    const tpl = list.find(t => targetLength <= t.max + wLen - 2) || list[list.length - 1];
    const entry = resolved.entry;
    const meaning = entry ? ` (${entry.vi})` : '';
    const chinese = tpl.zh.replace(/\{w\}/g, w);

    const vocab = [];
    if (!resolved.isSentence) {
        vocab.push({
            hanzi: w,
            pinyin: entry ? entry.pinyin : pinyinSentence(w),
            hanviet: entry ? entry.hv : '',
            meaning: entry ? entry.vi : '(Nhập API Key để xem nghĩa)'
        });
    }
    tpl.extra.forEach(([hanzi, py, hv, mean]) => vocab.push({ hanzi, pinyin: py, hanviet: hv, meaning: mean }));

    return {
        keyword_zh: w,
        chinese,
        pinyin: pinyinSentence(chinese),
        vietnamese: tpl.vi.replace(/\{w\}/g, w).replace('{m}', meaning) + note,
        grammar: tpl.grammar,
        vocab
    };
}

// ===================== Hiển thị kết quả =====================
function renderResultCard(data) {
    const mode = state.displayMode;
    const lang = mode === 'TC' ? 'zh-TW' : 'zh-CN';
    const text = textForMode(data, mode);

    // Pinyin từng chữ: tính trên bản Giản thể (chính xác hơn) nếu số ký tự khớp với bản Phồn thể
    const scChars = Array.from(data.sc || '');
    const chars = Array.from(text || '');
    const pyArr = (mode === 'TC' && scChars.length !== chars.length)
        ? pinyinPerChar(text)
        : pinyinPerChar(data.sc || '');

    const rubyContainer = $('rubyOutput');
    rubyContainer.setAttribute('lang', lang);

    // Đánh dấu vị trí từ/câu gợi ý trong câu (bỏ qua dấu câu khi so khớp)
    const highlight = new Set();
    const term = data.term ? Array.from(stripPunct(mode === 'TC' ? toTC(data.term) : toSC(data.term))) : [];
    if (term.length) {
        const idxMap = [];
        const bare = [];
        chars.forEach((ch, i) => { if (!/[\s\p{P}\p{S}]/u.test(ch)) { bare.push(ch); idxMap.push(i); } });
        for (let i = 0; i + term.length <= bare.length; i++) {
            if (term.every((c, j) => bare[i + j] === c)) {
                for (let j = 0; j < term.length; j++) highlight.add(idxMap[i + j]);
                i += term.length - 1;
            }
        }
    }

    let hanziCount = 0;
    rubyContainer.innerHTML = chars.map((ch, idx) => {
        if (HAN_RE.test(ch)) {
            hanziCount++;
            const py = pyArr[idx] || '';
            const cls = highlight.has(idx) ? ' class="kw-highlight"' : '';
            return `<ruby${cls} data-speak="${escapeHtml(ch)}" title="Bấm để nghe">${escapeHtml(ch)}<rt>${escapeHtml(py)}</rt></ruby>`;
        }
        return `<span${highlight.has(idx) ? ' class="kw-highlight"' : ''}>${escapeHtml(ch)}</span>`;
    }).join('');

    const kwBox = $('keywordCheck');
    if (data.term) {
        const shown = mode === 'TC' ? toTC(data.term) : toSC(data.term);
        const ok = highlight.size > 0;
        kwBox.className = `badge ${ok ? 'bg-success-subtle text-success-emphasis' : 'bg-danger-subtle text-danger-emphasis'}`;
        kwBox.innerHTML = `<i class="bi ${ok ? 'bi-check-circle-fill' : 'bi-exclamation-triangle-fill'} me-1"></i>Từ gợi ý: <span lang="${lang}">${escapeHtml(shown)}</span>${ok ? '' : ' (chưa có trong câu)'}`;
    } else {
        kwBox.className = 'badge d-none';
        kwBox.textContent = '';
    }

    $('plainPinyin').textContent = data.pinyin || '';
    const target = data.targetLength ? ` / mục tiêu ${data.targetLength}` : '';
    $('actualLengthBadge').textContent = `${hanziCount} chữ Hán${target}`;
    $('demoBadge').classList.toggle('d-none', !data.isDemo);
    $('vietnameseMeaning').textContent = data.vietnamese || '';
    $('grammarExplanation').innerHTML = sanitizeHtml(data.grammar) || '<span class="text-muted">Không có giải thích.</span>';

    const vocab = Array.isArray(data.vocab) ? data.vocab : [];
    $('vocabTableBody').innerHTML = vocab.length ? vocab.map(v => {
        const word = mode === 'TC' ? toTC(v.hanzi) : toSC(v.hanzi);
        return `
            <tr>
                <td class="fw-bold fs-5" lang="${lang}">${escapeHtml(word)}</td>
                <td class="text-danger">${escapeHtml(v.pinyin)}</td>
                <td class="text-secondary fw-semibold">${escapeHtml(v.hanviet || '-')}</td>
                <td>${escapeHtml(v.meaning)}</td>
                <td class="text-end">
                    <button type="button" class="btn btn-sm btn-light border" data-speak="${escapeHtml(word.replace(/…/g, ''))}" title="Nghe">
                        <i class="bi bi-volume-up"></i>
                    </button>
                </td>
            </tr>`;
    }).join('') : '<tr><td colspan="5" class="text-center text-muted py-3">Không có từ vựng.</td></tr>';

    $('emptyState').classList.add('d-none');
    $('resultCard').classList.remove('d-none');
}

// ===================== Lịch sử =====================
function renderHistoryUI() {
    const history = StorageManager.getHistory();
    $('historyCount').textContent = history.length;
    const container = $('historyListContainer');

    if (!history.length) {
        container.innerHTML = '<p class="text-muted text-center my-4">Chưa có lịch sử câu nào được lưu.</p>';
        return;
    }

    container.innerHTML = history.map(item => `
        <div class="card mb-2 border rounded-3 history-card" data-history-id="${Number(item.id)}">
            <div class="card-body py-2 px-3">
                <div class="d-flex justify-content-between align-items-center small text-muted mb-1 gap-2">
                    <span>Từ khóa: <strong>${escapeHtml(item.keyword)}</strong>${item.isDemo ? ' <span class="badge bg-warning text-dark">Demo</span>' : ''}</span>
                    <span class="d-flex align-items-center gap-2">
                        <span>${escapeHtml(item.createdAt)}</span>
                        <button type="button" class="btn btn-sm btn-link text-danger p-0" data-delete-id="${Number(item.id)}" title="Xóa mục này"><i class="bi bi-x-circle"></i></button>
                    </span>
                </div>
                <div class="fw-bold text-dark fs-5" lang="zh-CN">${escapeHtml(item.sc)}</div>
                <div class="text-muted small" lang="zh-TW">${escapeHtml(item.tc)}</div>
                <div class="small text-secondary">${escapeHtml(item.vietnamese)}</div>
            </div>
        </div>
    `).join('');
}

function loadFromHistory(id) {
    const item = StorageManager.getHistory().find(h => h.id === id);
    if (!item) return;
    // Bảo đảm dữ liệu cũ (phiên bản trước) vẫn đủ trường
    state.currentResult = {
        ...item,
        sc: item.sc || '',
        tc: item.tc || toTC(item.sc || ''),
        grammar: sanitizeHtml(item.grammar || ''),
        vocab: Array.isArray(item.vocab) ? item.vocab : []
    };
    $('keywordInput').value = item.keyword || '';
    SpeechManager.stop();
    renderResultCard(state.currentResult);
    hideModal('historyModal');
}

function exportHistoryToTxt() {
    const history = StorageManager.getHistory();
    if (!history.length) {
        showToast('Không có dữ liệu lịch sử để xuất!');
        return;
    }
    const content = history.map((item, i) => {
        const vocab = (item.vocab || []).map(v =>
            `     - ${v.hanzi}${toTC(v.hanzi) !== v.hanzi ? ' / ' + toTC(v.hanzi) : ''} (${v.pinyin}) [${v.hanviet || '-'}]: ${v.meaning}`
        ).join('\n');
        return `${i + 1}. [${item.createdAt}] Từ khóa: ${item.keyword}\n` +
            `   Giản thể: ${item.sc}\n` +
            `   Phồn thể: ${item.tc}\n` +
            `   Pinyin: ${item.pinyin}\n` +
            `   Nghĩa: ${item.vietnamese}\n` +
            (vocab ? `   Từ vựng:\n${vocab}\n` : '') +
            '--------------------------------------------------';
    }).join('\n');

    const blob = new Blob(['﻿' + content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lich-su-hoc-tieng-trung.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
