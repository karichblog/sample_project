// Logic chính của ứng dụng Tạo Câu Tiếng Trung AI
// Mọi thành phần (radio hệ chữ, nút chuyển Giản/Phồn ở kết quả, nhãn nút đọc, cookie)
// đều đi qua một trạng thái chung `state` để luôn thống nhất.

const state = {
    displayMode: 'SC',   // 'SC' (Giản thể) | 'TC' (Phồn thể)
    currentResult: null,
    localDict: [],          // Từ điển gợi ý (dict-sample.json + các từ có trong sentences.js)
    db: { meta: {}, words: {}, items: [] },
    byWord: new Map(),      // từ (Giản thể) -> danh sách câu
    candidates: [],         // Các câu phù hợp với lần tạo gần nhất (dùng cho nút "Câu khác")
    candIndex: 0,
    lastRequest: null,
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
        const py = pinyinPro.pinyin(text, { toneType: 'symbol', type: 'string', nonZh: 'consecutive' })
            .replace(/\s+([，。！？、；：,.!?;:”」』）)])/g, '$1')   // bỏ khoảng trắng trước dấu câu
            .replace(/([“「『（(])\s+/g, '$1')
            .replace(/\s{2,}/g, ' ')
            .trim();
        return py.charAt(0).toUpperCase() + py.slice(1);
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
    loadSentenceDb();
    initSettingsUI();
    initEventListeners();
    renderHistoryUI();
    await loadLocalDictionary();
});

// ===================== Dữ liệu câu do AI local tạo (data/sentences.js) =====================
const CONTEXT_LABELS = {
    daily: 'Giao tiếp hàng ngày', travel: 'Du lịch & Ẩm thực', office: 'Công sở & Kinh doanh',
    formal: 'Văn viết & Học thuật', social: 'Tình cảm & Mạng xã hội'
};

function hanLength(text) {
    return (String(text || '').match(/\p{Script=Han}/gu) || []).length;
}

function loadSentenceDb() {
    const raw = window.SENTENCE_DB;
    if (!raw || !Array.isArray(raw.items)) {
        console.warn('Chưa có data/sentences.js – hãy chạy tools/gen_sentences.py rồi tools/export_sentences.py');
        return;
    }
    const items = [];
    raw.items.forEach(row => {
        // [từ, ngữ cảnh, độ dài mục tiêu, câu (Giản thể), nghĩa TV, ngữ pháp, [[từ vựng, Hán Việt, nghĩa], ...]]
        const [w, c, L, sc, v, g, vo] = row;
        if (!w || !sc) return;
        items.push({
            w: toSC(w), c, L, s: sc, v: v || '', g: g || '',
            vo: (vo || []).map(([hanzi, hanviet, meaning]) => ({ hanzi, hanviet: hanviet || '', meaning: meaning || '' })),
            n: hanLength(sc)
        });
    });
    state.db = { meta: raw.meta || {}, words: raw.words || {}, items };
    state.byWord = new Map();
    items.forEach(it => {
        if (!state.byWord.has(it.w)) state.byWord.set(it.w, []);
        state.byWord.get(it.w).push(it);
    });
}

// Gộp các từ có trong sentences.js vào từ điển gợi ý (để tìm bằng tiếng Việt / Pinyin / Hán Việt)
function mergeDbWordsIntoDict() {
    const bySc = new Map(state.localDict.map(i => [i.sc, i]));
    Object.entries(state.db.words || {}).forEach(([sc, info]) => {
        const [pinyin, hv, vi] = Array.isArray(info) ? info : [];
        let item = bySc.get(sc);
        if (!item) {
            item = { sc, tc: toTC(sc), pinyin: pinyin || pinyinSentence(sc), hv: hv || '', vi: vi || '' };
            state.localDict.push(item);
            bySc.set(sc, item);
        }
        item._vi = normalizeSearch(item.vi);
        item._py = normalizeSearch(item.pinyin);
        item._hv = normalizeSearch(item.hv);
    });
    state.localDict.forEach(item => { item.count = (state.byWord.get(item.sc) || []).length; });
}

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
    mergeDbWordsIntoDict();
    updateDataStatusBadge();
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
    updateDataStatusBadge();
}

function fillSettingsModal() {
    const s = StorageManager.getSettings();
    $('fontSizeSlider').value = s.fontSize;
    $('fontSizeVal').textContent = `${s.fontSize}px`;
}

function applyFontSize(px) {
    document.documentElement.style.setProperty('--hanzi-size', `${px}px`);
}

