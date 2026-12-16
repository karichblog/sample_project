// Logic chính của ứng dụng Tạo Câu Tiếng Trung AI
// Mọi thành phần (radio hệ chữ, nút chuyển Giản/Phồn ở kết quả, nhãn nút đọc, cookie)
// đều đi qua một trạng thái chung `state` để luôn thống nhất.

const state = {
    displayMode: 'SC',   // 'SC' (Giản thể) | 'TC' (Phồn thể)
    currentResult: null,
    localDict: [],          // Từ điển gợi ý (dict-sample.json + các từ có trong sentences.js)
    db: { meta: {}, words: {}, items: [] },
    tcToSc: new Map(),      // từ Phồn thể / cách viết Đài Loan (軟體) -> từ Giản thể (软件)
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
let converterTwCharToCn = (s) => s;   // Phồn -> Giản từng chữ (không đổi cụm từ, giữ nguyên độ dài)
let openccReady = false;
try {
    if (window.OpenCC && typeof OpenCC.Converter === 'function') {
        converterToTC = OpenCC.Converter({ from: 'cn', to: 'twp' });
        converterToSC = OpenCC.Converter({ from: 'twp', to: 'cn' });
        converterTwCharToCn = OpenCC.Converter({ from: 'tw', to: 'cn' });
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
            const cleaned = raw.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
            const zh = state.tcToSc.get(cleaned) || toSC(cleaned);
            const entry = state.localDict.find(i => i.sc === zh) || null;
            const isSentence = !entry && (hanCount > 4 || /[，。！？；,.!?;]/.test(raw));
            return { zh, entry, source: 'han', isSentence };
        }
    }
    const entry = exactDictLookup(raw);
    if (entry) return { zh: entry.sc, entry, source: 'dict', isSentence: false };
    // Tra CVDICT (122.000+ từ) theo nghĩa tiếng Việt / pinyin
    const hit = cvSearchViPinyin(raw)[0];
    if (hit) return { zh: hit.sc, entry: hit, source: 'cvdict', isSentence: false };
    return { zh: '', entry: null, source: '', isSentence: false };
}

// Pinyin cho câu Phồn thể: pinyin-pro đọc sai nhiều chữ đa âm ở dạng Phồn thể (還, 長, 乾…),
// nên đổi sang Giản thể TỪNG CHỮ (giữ nguyên độ dài, 軟體 -> 软体) rồi mới lấy pinyin theo ngữ cảnh.
function tcCharsToSC(text) {
    const sc = openccReady ? converterTwCharToCn(text) : text;
    return Array.from(sc).length === Array.from(text).length ? sc : text;
}
function pinyinPerCharTC(text) { return pinyinPerChar(tcCharsToSC(text)); }
function pinyinSentenceTC(text) { return pinyinSentence(tcCharsToSC(text)); }

function pinyinForMode(result, mode) {
    if (mode === 'TC') return result.pinyinTC || pinyinSentenceTC(result.tc || '');
    return result.pinyin || pinyinSentence(result.sc || '');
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
    setTimeout(loadCvdict, 300);   // nạp từ điển lớn sau, không làm chậm lần mở trang
});

// ===================== Từ điển CVDICT (data/cvdict.js – Phong Phan, CC BY-SA 4.0) =====================
const CV = { state: 'idle', trad: [], simp: [], py: [], mean: [], bySimp: new Map(), byTrad: new Map(), pyN: null, meanN: null, simpBlob: '' };

function loadCvdict() {
    if (CV.state !== 'idle') return;
    if (window.CVDICT_DATA) return parseCvdict();
    CV.state = 'loading';
    updateCvStatus();
    const s = document.createElement('script');
    s.src = 'data/cvdict.js';
    s.onload = parseCvdict;
    s.onerror = () => { CV.state = 'error'; updateCvStatus(); };
    document.body.appendChild(s);
}

