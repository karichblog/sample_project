// TypeChinese Local — luyện gõ tiếng Trung giản thể / phồn thể.
// Không đăng nhập, không database: dữ liệu câu ở data/sentences.js,
// tiến độ + SRS lưu trong localStorage của trình duyệt.
(function () {
  "use strict";
  var ALL = (window.SENTENCES || []).slice();
  var C = window.ZHConvert;
  var $ = function (id) { return document.getElementById(id);};
  var els = {};
  ["statDone","statAvg","statBest","statTotal","srsBadge","scriptHans","scriptHant","level","topic",
    "showPinyin","autoSpeak","position","progressBar","meta","promptLabel","viText","pinyinText",
    "focusRow","focusText","focusVi","chunks","targetText","unlockRow","unlockLabel","unlockBar",
    "unlockPercent","liveDiff","answer","checkBtn","hintBtn","speakBtn","explainBtn","voiceStatus","prevBtn",
    "nextBtn","shuffleBtn","resultTitle","score","scoreRing","breakdown","scriptBox","optimizedBox",
    "feedbackBox","srsGradeBox","srsGradeHint","explainTitle","explainBody","srsHeadline","srsDue",
    "srsNew","srsLearning","srsMastered","srsStatus","srsNewLimit","srsStartBtn","srsExportBtn",
    "srsImportBtn","srsResetBtn","srsImportFile","search","topicList"].forEach(function (id) { els[id] = $(id);});

  var LS = { stats: "tcl_stats_v1", srs: "tcl_srs_v1", settings: "tcl_settings_v1", srsDay: "tcl_srs_day_v1", completed: "tcl_completed_v1"};
  function load(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v == null? fallback: v;}
    catch (e) { return fallback;}
  }
  function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value));} catch (e) {}}

  var stats = load(LS.stats, { done: 0, totalScore: 0, best: 0});
  var completedIds = load(LS.completed, {});
  var srs = load(LS.srs, {});
  var settings = load(LS.settings, { script: "hans", showPinyin: true, autoSpeak: true, srsNewLimit: 10});

  var state = {
    mode: "copy", // copy | translate | srs
    script: settings.script === "hant"? "hant": "hans",
    queue: [], index: 0,
    unlocked: false, completed: false, scoredThisVisit: false, autoSpoke: false,
    srsTopic: ""
  };

  function esc(s) {
    return String(s == null? "": s).replace(/[&<>"']/g, function (ch) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[ch];
      });
  }
  function targetOf(s) { return state.script === "hant"? (s.hant || s.hans): s.hans;}
  function otherOf(s) { return state.script === "hant"? s.hans: (s.hant || s.hans);}
  function scriptName() { return state.script === "hant"? "phồn thể": "giản thể";}
  function current() { return state.queue[state.index] || null;}

  // ---------- chuẩn hoá & so khớp ----------
  var PUNCT = /[\s，。！？；：、,.!?;:'"“”‘’（）()《》〈〉…—·\-]/g;
  function normalize(text) { return String(text || "").replace(PUNCT, "");}
  function chars(text) { return Array.from(String(text || ""));}
  function levenshtein(a, b) {
    var m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1]? 0: 1));
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[n];
  }
  // Độ khớp theo nghĩa: quy cả hai về giản thể nên gõ đúng phồn thể vẫn khớp cao.
  function matchPercent(answer, s) {
    var a = chars(normalize(C.toHans(answer)));
    var t = chars(normalize(s.hans));
    if (!t.length) return 0;
    if (!a.length) return 0;
    var sim = 1 - levenshtein(a, t) / Math.max(a.length, t.length);
    return Math.max(0, Math.round(sim * 100));
  }

  // ---------- hàng đợi câu ----------
  function filtered() {
    var lv = els.level.value, tp = els.topic.value;
    return ALL.filter(function (s) {
        return (!lv || s.level === lv) && (!tp || s.topic === tp);
      });
  }
  function todayKey() { return new Date().toISOString().slice(0, 10);}
  function srsDay() {
    var d = load(LS.srsDay, { date: todayKey(), newDone: 0});
    if (d.date!== todayKey()) d = { date: todayKey(), newDone: 0};
    return d;
  }
  function buildSrsQueue(topicOnly) {
    var now = Date.now();
    var pool = ALL.filter(function (s) { return!topicOnly || s.topic === topicOnly;});
    var due = pool.filter(function (s) { return srs[s.id] && srs[s.id].due <= now;})
    .sort(function (a, b) { return srs[a.id].due - srs[b.id].due;});
    var limit = Number(settings.srsNewLimit || 10);
    var remain = Math.max(0, limit - srsDay().newDone);
    var fresh = pool.filter(function (s) { return!srs[s.id];}).slice(0, topicOnly? 999: remain);
    return due.concat(fresh);
  }
  function rebuildQueue(keepId) {
    state.queue = state.mode === "srs"? buildSrsQueue(state.srsTopic): filtered();
    state.index = 0;
    if (keepId) {
      var i = state.queue.findIndex(function (s) { return s.id === keepId;});
      if (i >= 0) state.index = i;
    }
    resetVisit();
    render();
  }
  function resetVisit() {
    state.unlocked = false;
    state.completed = false;
    state.scoredThisVisit = false;
    state.autoSpoke = false;
    els.answer.value = "";
    els.resultTitle.textContent = "Chưa chấm";
    els.score.textContent = "—";
    els.scoreRing.style.setProperty("--p", 0);
    els.breakdown.innerHTML = "";
    els.scriptBox.className = "note script-note"; els.scriptBox.innerHTML = "";
    els.optimizedBox.className = "note optimized"; els.optimizedBox.innerHTML = "";
    els.feedbackBox.innerHTML = "";
    els.srsGradeBox.hidden = true;
    els.explainTitle.textContent = "Bấm “Giải thích câu”";
    els.explainBody.innerHTML = "<p class=\"hint\">Phần giải thích gồm ngữ pháp, từng mảnh câu kèm pinyin và nghĩa, cùng nhận xét cách dùng từ giữa giản thể và phồn thể. " +
    "Câu hoàn chỉnh mở khi gõ khớp trên 90%; từ trọng tâm và mảnh câu chỉ hiện khi hoàn thành trọn câu (khớp 100%).</p>";
  }

  // ---------- hiển thị ----------
  function renderStats() {
    els.statDone.textContent = stats.done;
    els.statAvg.textContent = stats.done? Math.round(stats.totalScore / stats.done): "—";
    els.statBest.textContent = stats.done? stats.best: "—";
    els.statTotal.textContent = ALL.length;
  }
  function srsCounts() {
    var now = Date.now(), due = 0, learning = 0, mastered = 0, fresh = 0;
    ALL.forEach(function (s) {
        var r = srs[s.id];
        if (!r) fresh++;
        else if (r.interval >= 21) mastered++;
        else { learning++; if (r.due <= now) due++;}
        if (r && r.interval >= 21 && r.due <= now) due++;
      });
    return { due: due, fresh: fresh, learning: learning, mastered: mastered};
  }
  function renderSrs() {
    var c = srsCounts();
    els.srsDue.textContent = c.due;
    els.srsNew.textContent = c.fresh;
    els.srsLearning.textContent = c.learning;
    els.srsMastered.textContent = c.mastered;
    els.srsBadge.textContent = c.due? String(c.due): "";
    var remain = Math.max(0, Number(settings.srsNewLimit || 10) - srsDay().newDone);
    els.srsHeadline.textContent = c.due? "Hôm nay có " + c.due + " câu đến hạn ôn": "Chưa có câu đến hạn";
    els.srsStatus.textContent = "Hôm nay còn được học tối đa " + remain + " câu mới. Tiến độ SRS lưu ngay trong trình duyệt này, không gửi đi đâu.";
  }
  function maskedTarget(s) {
    return chars(targetOf(s)).map(function (ch) {
        return /[一-鿿]/.test(ch)? "▢": ch;
      }).join("");
  }
  function isLocked() {
    return !state.unlocked;
  }
  function renderLockButtons() {
    var locked = isLocked() || !current();
    els.hintBtn.disabled = locked;
    els.speakBtn.disabled = locked;
    els.hintBtn.textContent = locked ? "🔒 Gợi ý chữ tiếp theo" : "Gợi ý chữ tiếp theo";
    els.speakBtn.textContent = locked ? "🔒 Nghe câu" : "🔊 Nghe câu";
    var tip = locked ? "Khóa đến khi gõ khớp trên 90% hoặc chấm điểm trên 90" : "";
    els.hintBtn.title = tip;
    els.speakBtn.title = tip;
  }
  function lockedFeedback() {
    els.feedbackBox.innerHTML = "🔒 Gợi ý chữ và nghe câu đang khóa. Hãy tự nhớ lại và gõ khớp trên 90% (hoặc chấm điểm trên 90) để mở khóa.";
  }
  function render() {
    renderStats(); renderSrs(); renderTopics();
    document.querySelectorAll(".mode-tab").forEach(function (b) {
        b.classList.toggle("active", b.dataset.mode === state.mode);
      });
    els.scriptHans.classList.toggle("active", state.script === "hans");
    els.scriptHant.classList.toggle("active", state.script === "hant");
    var s = current();
    if (!s) {
      els.position.textContent = "Không có câu";
      els.progressBar.style.width = "0%";
      els.meta.textContent = "";
      els.viText.textContent = state.mode === "srs"
      ? "Chưa có câu đến hạn và đã hết lượt câu mới hôm nay. Hãy tăng giới hạn câu mới hoặc quay lại sau."
      : "Không có câu nào khớp bộ lọc. Hãy đổi cấp độ hoặc chủ đề.";
      els.pinyinText.textContent = "";
      els.targetText.textContent = "";
      els.focusText.textContent = "—"; els.focusVi.textContent = "";
      els.chunks.innerHTML = "";
      els.liveDiff.innerHTML = "";
      els.unlockRow.style.display = "none";
      renderLockButtons();
      return;
    }
    els.unlockRow.style.display = "";
    els.position.textContent = "Câu " + (state.index + 1) + "/" + state.queue.length;
    els.progressBar.style.width = ((state.index + 1) / state.queue.length * 100) + "%";
    els.meta.textContent = s.level + " · " + s.topic + " · " + (state.script === "hant"? "繁體": "简体");
    els.promptLabel.textContent = state.mode === "copy"
    ? "Nghĩa tiếng Việt + pinyin mẫu — gõ câu tiếng Trung (" + scriptName() + ")"
    : "Nghĩa tiếng Việt — tự gõ câu tiếng Trung (" + scriptName() + ")";
    els.viText.textContent = s.vi;
    var showPy = els.showPinyin.checked && (state.mode === "copy" || state.unlocked);
    els.pinyinText.textContent = showPy? s.pinyin: "";
    renderFocus(s);
    renderTarget(s);
    renderLive(s);
    renderLockButtons();
    renderVoiceStatus();
  }
  function renderFocus(s) {
    if (!state.completed) {
      els.focusText.textContent = "🔒";
      els.focusVi.textContent = state.unlocked
        ? "Hoàn thành trọn câu (khớp 100%) để mở từ trọng tâm"
        : "Từ trọng tâm chỉ hiện khi hoàn thành trọn câu";
      els.chunks.innerHTML = "<span class=\"locked-note\">Mảnh câu chỉ hiện khi hoàn thành trọn câu (khớp 100%).</span>";
      return;
    }
    els.focusText.textContent = state.script === "hant"? (s.focusHant || s.focusHans): s.focusHans;
    els.focusVi.textContent = (s.focusPinyin? s.focusPinyin + " · ": "") + (s.focusVi || "");
    els.chunks.innerHTML = (s.chunks || []).map(function (c) {
        var han = state.script === "hant"? (c[1] || c[0]): c[0];
        return "<span class=\"chunk\"><b>" + esc(han) + "</b><small>" + esc(c[2] || "") +
        (c[3]? " · " + esc(c[3]): "") + "</small></span>";
      }).join("");
  }
  function renderTarget(s) {
    var pct = matchPercent(els.answer.value, s);
    if (!state.unlocked && pct > 90) unlock(s, false);
    if (!state.completed && pct >= 100) completeSentence(s);
    if (state.unlocked) {
      els.targetText.innerHTML = esc(targetOf(s));
      els.targetText.classList.toggle("unlocked", true);
      els.unlockLabel.textContent = state.completed
      ? "🎉 Đã hoàn thành trọn câu — từ trọng tâm và mảnh câu đã mở"
      : "🔓 Đã mở khóa câu hoàn chỉnh — gõ đủ 100% để mở từ trọng tâm và mảnh câu";
      els.unlockRow.classList.add("done");
      els.unlockPercent.textContent = pct + "%";
      els.unlockBar.style.width = pct + "%";
    } else {
      els.targetText.innerHTML = "<span class=\"mask\">" + esc(maskedTarget(s)) + "</span>";
      els.targetText.classList.remove("unlocked");
      els.unlockLabel.textContent = "🔒 Gõ khớp trên 90% để mở khóa câu hoàn chỉnh";
      els.unlockRow.classList.remove("done");
      els.unlockPercent.textContent = pct + "%";
      els.unlockBar.style.width = pct + "%";
    }
  }
  function renderLive(s) {
    var answer = chars(normalize(els.answer.value));
    var target = chars(normalize(targetOf(s)));
    var targetHans = chars(normalize(s.hans));
    if (!answer.length) {
      els.liveDiff.innerHTML = state.mode === "copy"
      ? "<span class=\"pending\">Bắt đầu gõ, từng chữ sẽ đổi màu theo độ khớp…</span>"
      : "<span class=\"pending\">Gõ câu của bạn, hệ thống so khớp theo từng chữ…</span>";
      return;
    }
    var html = answer.map(function (ch, i) {
        if (i >= target.length) return "<span class=\"bad\">" + esc(ch) + "</span>";
        if (ch === target[i]) return "<span class=\"ok\">" + esc(ch) + "</span>";
        if (C.toHans(ch) === targetHans[i]) return "<span class=\"variant\" title=\"Đúng nghĩa nhưng khác hệ chữ\">" + esc(ch) + "</span>";
        return "<span class=\"bad\">" + esc(ch) + "</span>";
      }).join("");
    var remain = Math.max(0, target.length - answer.length);
    if (remain) html += "<span class=\"pending\">" + "·".repeat(Math.min(remain, 40)) + "</span>";
    els.liveDiff.innerHTML = html;
  }
  function unlock(s, scored) {
    if (state.unlocked) return;
    state.unlocked = true;
    renderFocus(s); renderTopics(); renderLockButtons();
    var showPy = els.showPinyin.checked;
    els.pinyinText.textContent = showPy? s.pinyin: "";
    if (els.autoSpeak.checked &&!state.autoSpoke) { state.autoSpoke = true; speak(s);}
    if (scored) { /* điểm > 90 cũng mở khóa câu hoàn chỉnh */}
  }
  function completeSentence(s) {
    if (state.completed) return;
    if (!state.unlocked) unlock(s, false);
    state.completed = true;
    completedIds[s.id] = true;
    save(LS.completed, completedIds);
    renderFocus(s); renderTopics();
    confetti();
  }
  function confetti() {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var box = document.createElement("div"); box.className = "confetti";
    var colors = ["#ff5d73", "#ffb35c", "#39d5e8", "#3ddc97", "#9b7bff"];
    for (var i = 0; i < 70; i++) {
      var p = document.createElement("i");
      p.style.left = Math.random() * 100 + "vw";
      p.style.background = colors[i % colors.length];
      p.style.animationDuration = (1.6 + Math.random() * 1.6) + "s";
      p.style.animationDelay = (Math.random() * 0.35) + "s";
      p.style.transform = "rotate(" + Math.random() * 360 + "deg)";
      box.appendChild(p);
    }
    document.body.appendChild(box);
    setTimeout(function () { box.remove();}, 3800);
  }

  // ---------- chấm điểm ----------
  function scriptAnalysis(answer) {
    var a = C.analyze(answer);
    var hansN = a.hansChars.length, hantN = a.hantChars.length, total = hansN + hantN;
    var wantHans = state.script === "hans";
    var score, verdict;
    if (!total) {
      score = 100;
      verdict = "Câu trả lời không chứa chữ nào khác dạng giữa hai hệ, nên giản thể và phồn thể viết giống hệt nhau ở câu này.";
    } else {
      var ratio = (wantHans? hansN: hantN) / total;
      score = Math.round(ratio * 100);
      if (hansN && hantN) {
        verdict = "Bạn đang trộn hai hệ chữ: " + hansN + " chữ đặc trưng giản thể (" +
        Array.from(new Set(a.hansChars)).join(" ") + ") và " + hantN + " chữ đặc trưng phồn thể (" +
        Array.from(new Set(a.hantChars)).join(" ") + "). Hãy thống nhất một hệ chữ trong cả câu.";
      } else if ((wantHans && hansN) || (!wantHans && hantN)) {
        verdict = "Câu trả lời dùng đúng hệ " + scriptName() + " như bạn đã chọn (" + total + " chữ đặc trưng).";
      } else {
        verdict = "Câu trả lời đang viết bằng " + (wantHans? "phồn thể": "giản thể") +
        " trong khi bạn chọn luyện " + scriptName() + ". Nghĩa vẫn được tính khớp, nhưng điểm hệ chữ bị trừ.";
      }
    }
    // Gợi ý đổi các chữ lệch hệ
    var wrong = wantHans? Array.from(new Set(a.hantChars)): Array.from(new Set(a.hansChars));
    var fixes = wrong.map(function (ch) {
        return ch + " → " + (wantHans? C.toHans(ch): C.toHant(ch));
      });
    return { score: score, verdict: verdict, fixes: fixes, hansN: hansN, hantN: hantN};
  }
  function grade(answer, s) {
    var meaning = matchPercent(answer, s);
    var answerHans = normalize(C.toHans(answer));
    var keys = (s.keywords && s.keywords.length)? s.keywords: (s.chunks || []).map(function (c) { return c[0];});
    var hit = keys.filter(function (k) { return answerHans.indexOf(normalize(k)) >= 0;});
    var keyword = keys.length? Math.round(hit.length / keys.length * 100): meaning;
    var script = scriptAnalysis(answer);
    var total = Math.round(meaning * 0.6 + keyword * 0.25 + script.score * 0.15);
    if (normalize(answer) === normalize(targetOf(s))) total = 100;
    total = Math.max(1, Math.min(100, total));
    return { total: total, meaning: meaning, keyword: keyword, hit: hit, keys: keys, script: script};
  }
  function barRow(label, value) {
    return "<div class=\"bar-row\"><span>" + esc(label) + "</span><span class=\"track\"><i style=\"width:" +
    value + "%\"></i></span><b>" + value + "</b></div>";
  }
  function check() {
    var s = current(); if (!s) return;
    var answer = els.answer.value.trim();
    if (!answer) {
      els.feedbackBox.innerHTML = "Bạn chưa gõ câu nào. Hãy gõ thử rồi bấm chấm điểm nhé.";
      els.answer.focus(); return;
    }
    var r = grade(answer, s);
    if (r.total > 90 || r.meaning > 90) unlock(s, true);
    if (r.meaning >= 100) completeSentence(s);
    els.score.textContent = r.total;
    els.scoreRing.style.setProperty("--p", r.total);
    els.resultTitle.textContent =
    r.total >= 95? "Xuất sắc — gần như hoàn hảo":
    r.total >= 85? "Rất tốt":
    r.total >= 70? "Khá — còn vài chỗ cần sửa":
    r.total >= 50? "Đang tiến bộ — xem gợi ý bên dưới":
    "Chưa khớp — thử lại theo mảnh câu";
    els.breakdown.innerHTML =
    barRow("Độ khớp câu", r.meaning) +
    barRow("Đủ từ trọng tâm", r.keyword) +
    barRow("Đúng hệ chữ (" + scriptName() + ")", r.script.score);

    els.scriptBox.className = "note script-note show";
    els.scriptBox.innerHTML = "<h3>Nhận xét hệ chữ giản thể / phồn thể</h3><p>" + esc(r.script.verdict) + "</p>" +
    (r.script.fixes.length? "<p>Chữ nên đổi sang " + scriptName() + ": <span class=\"han\">" +
      esc(r.script.fixes.join("　")) + "</span></p>": "") +
    // Ghi chú usage thường nêu chữ/mảnh của chính câu mẫu nên chỉ mở cùng
    // mốc câu hoàn chỉnh (>90%); trước đó chỉ nhận xét dựa trên chữ người
    // học đã tự gõ, tránh lộ đáp án qua nút chấm điểm.
    (s.usage && state.unlocked? "<p>" + esc(s.usage) + "</p>":
      s.usage? "<p>🔒 Ghi chú khác biệt giản/phồn của câu này mở khi gõ khớp trên 90%.</p>": "");

    if (state.unlocked) {
      var alt = state.script === "hant"? (s.altHant || s.altHans): s.altHans;
      els.optimizedBox.className = "note optimized show";
      els.optimizedBox.innerHTML = "<h3>Câu tối ưu (" + scriptName() + ")</h3>" +
      "<p class=\"han\">" + esc(targetOf(s)) + "</p>" +
      "<p>" + esc(s.pinyin) + "</p>" +
      (alt? "<p>Cách nói tự nhiên khác: <span class=\"han\">" + esc(alt) + "</span></p>": "") +
      "<p>Hệ chữ còn lại: <span class=\"han\">" + esc(otherOf(s)) + "</span></p>";
    } else {
      els.optimizedBox.className = "note optimized show";
      els.optimizedBox.innerHTML = "<h3>Câu tối ưu đang khóa</h3><p>Gõ khớp trên 90% hoặc đạt điểm trên 90 để mở câu mẫu tối ưu. Hiện tại bạn khớp " + r.meaning + "%.</p>";
    }

    var missing = r.keys.filter(function (k) { return r.hit.indexOf(k) < 0;});
    if (!missing.length) {
      els.feedbackBox.innerHTML = "Bạn đã dùng đủ các từ/mảnh trọng tâm của câu. " +
      (r.total >= 95? "Giữ nhịp này và chuyển sang câu tiếp theo nhé.": "Hãy so lại từng chữ màu đỏ/vàng ở dòng so khớp phía trên.");
    } else if (state.completed) {
      els.feedbackBox.innerHTML = "Còn thiếu hoặc chưa khớp: " +
      missing.map(function (k) { return "<span class=\"miss\">" + esc(state.script === "hant"? C.toHant(k): k) + "</span>";}).join("、") +
      ". Hãy bổ sung rồi chấm lại.";
    } else {
      els.feedbackBox.innerHTML = "Còn " + missing.length + " từ/mảnh trọng tâm chưa khớp. Tên cụ thể chỉ hiện khi hoàn thành trọn câu (khớp 100%).";
    }

    if (!state.scoredThisVisit) {
      state.scoredThisVisit = true;
      stats.done++; stats.totalScore += r.total;
      stats.best = Math.max(stats.best, r.total);
      save(LS.stats, stats); renderStats();
    }
    if (state.mode === "srs") {
      var suggested = r.total >= 95? "easy": r.total >= 85? "good": r.total >= 60? "hard": "again";
      els.srsGradeBox.hidden = false;
      els.srsGradeHint.textContent = "Điểm " + r.total + " gợi ý mức “" +
      ({ again: "Quên", hard: "Khó", good: "Nhớ", easy: "Dễ"})[suggested] +
      "”. Chọn mức nhớ để hẹn lần ôn tiếp theo:";
      els.srsGradeBox.querySelectorAll("button").forEach(function (b) {
          b.classList.toggle("suggested", b.dataset.grade === suggested);
        });
    }
    renderTarget(s); renderLive(s);
  }

  // ---------- giải thích ----------
  function explain() {
    var s = current(); if (!s) return;
    if (!state.unlocked) {
      els.explainTitle.textContent = "Giải thích đang khóa";
      els.explainBody.innerHTML = "<p class=\"hint\">Hãy gõ khớp trên 90% hoặc chấm điểm trên 90 để mở giải thích. Cách này giúp bạn tự nhớ lại trước khi xem đáp án.</p>";
      els.explainBody.scrollIntoView({ behavior: "smooth", block: "nearest"});
      return;
    }
    els.explainTitle.textContent = targetOf(s);
    var rows = (s.chunks || []).map(function (c) {
        return "<tr><td class=\"han\">" + esc(c[0]) + "</td><td class=\"han\">" + esc(c[1] || c[0]) +
        "</td><td>" + esc(c[2] || "") + "</td><td>" + esc(c[3] || "") + "</td></tr>";
      }).join("");
    els.explainBody.innerHTML =
    "<p><span class=\"han\">" + esc(s.hans) + "</span>（简体）<br><span class=\"han\">" + esc(s.hant || s.hans) +
    "</span>（繁體）<br>" + esc(s.pinyin) + "<br>" + esc(s.vi) + "</p>" +
    (s.grammar? "<p><strong>Ngữ pháp:</strong> " + esc(s.grammar) + "</p>": "") +
    (state.completed
      ? "<table><thead><tr><th>简体</th><th>繁體</th><th>Pinyin</th><th>Nghĩa</th></tr></thead><tbody>" + rows + "</tbody></table>"
      : "<p class=\"hint\">🔒 Bảng mảnh câu và từ trọng tâm chỉ hiện khi hoàn thành trọn câu (khớp 100%).</p>") +
    (s.usage? "<p><strong>Giản thể / phồn thể:</strong> " + esc(s.usage) + "</p>": "") +
    ((s.altHans || s.altHant)? "<p><strong>Cách nói khác:</strong> <span class=\"han\">" +
      esc(state.script === "hant"? (s.altHant || s.altHans): s.altHans) + "</span></p>": "");
    els.explainBody.scrollIntoView({ behavior: "smooth", block: "nearest"});
  }

  // ---------- nghe câu ----------
  // Chọn giọng đọc chuẩn vùng: phồn thể = Đài Loan (zh-TW), giản thể = Trung Quốc (zh-CN).
  // Tuyệt đối không lấy giọng Hồng Kông/Ma Cao (tiếng Quảng Đông) hay giọng vùng đối diện
  // làm dự phòng, vì như vậy phát âm sẽ sai chuẩn dù mặt chữ đúng.
  function normalizeLang(lang) {
    return String(lang || "").toLowerCase().replace(/_/g, "-");
  }
  function pickVoice(script, voices) {
    var wantRegion = script === "hant" ? "zh-tw" : "zh-cn";
    var wrongRegion = script === "hant" ? "zh-cn" : "zh-tw";
    var wantTag = script === "hant" ? "zh-hant" : "zh-hans";
    var wrongTag = script === "hant" ? "zh-hans" : "zh-hant";
    var nameHints = script === "hant"
      ? ["taiwan", "台灣", "臺灣", "traditional", "繁體", "國語", "hsiaochen", "hsiaoyu", "yating", "meijia"]
      : ["china", "mainland", "simplified", "简体", "普通话", "xiaoxiao", "xiaoyi", "yunyang", "yunjian", "tingting"];
    var wrongHints = script === "hant"
      ? ["china", "mainland", "simplified", "简体", "普通话", "xiaoxiao", "tingting"]
      : ["taiwan", "台灣", "臺灣", "traditional", "繁體", "國語", "hsiaochen", "meijia"];
    var best = null, bestScore = 0;
    (voices || []).forEach(function (v) {
      var lang = normalizeLang(v.lang);
      var name = String(v.name || "").toLowerCase();
      if (lang.indexOf("zh-hk") === 0 || lang.indexOf("zh-mo") === 0 ||
          name.indexOf("cantonese") >= 0 || name.indexOf("粵") >= 0 || name.indexOf("hong kong") >= 0) return;
      if (lang.indexOf(wrongRegion) === 0 || lang.indexOf(wrongTag) === 0) return;
      if (wrongHints.some(function (hint) { return name.indexOf(hint) >= 0; }) &&
          lang.indexOf(wantRegion) !== 0) return;
      var score = 0;
      if (lang.indexOf(wantRegion) === 0) score += 100;
      else if (lang.indexOf(wantTag) === 0) score += 80;
      else if (lang === "zh" || lang.indexOf("cmn") === 0) score += 10;
      else if (lang.indexOf("zh") !== 0) return;
      if (nameHints.some(function (hint) { return name.indexOf(hint) >= 0; })) score += 40;
      if (v.localService) score += 1;
      if (score > bestScore) { bestScore = score; best = v; }
    });
    return bestScore >= 40 ? best : null;
  }
  function currentVoice() {
    if (!("speechSynthesis" in window)) return null;
    return pickVoice(state.script, speechSynthesis.getVoices() || []);
  }
  function renderVoiceStatus() {
    if (!els.voiceStatus) return;
    var label = state.script === "hant" ? "繁體 Đài Loan (zh-TW)" : "简体 Trung Quốc (zh-CN)";
    if (!("speechSynthesis" in window)) {
      els.voiceStatus.textContent = "Trình duyệt này không hỗ trợ đọc thành tiếng (speechSynthesis). Hãy thử Chrome hoặc Edge.";
      els.voiceStatus.classList.add("warn");
      return;
    }
    var voice = currentVoice();
    if (voice) {
      els.voiceStatus.textContent = "Giọng đọc: " + label + " — " + voice.name + " (" + voice.lang + ")";
      els.voiceStatus.classList.remove("warn");
    } else {
      els.voiceStatus.textContent = "Giọng đọc: " + label + " — chưa thấy giọng chuẩn vùng này trên máy/trình duyệt; " +
        "trang vẫn yêu cầu " + (state.script === "hant" ? "zh-TW" : "zh-CN") +
        " nhưng giọng thực tế do trình duyệt tự chọn. Cài thêm giọng tiếng Trung " +
        (state.script === "hant" ? "phồn thể (Đài Loan)" : "giản thể (Trung Quốc)") +
        " trong Windows/Chrome để phát âm chuẩn nhất.";
      els.voiceStatus.classList.add("warn");
    }
  }
  function speak(s) {
    if (isLocked()) return;
    s = s || current(); if (!s ||!("speechSynthesis" in window)) return;
    var utter = new SpeechSynthesisUtterance(targetOf(s));
    utter.lang = state.script === "hant" ? "zh-TW" : "zh-CN";
    utter.rate = 0.92;
    var voice = currentVoice();
    if (voice) utter.voice = voice;
    speechSynthesis.cancel();
    speechSynthesis.speak(utter);
  }

  // ---------- SRS ----------
  function applyGrade(kind) {
    var s = current(); if (!s) return;
    var now = Date.now(), day = 86400000;
    var r = srs[s.id] || { ease: 2.5, interval: 0, reps: 0, lapses: 0, due: now};
    var isNew =!srs[s.id];
    if (kind === "again") { r.lapses++; r.reps = 0; r.interval = 0; r.ease = Math.max(1.3, r.ease - 0.2); r.due = now + 10 * 60000;}
    else if (kind === "hard") { r.reps++; r.interval = Math.max(1, Math.round((r.interval || 1) * 1.2)); r.ease = Math.max(1.3, r.ease - 0.15); r.due = now + r.interval * day;}
    else if (kind === "good") { r.reps++; r.interval = r.reps === 1? 1: Math.max(2, Math.round(r.interval * r.ease)); r.due = now + r.interval * day;}
    else { r.reps++; r.interval = r.reps === 1? 4: Math.max(4, Math.round(r.interval * r.ease * 1.3)); r.ease += 0.15; r.due = now + r.interval * day;}
    srs[s.id] = r; save(LS.srs, srs);
    if (isNew) { var d = srsDay(); d.newDone++; save(LS.srsDay, d);}
    var nextIn = kind === "again"? "10 phút nữa": r.interval + " ngày nữa";
    els.srsGradeHint.textContent = "Đã hẹn ôn lại " + nextIn + ". Đang chuyển sang câu tiếp theo…";
    setTimeout(function () {
        var keepTopic = state.srsTopic;
        state.queue = buildSrsQueue(keepTopic);
        state.index = 0; resetVisit(); render();
      }, 650);
  }

  // ---------- chủ đề ----------
  function renderTopics() {
    var q = (els.search.value || "").trim().toLowerCase();
    var groups = {};
    ALL.forEach(function (s) { (groups[s.topic] = groups[s.topic] || []).push(s);});
    var names = Object.keys(groups).filter(function (name) {
        if (!q) return true;
        return groups[name].some(function (s) {
            // Không đưa từ trọng tâm vào chỉ mục tìm kiếm: gõ thử một từ vào
            // ô tìm kiếm không được trở thành cách dò đáp án trước khi hoàn thành.
            return (name + " " + s.vi + " " + s.level)
            .toLowerCase().indexOf(q) >= 0;
          });
      });
    if (!names.length) { els.topicList.innerHTML = "<p class=\"empty\">Không tìm thấy chủ đề nào khớp.</p>"; return;}
    els.topicList.innerHTML = names.map(function (name) {
        var list = groups[name];
        var levels = Array.from(new Set(list.map(function (s) { return s.level;}))).join(", ");
        var doneKeys = list.filter(function (s) { return completedIds[s.id];}).slice(0, 4)
        .map(function (s) { return state.script === "hant"? (s.focusHant || s.focusHans): s.focusHans;});
        var keys = doneKeys.length
        ? doneKeys.join(" · ")
        : "🔒 Từ trọng tâm chỉ hiện sau khi hoàn thành trọn câu";
        var dueN = list.filter(function (s) { return srs[s.id] && srs[s.id].due <= Date.now();}).length;
        return "<article class=\"topic-card\"><h3>" + esc(name) + "</h3>" +
        "<p>" + list.length + " câu · " + esc(levels) + (dueN? " · " + dueN + " câu đến hạn SRS": "") + "</p>" +
        "<p class=\"keys\">" + esc(keys) + "</p>" +
        "<div class=\"row\"><button type=\"button\" data-topic-practice=\"" + esc(name) + "\">Luyện chủ đề</button>" +
        "<button type=\"button\" data-topic-srs=\"" + esc(name) + "\">Ôn SRS</button></div></article>";
      }).join("");
    els.topicList.querySelectorAll("[data-topic-practice]").forEach(function (b) {
        b.addEventListener("click", function () {
            els.topic.value = b.dataset.topicPractice;
            if (state.mode === "srs") state.mode = "translate";
            state.srsTopic = "";
            rebuildQueue();
            window.scrollTo({ top: 0, behavior: "smooth"});
          });
      });
    els.topicList.querySelectorAll("[data-topic-srs]").forEach(function (b) {
        b.addEventListener("click", function () {
            state.mode = "srs"; state.srsTopic = b.dataset.topicSrs;
            rebuildQueue();
            window.scrollTo({ top: 0, behavior: "smooth"});
          });
      });
  }

  // ---------- điều hướng & sự kiện ----------
  function go(delta) {
    if (!state.queue.length) return;
    state.index = (state.index + delta + state.queue.length) % state.queue.length;
    resetVisit(); render();
    els.answer.focus();
  }
  function persistSettings() {
    settings.script = state.script;
    settings.showPinyin = els.showPinyin.checked;
    settings.autoSpeak = els.autoSpeak.checked;
    settings.srsNewLimit = Number(els.srsNewLimit.value);
    save(LS.settings, settings);
  }
  function setScript(script) {
    if (state.script === script) return;
    state.script = script; persistSettings();
    var s = current();
    if (s) { render();}
  }

  document.querySelectorAll(".mode-tab").forEach(function (b) {
      b.addEventListener("click", function () {
          state.mode = b.dataset.mode;
          if (state.mode!== "srs") state.srsTopic = "";
          rebuildQueue();
        });
    });
  els.scriptHans.addEventListener("click", function () { setScript("hans");});
  els.scriptHant.addEventListener("click", function () { setScript("hant");});
  els.level.addEventListener("change", function () { if (state.mode!== "srs") rebuildQueue();});
  els.topic.addEventListener("change", function () { if (state.mode!== "srs") rebuildQueue();});
  els.showPinyin.addEventListener("change", function () { persistSettings(); render();});
  els.autoSpeak.addEventListener("change", persistSettings);
  els.srsNewLimit.addEventListener("change", function () {
      persistSettings(); renderSrs();
      if (state.mode === "srs" &&!state.srsTopic) rebuildQueue(current() && current().id);
    });
  els.answer.addEventListener("input", function () {
      var s = current(); if (!s) return;
      renderTarget(s); renderLive(s);
    });
  els.answer.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); check();}
    });
  document.addEventListener("keydown", function (e) {
      if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); go(1);}
      if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); go(-1);}
    });
  els.checkBtn.addEventListener("click", check);
  els.explainBtn.addEventListener("click", explain);
  els.speakBtn.addEventListener("click", function () {
      if (isLocked()) { lockedFeedback(); return; }
      speak();
    });
  els.prevBtn.addEventListener("click", function () { go(-1);});
  els.nextBtn.addEventListener("click", function () { go(1);});
  els.shuffleBtn.addEventListener("click", function () {
      if (state.queue.length < 2) return;
      var i = state.index;
      while (i === state.index) i = Math.floor(Math.random() * state.queue.length);
      state.index = i; resetVisit(); render(); els.answer.focus();
    });
  els.hintBtn.addEventListener("click", function () {
      if (isLocked()) { lockedFeedback(); return; }
      var s = current(); if (!s) return;
      var target = chars(normalize(targetOf(s)));
      var answer = chars(normalize(els.answer.value));
      var i = 0;
      while (i < answer.length && i < target.length &&
        (answer[i] === target[i] || C.toHans(answer[i]) === C.toHans(target[i]))) i++;
      if (i >= target.length) {
        els.feedbackBox.innerHTML = "Câu đã đủ chữ rồi — bấm chấm điểm nhé.";
        return;
      }
      if (i === answer.length) {
        els.answer.value = els.answer.value + target[i];
      } else {
        els.feedbackBox.innerHTML = "Chữ thứ " + (i + 1) + " chưa khớp. Gợi ý chữ đúng ở vị trí này: <span class=\"miss\">" +
        esc(target[i]) + "</span>. Hãy sửa rồi gõ tiếp.";
      }
      renderTarget(s); renderLive(s); els.answer.focus();
    });
  els.srsGradeBox.querySelectorAll("button").forEach(function (b) {
      b.addEventListener("click", function () { applyGrade(b.dataset.grade);});
    });
  els.srsStartBtn.addEventListener("click", function () {
      state.mode = "srs"; state.srsTopic = ""; rebuildQueue();
      window.scrollTo({ top: 0, behavior: "smooth"});
    });
  els.srsExportBtn.addEventListener("click", function () {
      var blob = new Blob([JSON.stringify({ srs: srs, stats: stats}, null, 2)], { type: "application/json"});
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "typechinese-progress.json";
      a.click();
      URL.revokeObjectURL(a.href);
    });
  els.srsImportBtn.addEventListener("click", function () { els.srsImportFile.click();});
  els.srsImportFile.addEventListener("change", function () {
      var file = els.srsImportFile.files[0]; if (!file) return;
      file.text().then(function (text) {
          try {
            var data = JSON.parse(text);
            if (data.srs) { srs = data.srs; save(LS.srs, srs);}
            if (data.stats) { stats = data.stats; save(LS.stats, stats);}
            rebuildQueue();
            els.srsStatus.textContent = "Đã nhập tiến độ thành công.";
          } catch (e) {
            els.srsStatus.textContent = "File tiến độ không hợp lệ, chưa nhập được.";
          }
        });
    });
  els.srsResetBtn.addEventListener("click", function () {
      if (!window.confirm("Đặt lại toàn bộ tiến độ SRS? Thống kê điểm vẫn được giữ.")) return;
      srs = {}; save(LS.srs, srs);
      save(LS.srsDay, { date: todayKey(), newDone: 0});
      rebuildQueue();
    });
  els.search.addEventListener("input", renderTopics);

  // ---------- khởi tạo ----------
  (function init() {
      var levels = Array.from(new Set(ALL.map(function (s) { return s.level;}))).sort();
      levels.forEach(function (lv) {
          var o = document.createElement("option"); o.value = lv; o.textContent = lv; els.level.appendChild(o);
        });
      var topics = Array.from(new Set(ALL.map(function (s) { return s.topic;}))).sort();
      topics.forEach(function (tp) {
          var o = document.createElement("option"); o.value = tp; o.textContent = tp; els.topic.appendChild(o);
        });
      els.showPinyin.checked = settings.showPinyin!== false;
      els.autoSpeak.checked = settings.autoSpeak!== false;
      els.srsNewLimit.value = String(settings.srsNewLimit || 10);
      if ("speechSynthesis" in window) {
      speechSynthesis.getVoices();
      if (speechSynthesis.addEventListener) {
        speechSynthesis.addEventListener("voiceschanged", renderVoiceStatus);
      } else {
        speechSynthesis.onvoiceschanged = renderVoiceStatus;
      }
    }
      rebuildQueue();
    })();
  })();
