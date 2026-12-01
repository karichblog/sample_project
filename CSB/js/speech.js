// Bộ đọc Web Speech API chuẩn Bắc Kinh (zh-CN) & Đài Bắc (zh-TW)
const SpeechManager = {
    synth: ('speechSynthesis' in window) ? window.speechSynthesis : null,
    voices: [],

    get supported() {
        return !!this.synth && typeof window.SpeechSynthesisUtterance !== 'undefined';
    },

    init() {
        if (!this.supported) return;
        const loadVoices = () => { this.voices = this.synth.getVoices() || []; };
        loadVoices();
        if ('onvoiceschanged' in this.synth) {
            this.synth.addEventListener('voiceschanged', loadVoices);
        }
    },

    normLang(lang) {
        return (lang || '').replace('_', '-').toLowerCase();
    },

    // Tìm giọng đọc tốt nhất theo vùng miền
    getBestVoice(mode) {
        if (!this.supported) return null;
        if (!this.voices.length) this.voices = this.synth.getVoices() || [];
        const vs = this.voices;
        const is = (v, code) => this.normLang(v.lang) === code;

        if (mode === 'TC') {
            return vs.find(v => is(v, 'zh-tw') && /HsiaoChen|HsiaoYu|Mei-Jia|Meijia/i.test(v.name)) ||
                   vs.find(v => is(v, 'zh-tw') && /Google/i.test(v.name)) ||
                   vs.find(v => is(v, 'zh-tw')) ||
                   vs.find(v => this.normLang(v.lang).startsWith('zh')) || null;
        }
        return vs.find(v => is(v, 'zh-cn') && /Xiaoxiao|Yunxi|Tingting|Ting-Ting/i.test(v.name)) ||
               vs.find(v => is(v, 'zh-cn') && /Google/i.test(v.name)) ||
               vs.find(v => is(v, 'zh-cn')) ||
               vs.find(v => this.normLang(v.lang).startsWith('zh')) || null;
    },

    stop() {
        if (this.supported) this.synth.cancel();
    },

    speak(text, mode = 'SC', rate = 0.95, onStart = null, onEnd = null) {
        if (!text) return;
        if (!this.supported) {
            alert('Trình duyệt của bạn không hỗ trợ đọc giọng nói (Web Speech API).');
            return;
        }

        this.synth.cancel();

        const utterance = new SpeechSynthesisUtterance(text);
        const selectedVoice = this.getBestVoice(mode);
        if (selectedVoice) utterance.voice = selectedVoice;
        utterance.lang = mode === 'TC' ? 'zh-TW' : 'zh-CN';
        utterance.rate = parseFloat(rate) || 0.95;
        utterance.pitch = 1.0;

        utterance.onstart = () => { if (onStart) onStart(); };
        utterance.onend = () => { if (onEnd) onEnd(); };
        utterance.onerror = () => { if (onEnd) onEnd(); };

        this.synth.speak(utterance);
    }
};

SpeechManager.init();