function parseCvdict() {
    try {
        const lines = String(window.CVDICT_DATA || '').split('\n');
        lines.forEach(line => {
            const [t, s, py, mean] = line.split('\t');
            if (!t || mean === undefined) return;
            const i = CV.trad.length;
            const simp = s || t;
            CV.trad.push(t); CV.simp.push(simp); CV.py.push(py); CV.mean.push(mean);
            if (!CV.bySimp.has(simp)) CV.bySimp.set(simp, []);
            CV.bySimp.get(simp).push(i);
            if (!CV.byTrad.has(t)) CV.byTrad.set(t, []);
            CV.byTrad.get(t).push(i);
        });
        CV.simpBlob = '\n' + CV.simp.join('\n') + '\n';
        delete window.CVDICT_DATA;
        CV.state = 'ready';
        buildCvNormIndex();
    } catch (e) {
        console.warn('Lỗi đọc CVDICT:', e);
        CV.state = 'error';
    }
    updateCvStatus();
}

// Chuẩn hóa pinyin/nghĩa để tìm không dấu – làm dần từng phần để trang không bị khựng
function buildCvNormIndex() {
    const n = CV.trad.length;
    const pyN = new Array(n), meanN = new Array(n);
    let i = 0;
    const step = () => {
        const end = Math.min(n, i + 4000);
        for (; i < end; i++) {
            pyN[i] = normalizeSearch(CV.py[i]);
            meanN[i] = CV.mean[i].split('/').slice(0, 4).map(m => normalizeSearch(m.replace(/\(.*?\)/g, '')));
        }
        if (i < n) setTimeout(step, 0);
        else { CV.pyN = pyN; CV.meanN = meanN; updateCvStatus(); }
    };
    step();
}

function updateCvStatus() {
    const el = $('cvdictStatus');
    if (!el) return;
    const msg = {
        idle: 'Từ điển CVDICT: chưa nạp.',
        loading: 'Từ điển CVDICT: đang tải (≈10 MB, chỉ tải một lần)…',
        error: 'Không tải được data/cvdict.js – chạy tools/build_cvdict.py để tạo file. Trang vẫn dùng từ điển mẫu.',
        ready: `Từ điển CVDICT: ${CV.trad.length.toLocaleString('vi-VN')} từ${CV.pyN ? '' : ' (đang lập chỉ mục tìm không dấu…)'}.`
    }[CV.state];
    el.textContent = msg;
}

function cvShortMeaning(mean) {
    const out = [];
    for (const m of String(mean || '').split('/')) {
        const low = m.trim().toLowerCase();
        if (!low || /^(cl:|lt:|lượng từ|biến thể|dạng cổ|xem )/.test(low)) continue;
        out.push(m.trim());
        if (out.length >= 2) break;
    }
    const text = out.join('; ');
    return text.length > 70 ? text.slice(0, 69) + '…' : text;
}

function cvEntry(i) {
    return { sc: CV.simp[i], tc: CV.trad[i], pinyin: CV.py[i], hv: '', vi: cvShortMeaning(CV.mean[i]), fromCv: true, count: (state.byWord.get(CV.simp[i]) || []).length };
}

// Ưu tiên từ thường hơn tên riêng / họ / biến thể
function cvRankIdx(idxs) {
    const score = (i) => (/^[A-Z]/.test(CV.py[i]) ? 10 : 0) + (/^(họ |tên |biến thể|dạng cổ)/i.test(CV.mean[i]) ? 5 : 0);
    return [...idxs].sort((a, b) => score(a) - score(b));
}

function cvLookup(word) {
    if (CV.state !== 'ready' || !word) return null;
    const idxs = CV.bySimp.get(word) || CV.byTrad.get(word);
    return idxs ? cvEntry(cvRankIdx(idxs)[0]) : null;
}

function cvCommonness(word) {
    let count = 0, pos = 0;
    while ((pos = CV.simpBlob.indexOf(word, pos)) !== -1 && count < 5000) { count++; pos += word.length; }
    return count;
}