function updateDataStatusBadge() {
    const n = state.db.items.length;
    const words = state.byWord.size;
    const badge = $('dataStatusBadge');
    badge.textContent = n ? `AI local: ${n.toLocaleString('vi-VN')} câu · ${words.toLocaleString('vi-VN')} từ` : 'Chưa có dữ liệu câu AI';
    badge.className = `badge rounded-pill ${n ? 'bg-success' : 'bg-warning text-dark'}`;
    const m = state.db.meta || {};
    badge.title = n ? `Tạo bằng ${m.model || 'Ollama'}${m.generated ? ' · cập nhật ' + m.generated : ''}` : 'Chạy tools/gen_sentences.py để tạo dữ liệu';
    const info = $('dataInfo');
    if (info) {
        info.innerHTML = n
            ? `Có <b>${n.toLocaleString('vi-VN')}</b> câu mẫu cho <b>${words.toLocaleString('vi-VN')}</b> từ, tạo bằng <b>${escapeHtml(m.model || 'AI local')}</b>${m.generated ? ' (cập nhật ' + escapeHtml(m.generated) + ')' : ''}.`
            : 'Chưa có dữ liệu. Xem hướng dẫn trong <code>tools/README.md</code>.';
    }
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
    $('saveSettingsBtn').addEventListener('click', () => {
        const fontSize = parseInt($('fontSizeSlider').value, 10);
        StorageManager.saveSettings({ fontSize });
        applyFontSize(fontSize);
        settingsSaved = true;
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
    $('nextSentenceBtn').addEventListener('click', showNextCandidate);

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
                    ${m.count ? `<span class="badge bg-success-subtle text-success-emphasis" title="Số câu mẫu AI">${m.count} câu</span>` : ''}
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
    StorageManager.saveSettings({ length: targetLength, context });
    $('dictQuickBox').classList.add('d-none');
    SpeechManager.stop();

    const resolved = resolveKeyword(keyword);
    if (!resolved.zh) {
        showToast(`Chưa hiểu "${keyword}". Hãy nhập bằng chữ Hán (ví dụ: 时间 / 時間) hoặc chọn một từ trong gợi ý từ điển.`);
        return;
    }

    // 1) Câu do AI local tạo sẵn trong data/sentences.js
    const list = findSentenceCandidates(resolved.zh);
    let data;
    if (list.length) {
        state.candidates = rankCandidates(list, context, targetLength);
        state.candIndex = 0;
        data = candidateToData(state.candidates[0], resolved.zh);
    } else {
        // 2) Chưa có dữ liệu cho từ này -> câu khung có chứa từ gợi ý
        state.candidates = [];
        state.candIndex = 0;
        data = buildFallbackDemo(keyword, resolved, targetLength);
        showToast(`Chưa có câu AI cho "${resolved.zh}". Thêm từ này vào tools/words.txt rồi chạy lại script để có câu tự nhiên hơn.`);
    }
    state.lastRequest = { keyword, targetLength, context };
    commitResult(keyword, data, { source: list.length ? 'ai' : 'template', targetLength, context });
}

// Câu chứa đúng từ gợi ý: ưu tiên câu được tạo riêng cho từ đó, sau đó tới mọi câu có chứa từ
function findSentenceCandidates(zh) {
    const exact = state.byWord.get(zh) || [];
    if (exact.length) return exact;
    return state.db.items.filter(it => containsTerm(it.s, zh));
}

// Sắp xếp: đúng ngữ cảnh trước, độ dài gần mục tiêu nhất trước (thêm chút ngẫu nhiên để đổi câu)
function rankCandidates(list, context, targetLength) {
    return list
        .map(it => ({ it, d: (it.c === context ? 0 : 1000) + Math.abs(it.n - targetLength) + Math.random() * 0.9 }))
        .sort((a, b) => a.d - b.d)
        .map(x => x.it);
}

function candidateToData(it, zh) {
    return {
        keyword_zh: zh,
        chinese: it.s,
        vietnamese: it.v,
        grammar: it.g,
        vocab: it.vo,
        contextCode: it.c
    };
}

function showNextCandidate() {
    if (state.candidates.length < 2 || !state.lastRequest) return;
    state.candIndex = (state.candIndex + 1) % state.candidates.length;
    const zh = state.currentResult ? state.currentResult.term : '';
    const { keyword, targetLength, context } = state.lastRequest;
    SpeechManager.stop();
    commitResult(keyword, candidateToData(state.candidates[state.candIndex], zh), { source: 'ai', targetLength, context });
}

function commitResult(keyword, data, meta) {
    state.currentResult = buildResult(keyword, data, meta);
    StorageManager.addHistoryItem(state.currentResult);
    renderHistoryUI();
    renderResultCard(state.currentResult);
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
        source: meta.source || 'ai',
        isDemo: meta.source === 'template',
        targetLength: meta.targetLength,
        context: meta.context,
        contextCode: data.contextCode || ''
    };
}

// Câu khung dự phòng khi từ chưa có trong data/sentences.js: luôn ghép đúng từ/câu gợi ý vào mẫu câu theo độ dài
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
    const note = ' (Câu khung – chưa có câu AI cho từ này)';
    const w = resolved.zh;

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
            meaning: entry ? entry.vi : '(chưa có nghĩa – thêm vào tools/words.txt)'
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
    const sourceBadge = $('demoBadge');
    if (data.source === 'template' || data.isDemo) {
        sourceBadge.className = 'badge bg-warning text-dark';
        sourceBadge.textContent = 'Câu khung';
        sourceBadge.title = 'Từ này chưa có trong data/sentences.js';
    } else {
        sourceBadge.className = 'badge bg-info-subtle text-info-emphasis';
        sourceBadge.textContent = 'AI local · chưa kiểm duyệt';
        sourceBadge.title = data.contextCode ? `Ngữ cảnh: ${CONTEXT_LABELS[data.contextCode] || data.contextCode}` : '';
    }
    const isCurrentCandidates = state.candidates.length > 1 && state.currentResult === data;
    $('nextSentenceBtn').classList.toggle('d-none', !isCurrentCandidates);
    $('nextSentenceBtn').title = isCurrentCandidates ? `Câu khác (${state.candIndex + 1}/${state.candidates.length})` : '';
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
                    <span>Từ khóa: <strong>${escapeHtml(item.keyword)}</strong>${item.isDemo ? ' <span class="badge bg-warning text-dark">Câu khung</span>' : ''}</span>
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
    state.candidates = [];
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