// Tìm theo chữ Hán: từ bắt đầu bằng chuỗi nhập (Giản hoặc Phồn)
function cvSearchHan(query, limit = 5) {
    if (CV.state !== 'ready') return [];
    const q = stripPunct(query);
    if (!q) return [];
    const exact = CV.bySimp.get(q) || CV.byTrad.get(q) || [];
    const hits = new Set(cvRankIdx(exact).slice(0, 1));
    const pref = [];
    for (let i = 0; i < CV.simp.length && pref.length < 400; i++) {
        if ((CV.simp[i].startsWith(q) || CV.trad[i].startsWith(q)) && !/^[A-Z]/.test(CV.py[i])) pref.push(i);
    }
    pref.sort((a, b) => CV.simp[a].length - CV.simp[b].length || cvCommonness(CV.simp[b]) - cvCommonness(CV.simp[a]));
    pref.forEach(i => hits.add(i));
    const seen = new Set();
    return [...hits].filter(i => !seen.has(CV.simp[i]) && seen.add(CV.simp[i])).slice(0, limit).map(cvEntry);
}

// Tìm theo nghĩa tiếng Việt hoặc pinyin (không dấu, khớp chính xác), phù hợp nhất trước
function cvSearchViPinyin(query, limit = 5) {
    if (CV.state !== 'ready' || !CV.pyN) return [];
    const q = normalizeSearch(query);
    if (!q || q.length < 2) return [];
    const best = new Map();
    for (let i = 0; i < CV.simp.length; i++) {
        if (/^[A-Z]/.test(CV.py[i])) continue;
        let pos = -1;
        if (CV.pyN[i] === q) pos = 0;
        else {
            const k = CV.meanN[i].indexOf(q);
            if (k !== -1) pos = k;
        }
        if (pos !== -1) {
            const w = CV.simp[i];
            if (!best.has(w) || pos < best.get(w).pos) best.set(w, { i, pos });
        }
    }
    return [...best.entries()]
        .map(([w, v]) => ({ w, ...v, single: Array.from(w).length === 1, has: state.byWord.has(w) }))
        .sort((a, b) => (b.has - a.has) || (a.pos - b.pos) || (a.single - b.single) || (cvCommonness(b.w) - cvCommonness(a.w)))
        .slice(0, limit)
        .map(x => cvEntry(x.i));
}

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
        let it;
        if (row.length >= 8) {
            // Format 2: [từ, ngữ cảnh, độ dài, câu Giản, câu Phồn, nghĩa, ngữ pháp, [[giản, phồn, pinyin, HV, nghĩa]], từ khóa Phồn, tự chuyển?]
            const [w, c, L, sc, tc, v, g, vo, wt, ta] = row;
            if (!w || !sc) return;
            it = {
                w, c, L, s: sc, t: tc || toTC(sc), wt: wt || toTC(w), ta: !!ta || !tc, v: v || '', g: g || '',
                vo: (vo || []).map(([hanzi, hanziTC, pinyin, hanviet, meaning]) =>
                    ({ hanzi, hanziTC: hanziTC || toTC(hanzi), pinyin: pinyin || '', hanviet: hanviet || '', meaning: meaning || '' }))
            };
        } else {
            // Format cũ (chỉ có Giản thể): [từ, ngữ cảnh, độ dài, câu, nghĩa, ngữ pháp, [[từ, HV, nghĩa]]]
            const [w, c, L, sc, v, g, vo] = row;
            if (!w || !sc) return;
            it = {
                w: toSC(w), c, L, s: sc, t: toTC(sc), wt: toTC(w), ta: true, v: v || '', g: g || '',
                vo: (vo || []).map(([hanzi, hanviet, meaning]) =>
                    ({ hanzi, hanziTC: toTC(hanzi), pinyin: '', hanviet: hanviet || '', meaning: meaning || '' }))
            };
        }
        it.n = hanLength(it.s);
        items.push(it);
    });
    state.db = { meta: raw.meta || {}, words: raw.words || {}, items };
    state.byWord = new Map();
    state.tcToSc = new Map();
    items.forEach(it => {
        if (!state.byWord.has(it.w)) state.byWord.set(it.w, []);
        state.byWord.get(it.w).push(it);
        if (it.wt && it.wt !== it.w) state.tcToSc.set(it.wt, it.w);
    });
}

// Gộp các từ có trong sentences.js vào từ điển gợi ý (để tìm bằng tiếng Việt / Pinyin / Hán Việt)
function mergeDbWordsIntoDict() {
    const bySc = new Map(state.localDict.map(i => [i.sc, i]));
    Object.entries(state.db.words || {}).forEach(([sc, info]) => {
        const arr = Array.isArray(info) ? info : [];
        // Format 2: [phồn thể, pinyin, HV, nghĩa]; format cũ: [pinyin, HV, nghĩa]
        const [tc, pinyin, hv, vi] = (state.db.meta.format >= 2) ? arr : [toTC(sc), ...arr];
        if (tc && tc !== sc) state.tcToSc.set(tc, sc);
        let item = bySc.get(sc);
        if (!item) {
            item = { sc, tc: tc || toTC(sc), pinyin: pinyin || pinyinSentence(sc), hv: hv || '', vi: vi || '' };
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
    let acTimer = null;
    keywordInput.addEventListener('input', (e) => {
        clearTimeout(acTimer);
        const v = e.target.value.trim();
        acTimer = setTimeout(() => handleDictionaryAutocomplete(v), 150);
    });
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

    // ----- Danh sách chờ tạo câu -----
    $('addPendingBtn').addEventListener('click', () => {
        const r = state.currentResult;
        if (!r) return;
        const word = pendingWordOf(r);
        const list = StorageManager.getPending();
        if (!list.some(w => toSC(w) === toSC(word))) list.push(word);
        StorageManager.savePending(list);
        renderPendingUI();
        updateAddPendingBtn(r);
        showToast(`Đã thêm "${word}" vào danh sách chờ (${list.length} từ). Tải file trong Cài đặt.`);
    });
    $('pendingList').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-remove-pending]');
        if (!btn) return;
        StorageManager.savePending(StorageManager.getPending().filter(w => w !== btn.dataset.removePending));
        renderPendingUI();
        if (state.currentResult) updateAddPendingBtn(state.currentResult);
    });
    $('clearPendingBtn').addEventListener('click', () => {
        if (!StorageManager.getPending().length || !confirm('Xóa toàn bộ danh sách chờ?')) return;
        StorageManager.savePending([]);
        renderPendingUI();
        if (state.currentResult) updateAddPendingBtn(state.currentResult);
    });
    $('copyPendingBtn').addEventListener('click', async () => {
        const list = StorageManager.getPending();
        if (!list.length) return showToast('Danh sách chờ đang trống.');
        showToast(await copyToClipboard(list.join('\n')) ? `Đã sao chép ${list.length} từ – dán vào cuối tools/words.txt.` : 'Không sao chép được.');
    });
    $('downloadPendingBtn').addEventListener('click', () => {
        const list = StorageManager.getPending();
        if (!list.length) return showToast('Danh sách chờ đang trống.');
        const content = '# Từ cần tạo câu – chạy: python3 tools/add_words.py --file words-them.txt\n' + list.join('\n') + '\n';
        const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url; a.download = 'words-them.txt';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    renderPendingUI();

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
        const content = `${textForMode(r, state.displayMode)}\n${pinyinForMode(r, state.displayMode)}\n${r.vietnamese}`;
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
    // Bổ sung từ CVDICT (122.000+ từ) khi từ điển mẫu chưa đủ
    if (matches.length < 5 && CV.state === 'ready') {
        const have = new Set(matches.map(m => m.sc));
        const extra = hasHan ? cvSearchHan(query, 5) : cvSearchViPinyin(query, 5);
        extra.forEach(e => { if (matches.length < 5 && !have.has(e.sc)) { have.add(e.sc); matches.push(e); } });
    }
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
                    <span class="text-danger">(${escapeHtml(m.pinyin)})</span>${m.hv ? ` – <em>${escapeHtml(m.hv)}</em>` : ''}
                    ${m.fromCv ? '<span class="badge bg-light text-secondary border" title="Từ điển CVDICT">CVDICT</span>' : ''}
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
        showToast(`Chưa có câu AI cho "${resolved.zh}". Bấm "Thêm vào danh sách chờ" để tạo câu AI cho từ này sau.`);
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
        chineseTC: it.t,
        termTC: it.wt,
        autoTC: it.ta,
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
    // Câu Phồn thể: dùng bản AI viết theo cách nói Đài Loan; không có thì chuyển bằng OpenCC
    const tc = data.chineseTC ? String(data.chineseTC).trim() : toTC(sc);
    const generatedPinyin = pinyinSentence(sc);
    const vocab = (Array.isArray(data.vocab) ? data.vocab : [])
        .filter(v => v && v.hanzi)
        .map(v => {
            const hanzi = toSC(String(v.hanzi));
            const cv = (!v.meaning || !v.pinyin) ? cvLookup(hanzi) : null;
            return {
                hanzi,
                hanziTC: String(v.hanziTC || toTC(hanzi)),
                pinyin: String(v.pinyin || (cv && cv.pinyin) || pinyinSentence(hanzi)),
                hanviet: String(v.hanviet || ''),
                meaning: String(v.meaning || (cv && cv.vi) || '')
            };
        });

    const term = toSC(String(data.keyword_zh || '').trim());
    const termTC = data.termTC ? String(data.termTC) : (state.db.words[term] && state.db.meta.format >= 2 ? state.db.words[term][0] : toTC(term));

    return {
        keyword,
        term,
        termIncluded: term ? containsTerm(sc, term) : false,
        termTC,
        sc,
        tc,
        autoTC: data.chineseTC ? !!data.autoTC : true,
        pinyin: String(data.pinyin || generatedPinyin || ''),
        pinyinTC: pinyinSentenceTC(tc),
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
            pinyin: entry ? entry.pinyin : ((cvLookup(w) || {}).pinyin || pinyinSentence(w)),
            hanviet: entry ? entry.hv : '',
            meaning: entry ? entry.vi : ((cvLookup(w) || {}).vi || '(chưa có nghĩa – thêm vào tools/words.txt)')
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

// ===================== Danh sách chờ tạo câu =====================
// Từ dùng để ghi vào words.txt: giữ cách viết chữ Hán người dùng nhập (vd 軟體), nhập tiếng Việt thì dùng từ đã tra được
function pendingWordOf(r) {
    const kw = String(r.keyword || '').trim();
    return HAN_RE.test(kw) && !/[A-Za-zÀ-ỹ]/.test(kw) ? kw.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '') : (r.term || kw);
}

function updateAddPendingBtn(r) {
    const btn = $('addPendingBtn');
    const show = !!r && (r.source === 'template' || r.isDemo) && !!r.term;
    btn.classList.toggle('d-none', !show);
    if (!show) return;
    const inList = StorageManager.getPending().some(w => toSC(w) === toSC(pendingWordOf(r)));
    btn.disabled = inList;
    btn.innerHTML = inList
        ? '<i class="bi bi-check-circle me-1"></i>Đã có trong danh sách chờ'
        : '<i class="bi bi-plus-circle me-1"></i>Thêm vào danh sách chờ';
}

function renderPendingUI() {
    const list = StorageManager.getPending();
    $('pendingCount').textContent = list.length;
    $('pendingList').innerHTML = list.length
        ? list.map(w => `<span class="badge rounded-pill text-bg-light border fw-normal fs-6" lang="zh">${escapeHtml(w)}
            <button type="button" class="btn btn-sm p-0 ms-1 text-danger" data-remove-pending="${escapeHtml(w)}" title="Bỏ">&times;</button></span>`).join('')
        : '<span class="text-muted">Chưa có. Khi gặp từ chưa có câu mẫu (nhãn "Câu khung"), bấm "Thêm vào danh sách chờ".</span>';
}

// ===================== Hiển thị kết quả =====================
function renderResultCard(data) {
    const mode = state.displayMode;
    const lang = mode === 'TC' ? 'zh-TW' : 'zh-CN';
    const text = textForMode(data, mode);

    // Pinyin từng chữ (bản Phồn thể: đổi từng chữ sang Giản thể rồi mới lấy pinyin để đọc đúng chữ đa âm)
    const chars = Array.from(text || '');
    const pyArr = mode === 'TC' ? pinyinPerCharTC(text) : pinyinPerChar(data.sc || '');

    const rubyContainer = $('rubyOutput');
    rubyContainer.setAttribute('lang', lang);

    // Đánh dấu vị trí từ/câu gợi ý trong câu (bỏ qua dấu câu khi so khớp)
    const highlight = new Set();
    const termShown = data.term ? (mode === 'TC' ? (data.termTC || toTC(data.term)) : toSC(data.term)) : '';
    const term = termShown ? Array.from(stripPunct(termShown)) : [];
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
        const shown = termShown;
        const ok = highlight.size > 0;
        kwBox.className = `badge ${ok ? 'bg-success-subtle text-success-emphasis' : 'bg-danger-subtle text-danger-emphasis'}`;
        kwBox.innerHTML = `<i class="bi ${ok ? 'bi-check-circle-fill' : 'bi-exclamation-triangle-fill'} me-1"></i>Từ gợi ý: <span lang="${lang}">${escapeHtml(shown)}</span>${ok ? '' : ' (chưa có trong câu)'}`;
    } else {
        kwBox.className = 'badge d-none';
        kwBox.textContent = '';
    }

    $('plainPinyin').textContent = pinyinForMode(data, mode);
    const target = data.targetLength ? ` / mục tiêu ${data.targetLength}` : '';
    $('actualLengthBadge').textContent = `${hanziCount} chữ Hán${target}`;
    const sourceBadge = $('demoBadge');
    if (data.source === 'template' || data.isDemo) {
        sourceBadge.className = 'badge bg-warning text-dark';
        sourceBadge.textContent = 'Câu khung';
        sourceBadge.title = 'Từ này chưa có trong data/sentences.js';
    } else {
        sourceBadge.className = 'badge bg-info-subtle text-info-emphasis';
        const autoTC = mode === 'TC' && data.autoTC;
        sourceBadge.textContent = autoTC ? 'AI local · Phồn thể tự chuyển' : 'AI local · chưa kiểm duyệt';
        sourceBadge.title = (data.contextCode ? `Ngữ cảnh: ${CONTEXT_LABELS[data.contextCode] || data.contextCode}. ` : '')
            + (autoTC ? 'Bản Phồn thể được chuyển tự động từ bản Giản thể (AI chưa viết riêng).' : 'Bản Giản thể và Phồn thể đều do AI local viết.');
    }
    const isCurrentCandidates = state.candidates.length > 1 && state.currentResult === data;
    $('nextSentenceBtn').classList.toggle('d-none', !isCurrentCandidates);
    $('nextSentenceBtn').title = isCurrentCandidates ? `Câu khác (${state.candIndex + 1}/${state.candidates.length})` : '';
    updateAddPendingBtn(data);
    $('vietnameseMeaning').textContent = data.vietnamese || '';
    $('grammarExplanation').innerHTML = sanitizeHtml(data.grammar) || '<span class="text-muted">Không có giải thích.</span>';

    const vocab = Array.isArray(data.vocab) ? data.vocab : [];
    $('vocabTableBody').innerHTML = vocab.length ? vocab.map(v => {
        const word = mode === 'TC' ? (v.hanziTC || toTC(v.hanzi)) : toSC(v.hanzi);
        const vPinyin = mode === 'TC' && v.hanziTC && v.hanziTC !== toTC(v.hanzi) ? pinyinSentenceTC(v.hanziTC) : v.pinyin;
        return `
            <tr>
                <td class="fw-bold fs-5" lang="${lang}">${escapeHtml(word)}</td>
                <td class="text-danger">${escapeHtml(vPinyin)}</td>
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
            (item.pinyinTC && item.pinyinTC !== item.pinyin ? `   Pinyin (Phồn thể): ${item.pinyinTC}\n` : '') +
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
