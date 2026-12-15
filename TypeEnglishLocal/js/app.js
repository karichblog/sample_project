(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const all = Array.isArray(window.SENTENCES) ? window.SENTENCES : [];

  // Cặp US -> UK. Dùng để nhận diện và chuyển đổi câu tối ưu theo chuẩn đã chọn.
  const VARIANTS = [
    ["color", "colour"], ["favorite", "favourite"], ["organize", "organise"],
    ["organized", "organised"], ["center", "centre"], ["behavior", "behaviour"],
    ["realize", "realise"], ["realized", "realised"], ["apologize", "apologise"],
    ["apologized", "apologised"], ["traveling", "travelling"], ["canceled", "cancelled"],
    ["gray", "grey"],
    ["license", "licence"], ["defense", "defence"],
    ["neighbor", "neighbour"], ["labor", "labour"], ["honor", "honour"],
    ["theater", "theatre"], ["fiber", "fibre"], ["liter", "litre"],
    ["meter", "metre"], ["catalog", "catalogue"], ["dialog", "dialogue"],
    ["elevator", "lift"], ["apartment", "flat"], ["soccer", "football"],
    ["truck", "lorry"], ["trunk", "boot"], ["vacation", "holiday"],
    ["movie", "film"], ["cell phone", "mobile phone"], ["gasoline", "petrol"],
    ["sidewalk", "pavement"], ["faucet", "tap"], ["cookie", "biscuit"],
    ["candy", "sweets"], ["pants", "trousers"], ["sneakers", "trainers"],
    ["garbage", "rubbish"], ["mailman", "postman"], ["drugstore", "chemist"],
    ["one-way", "single"], ["round-trip", "return"],
    ["fill out", "fill in"], ["gotten", "got"]
  ];

  const SRS = window.TypeEnglishSRS;
  const state = {
    filtered: [...all],
    index: 0,
    hintWords: 0,
    startedAt: null,
    stats: loadStats(),
    srsStore: loadSrs(),
    srsExtraNew: false,
    srsComplete: false,
    lastScore: null,
    targetUnlocked: false,
    autoSpoken: false
  };

  function loadSrs() {
    try {
      return SRS.normalizeStore(JSON.parse(localStorage.getItem("typeEnglishLocalSRS")));
    } catch {
      return SRS.createStore();
    }
  }

  function saveSrs() {
    localStorage.setItem("typeEnglishLocalSRS", JSON.stringify(state.srsStore));
    renderSrsPanel();
  }

  function isSrs() {
    return $("mode").value === "srs";
  }

  function srsBaseList() {
    const level = $("level").value;
    const topic = $("topic").value;
    const rows = all.filter((s) => (!level || s.level === level) && (!topic || s.topic === topic));
    return rows.length ? rows : [...all];
  }

  function renderSrsPanel() {
    if (!SRS) return;
    const s = SRS.stats(all, state.srsStore);
    $("srsDue").textContent = s.due;
    $("srsNew").textContent = s.fresh;
    $("srsLearning").textContent = s.learning + s.review;
    $("srsMastered").textContent = s.mastered;
    $("srsHeadline").textContent = s.due
      ? `Hôm nay có ${s.due} câu đến hạn ôn`
      : "Chưa có câu nào đến hạn";
    const next = s.nextDue
      ? `Câu ôn tiếp theo: ${new Date(s.nextDue).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })}.`
      : "";
    $("srsStatus").textContent =
      `Hôm nay đã ôn ${s.reviewsToday} lượt, học mới ${s.newToday} câu. ${next}`;
    $("modeSrsBadge").textContent = s.due ? s.due : "";
    $("srsStartBtn").textContent = s.due
      ? `Bắt đầu ôn ${s.due} câu đến hạn`
      : "Học câu mới theo lịch SRS";
  }

  function startSrs(extraNew = false) {
    state.srsExtraNew = extraNew;
    state.srsComplete = false;
    const limit = Number($("srsNewLimit").value);
    const built = SRS.buildQueue(srsBaseList(), state.srsStore, Date.now(), limit, extraNew);
    state.filtered = built.queue;
    state.index = 0;
    if (!state.filtered.length) {
      renderSrsComplete(built);
      renderList();
      return;
    }
    renderSentence();
    renderList();
  }

  function renderSrsComplete(built) {
    state.srsComplete = true;
    state.filtered = [];
    $("position").textContent = "SRS · Hoàn thành";
    $("progressBar").style.width = "100%";
    $("meta").textContent = "";
    $("promptLabel").textContent = "Ôn tập giãn cách";
    $("viText").textContent = "Bạn đã ôn xong các câu đến hạn hôm nay. 🎉";
    $("focusText").textContent = "—";
    $("focusVi").textContent = "";
    $("chunks").innerHTML = "";
    $("promptBox").classList.remove("steps-locked", "steps-unlocked");
    const target = $("targetText");
    target.classList.remove("hidden-answer");
    target.textContent = built && built.newAvailable
      ? `Còn ${built.newAvailable} câu mới chưa học. Bấm “Câu tiếp” để học thêm vượt giới hạn hôm nay, hoặc quay lại vào ngày mai.`
      : "Kho câu đã được đưa vào lịch ôn. Hãy quay lại khi có câu đến hạn, hoặc tạo thêm câu bằng generate_sentences.py.";
    $("liveDiff").textContent = "";
    $("unlockBar").style.width = "0%";
    $("unlockPercent").textContent = "0%";
    $("answer").value = "";
    resetResult();
    renderSrsPanel();
  }

  function showSrsGrades(score) {
    const item = current();
    if (!item || !isSrs()) return;
    state.lastScore = score;
    const card = SRS.ensureCard(state.srsStore, item.id);
    const preview = SRS.previewIntervals(card);
    const suggested = SRS.gradeFromScore(score);
    document.querySelectorAll(".grade").forEach((button) => {
      const grade = button.dataset.grade;
      button.querySelector("small").textContent = preview[grade];
      button.classList.toggle("suggested", grade === suggested);
    });
    const labels = { again: "Again (quên)", hard: "Hard (khó)", good: "Good (nhớ đúng)", easy: "Easy (rất dễ)" };
    $("srsGradeHint").textContent = `Điểm ${score}/100 → gợi ý chọn ${labels[suggested]}. Bạn vẫn có thể chọn mức khác theo cảm giác nhớ thật của mình.`;
    $("srsGradeBox").hidden = false;
  }

  function gradeSrs(grade) {
    const item = current();
    if (!item || state.srsComplete) return;
    const score = state.lastScore;
    const card = SRS.applyGrade(state.srsStore, item.id, grade, score);
    if (typeof score === "number") {
      state.stats.done += 1;
      state.stats.total += score;
      state.stats.best = Math.max(state.stats.best, score);
      saveStats();
    }
    saveSrs();

    // Bỏ câu vừa chấm khỏi hàng đợi; Again sẽ quay lại cuối phiên nếu còn câu khác.
    state.filtered.splice(state.index, 1);
    if (grade === "again" && state.filtered.length >= 2) state.filtered.push(item);
    if (state.index >= state.filtered.length) state.index = 0;

    if (!state.filtered.length) {
      const built = SRS.buildQueue(srsBaseList(), state.srsStore, Date.now(), Number($("srsNewLimit").value), false);
      renderSrsComplete(built);
      $("srsStatus").textContent += grade === "again"
        ? " Câu vừa quên sẽ đến hạn lại sau khoảng 10 phút."
        : ` Câu vừa rồi sẽ ôn lại sau ${SRS.formatInterval(card.intervalDays)}.`;
      return;
    }
    renderSentence();
  }

  function loadStats() {
    try {
      return JSON.parse(localStorage.getItem("typeEnglishLocalStats")) || { done: 0, total: 0, best: 0 };
    } catch {
      return { done: 0, total: 0, best: 0 };
    }
  }

  function saveStats() {
    localStorage.setItem("typeEnglishLocalStats", JSON.stringify(state.stats));
    renderStats();
  }

  function renderStats() {
    $("statDone").textContent = state.stats.done;
    $("statAvg").textContent = state.stats.done ? Math.round(state.stats.total / state.stats.done) : "—";
    $("statBest").textContent = state.stats.done ? state.stats.best : "—";
    $("statTotal").textContent = all.length;
  }

  function current() {
    return state.filtered[state.index] || all[0];
  }

  function escapeHtml(text) {
    return String(text ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function tokens(text) {
    return String(text || "").toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) || [];
  }

  function normalize(text) {
    return tokens(text).join(" ");
  }

  function levenshtein(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
    }
    return dp[a.length][b.length];
  }

  function sequenceSimilarity(a, b) {
    if (!a.length && !b.length) return 1;
    if (!a.length || !b.length) return 0;
    return Math.max(0, 1 - levenshtein(a, b) / Math.max(a.length, b.length));
  }

  function charSimilarity(a, b) {
    if (!a && !b) return 1;
    if (!a || !b) return 0;
    return Math.max(0, 1 - levenshtein([...a], [...b]) / Math.max(a.length, b.length));
  }

  function equivalentTokens(list) {
    // Quy các biến thể US/UK về dạng US để không trừ điểm oan khi người học dùng chuẩn còn lại.
    let text = ` ${list.join(" ")} `;
    [...VARIANTS].sort((a, b) => b[1].length - a[1].length).forEach(([us, uk]) => {
      text = text.replaceAll(` ${uk} `, ` ${us} `);
    });
    return text.trim().split(/\s+/).filter(Boolean);
  }

  // Mức khớp của câu trả lời so với câu hoàn chỉnh, tính theo ký tự
  // sau khi quy biến thể US/UK về một dạng để không thiệt cho chuẩn còn lại.
  function matchPercent(answer, item) {
    const a = equivalentTokens(tokens(answer)).join(" ");
    const b = equivalentTokens(tokens(item.en)).join(" ");
    if (!a) return 0;
    return Math.round(charSimilarity(a, b) * 100);
  }

  function syncModeTabs() {
    const mode = $("mode").value;
    document.querySelectorAll(".mode-tab").forEach((tab) => {
      const active = tab.dataset.mode === mode;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function detectVariant(answer) {
    const lower = ` ${String(answer || "").toLowerCase()} `;
    const us = [];
    const uk = [];
    VARIANTS.forEach(([usWord, ukWord]) => {
      if (new RegExp(`(^|[^a-z])${escapeRegExp(usWord)}([^a-z]|$)`).test(lower)) us.push(`${usWord} (US) ↔ ${ukWord} (UK)`);
      if (new RegExp(`(^|[^a-z])${escapeRegExp(ukWord)}([^a-z]|$)`).test(lower)) uk.push(`${ukWord} (UK) ↔ ${usWord} (US)`);
    });

    let label = "Chưa rõ US/UK";
    let detail = "Câu trả lời chưa chứa từ/cách viết đặc trưng để phân biệt tiếng Anh Mỹ và Anh. Điều này hoàn toàn bình thường vì phần lớn câu dùng chung cho cả hai chuẩn.";
    if (us.length && uk.length) {
      label = "Đang trộn US và UK";
      detail = `Bạn đang trộn hai chuẩn. US: ${us.join(", ")}. UK: ${uk.join(", ")}. Nên chọn một chuẩn và dùng nhất quán.`;
    } else if (us.length) {
      label = "Nghiêng về tiếng Anh Mỹ (US)";
      detail = `Dấu hiệu US: ${us.join(", ")}.`;
    } else if (uk.length) {
      label = "Nghiêng về tiếng Anh Anh (UK)";
      detail = `Dấu hiệu UK: ${uk.join(", ")}.`;
    }
    return { label, detail, us, uk };
  }

  function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function convertVariant(sentence, accent) {
    let result = sentence;
    const pairs = accent === "UK" ? VARIANTS : VARIANTS.map(([us, uk]) => [uk, us]);
    [...pairs].sort((a, b) => b[0].length - a[0].length).forEach(([from, to]) => {
      const re = new RegExp(`\\b${escapeRegExp(from)}\\b`, "gi");
      result = result.replace(re, (match) => {
        if (match[0] === match[0].toUpperCase()) return to[0].toUpperCase() + to.slice(1);
        return to;
      });
    });
    return result;
  }

  function evaluate(answer, item) {
    const rawAnswer = String(answer || "").trim();
    const answerTokens = tokens(rawAnswer);
    const targetTokens = tokens(item.en);
    const answerEq = equivalentTokens(answerTokens);
    const targetEq = equivalentTokens(targetTokens);

    const order = sequenceSimilarity(answerEq, targetEq);
    const answerSet = new Set(answerEq);
    const keywordHits = (item.keywords || []).filter((k) => answerSet.has(k.toLowerCase())).length;
    const content = item.keywords?.length
      ? Math.max(order, keywordHits / item.keywords.length)
      : order;

    const spellingPairs = answerEq.map((word, i) => charSimilarity(word, targetEq[i] || ""));
    const spelling = spellingPairs.length
      ? spellingPairs.reduce((sum, x) => sum + x, 0) / spellingPairs.length
      : 0;

    let form = 0;
    if (/^[A-Z]/.test(rawAnswer)) form += 0.5;
    if (/[.!?]$/.test(rawAnswer)) form += 0.5;
    if (rawAnswer && form === 0) form = 0.15;

    // Trọng số: nội dung 45, trật tự/ngữ pháp bề mặt 35, chính tả 12, hình thức 8.
    let score = Math.round(content * 45 + order * 35 + spelling * 12 + form * 8);
    if (!rawAnswer) score = 1;
    if (normalize(rawAnswer) === normalize(item.en)) score = form >= 1 ? 100 : 97;
    score = Math.max(1, Math.min(100, score));

    const missing = targetEq.filter((word) => !answerSet.has(word));
    const extra = answerEq.filter((word) => !targetEq.includes(word));
    const variant = detectVariant(rawAnswer);
    const accent = $("accent").value;
    const optimized = convertVariant(item.en, accent);

    const feedback = [];
    if (!rawAnswer) feedback.push("Hãy gõ ít nhất một phần của câu trước khi chấm.");
    if (score >= 95) feedback.push("Câu gần như hoàn hảo. Hãy đọc to một lần để khóa trí nhớ cơ bắp.");
    else if (score >= 80) feedback.push("Rất tốt. Chỉ cần rà lại vài từ hoặc dấu câu là câu sẽ tự nhiên hơn.");
    else if (score >= 60) feedback.push("Ý chính đã đúng, nhưng trật tự từ hoặc từ khóa còn thiếu. Hãy rà lại rồi gõ tiếp để mở khóa.");
    else if (score >= 35) feedback.push("Bạn đã nắm một phần ý. Hãy dùng gợi ý từng từ nếu cần, rồi thử lại.");
    else if (rawAnswer) feedback.push("Câu còn xa câu mẫu. Hãy dùng gợi ý từng từ, nghe câu, rồi thử lại.");
    if (missing.length && (score > 90 || state.targetUnlocked)) feedback.push(`Từ còn thiếu hoặc chưa đúng: ${[...new Set(missing)].slice(0, 8).join(", ")}.`);
    else if (missing.length) feedback.push(`Còn ${new Set(missing).size} từ chưa khớp với câu mẫu (chưa hiện tên từ để không lộ đáp án).`);
    if (extra.length) feedback.push(`Từ thừa/khác câu mẫu: ${[...new Set(extra)].slice(0, 8).join(", ")}. Nếu đây là cách diễn đạt khác nhưng đúng nghĩa, hãy hoàn thành trên 90 để đối chiếu với câu tối ưu.`);
    if (rawAnswer && !/^[A-Z]/.test(rawAnswer)) feedback.push("Nhớ viết hoa chữ đầu câu.");
    if (rawAnswer && !/[.!?]$/.test(rawAnswer)) feedback.push("Nhớ thêm dấu chấm/câu hỏi ở cuối câu.");

    return {
      score,
      breakdown: [
        ["Nội dung", Math.round(content * 100)],
        ["Trật tự / ngữ pháp", Math.round(order * 100)],
        ["Chính tả", Math.round(spelling * 100)],
        ["Viết hoa / dấu câu", Math.round(form * 100)]
      ],
      variant,
      optimized,
      feedback
    };
  }

  function fillFilters() {
    const levels = [...new Set(all.map((s) => s.level))].sort();
    const topics = [...new Set(all.map((s) => s.topic))].sort();
    levels.forEach((level) => $("level").insertAdjacentHTML("beforeend", `<option>${escapeHtml(level)}</option>`));
    topics.forEach((topic) => $("topic").insertAdjacentHTML("beforeend", `<option>${escapeHtml(topic)}</option>`));
  }

  function applyFilters(keepId) {
    if (isSrs() && !keepId) { startSrs(state.srsExtraNew); return; }
    const level = $("level").value;
    const topic = $("topic").value;
    state.filtered = all.filter((s) => (!level || s.level === level) && (!topic || s.topic === topic));
    if (!state.filtered.length) state.filtered = [...all];
    const found = keepId ? state.filtered.findIndex((s) => s.id === keepId) : -1;
    state.index = found >= 0 ? found : 0;
    renderSentence();
    renderList();
  }

  // Bước 1 (Từ trọng tâm) và bước 2 (Mảnh câu) chỉ hiện khi đã hoàn thành câu.
  function renderSteps() {
    const item = current();
    if (!item) return;
    const box = $("promptBox");
    if (state.targetUnlocked) {
      box.classList.remove("steps-locked");
      box.classList.add("steps-unlocked");
      $("focusText").textContent = item.focus || "—";
      $("focusVi").textContent = item.focusVi || "";
      $("chunks").innerHTML = (item.chunks || []).map(([en, vi]) =>
        `<span class="chunk"><b>${escapeHtml(en)}</b><small>${escapeHtml(vi)}</small></span>`
      ).join("");
    } else {
      box.classList.add("steps-locked");
      box.classList.remove("steps-unlocked");
      $("focusText").textContent = "🔒 Đang khóa";
      $("focusVi").textContent = "Hoàn thành câu trên 90% để xem từ trọng tâm.";
      $("chunks").innerHTML =
        `<span class="chunk locked-chunk"><b>🔒 Đang khóa</b><small>Hoàn thành câu trên 90% để xem mảnh câu.</small></span>`;
    }
  }

  function celebrateUnlock() {
    const box = $("promptBox");
    if (!box || !box.appendChild || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const colors = ["#65d6ad", "#7ab8ff", "#ffc46b", "#ff8b8b", "#c792ff"];
    for (let i = 0; i < 26; i++) {
      const piece = document.createElement("i");
      piece.className = "confetti";
      piece.style.left = `${8 + Math.random() * 84}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = `${Math.random() * 0.15}s`;
      piece.style.setProperty("--drift", `${(Math.random() - 0.5) * 140}px`);
      box.appendChild(piece);
      setTimeout(() => piece.remove(), 1300);
    }
  }

  function unlockSentence() {
    if (state.targetUnlocked) return;
    state.targetUnlocked = true;
    renderSteps();
    celebrateUnlock();
    maybeAutoSpeak();
  }

  function renderSentence() {
    const item = current();
    if (!item) return;
    state.hintWords = 0;
    state.startedAt = null;
    state.lastScore = null;
    state.targetUnlocked = false;
    state.autoSpoken = false;
    state.srsComplete = false;
    syncModeTabs();
    $("answer").value = "";
    $("position").textContent = `Câu ${state.index + 1}/${state.filtered.length}`;
    $("progressBar").style.width = `${((state.index + 1) / state.filtered.length) * 100}%`;
    const card = state.srsStore.cards[item.id];
    const srsTag = isSrs()
      ? (card && card.state !== "new" ? ` · SRS: ${card.state === "mastered" ? "đã thuộc" : "đang ôn"} · lần ${card.reps + 1}` : " · SRS: câu mới")
      : "";
    $("meta").textContent = `${item.level} · ${item.topic}${srsTag}`;
    $("viText").textContent = item.vi;
    renderSteps();
    renderTarget();
    renderLive();
    resetResult();
    renderExplainLocked();
    $("answer").focus({ preventScroll: true });
  }

  function renderTarget() {
    const item = current();
    if (!item) return;
    const mode = $("mode").value;
    const target = $("targetText");
    const percent = matchPercent($("answer").value, item);
    if (percent > 90) unlockSentence();

    $("unlockBar").style.width = `${percent}%`;
    $("unlockPercent").textContent = `${percent}%`;
    $("unlockRow").classList.toggle("done", state.targetUnlocked);
    $("unlockLabel").textContent = state.targetUnlocked
      ? "🔓 Đã mở khóa: câu trả lời khớp trên 90%"
      : "🔒 Gõ khớp trên 90% để mở khóa câu hoàn chỉnh";

    if (state.targetUnlocked) {
      target.textContent = item.en;
      target.classList.remove("hidden-answer", "locked");
      target.classList.add("unlocked");
    } else {
      // Chỉ hiện độ dài từng từ, không lộ nội dung câu.
      target.textContent = item.en.replace(/[.!?]$/, "").split(/\s+/)
        .map((word) => "•".repeat(Math.max(2, word.replace(/[^A-Za-z']/g, "").length)))
        .join("  ");
      target.classList.add("locked");
      target.classList.remove("hidden-answer", "unlocked");
    }

    $("promptLabel").textContent =
      mode === "srs" ? "Ôn SRS: nhớ lại và gõ câu tiếng Anh"
      : mode === "translate" ? "Dịch câu này sang tiếng Anh"
      : mode === "rewrite" ? "Viết lại câu theo cách tự nhiên của bạn"
      : "Nghĩa tiếng Việt";
  }

  function renderLive() {
    const item = current();
    const answerWords = $("answer").value.trim().split(/\s+/).filter(Boolean);
    const targetWords = item.en.replace(/[.!?]$/, "").split(/\s+/);
    if (!answerWords.length) {
      $("liveDiff").textContent = "Gõ đến đâu, từ đúng sẽ chuyển xanh đến đó.";
      return;
    }
    $("liveDiff").innerHTML = answerWords.map((word, i) => {
      const clean = word.toLowerCase().replace(/[^a-z']/g, "");
      const expected = (targetWords[i] || "").toLowerCase().replace(/[^a-z']/g, "");
      const equivalent = equivalentTokens([clean])[0] === equivalentTokens([expected])[0];
      const cls = !expected ? "extra" : equivalent ? "ok" : "wrong";
      return `<span class="${cls}">${escapeHtml(word)}</span>`;
    }).join(" ");
  }

  function resetResult() {
    $("resultTitle").textContent = "Chưa chấm";
    $("score").textContent = "—";
    $("scoreRing").style.setProperty("--p", "0%");
    $("breakdown").innerHTML = "";
    $("variantBox").className = "note";
    $("optimizedBox").className = "note optimized";
    $("srsGradeBox").hidden = true;
    $("feedbackBox").innerHTML = "<p>Điểm 1–100 gồm nội dung, trật tự/ngữ pháp, chính tả và hình thức câu. Biến thể US/UK hợp lệ không bị trừ điểm oan.</p>";
  }

  function showResult(result, title = "Kết quả chấm nhanh") {
    $("resultTitle").textContent = title;
    $("score").textContent = result.score;
    $("scoreRing").style.setProperty("--p", `${result.score}%`);
    $("breakdown").innerHTML = result.breakdown.map(([label, value]) => `
      <div class="bar-row"><span>${escapeHtml(label)}</span><span class="bar"><i style="width:${value}%"></i></span><strong>${value}</strong></div>
    `).join("");
    $("variantBox").className = "note show";
    $("variantBox").innerHTML = `<b>${escapeHtml(result.variant.label)}</b><br>${escapeHtml(result.variant.detail)}`;
    $("optimizedBox").className = "note optimized show";
    $("optimizedBox").innerHTML = (result.score > 90 || state.targetUnlocked)
      ? `<b>Câu tối ưu theo chuẩn ${$("accent").value}:</b><br>${escapeHtml(result.optimized)}`
      : `<b>🔒 Câu tối ưu đang khóa</b><br>Hoàn thành trên 90 để xem câu tối ưu theo chuẩn ${$("accent").value}.`;
    $("feedbackBox").innerHTML = `<ul>${result.feedback.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`;
    if (result.score > 90) { unlockSentence(); renderTarget(); }
    if (isSrs()) showSrsGrades(result.score);
  }

  function check(record = true) {
    const item = current();
    const result = evaluate($("answer").value, item);
    showResult(result);
    if (state.targetUnlocked) explain(false); else renderExplainLocked();
    if (record && !isSrs() && $("answer").value.trim()) {
      state.stats.done += 1;
      state.stats.total += result.score;
      state.stats.best = Math.max(state.stats.best, result.score);
      saveStats();
    }
    return result;
  }

  function renderExplainLocked() {
    $("explainTitle").textContent = "🔒 Đang khóa";
    $("explainBody").innerHTML = "<p>Hoàn thành câu trả lời trên 90% để xem giải thích, từ trọng tâm và mảnh câu.</p>";
  }

  function explain(scroll = true) {
    if (!state.targetUnlocked) { renderExplainLocked(); if (scroll) $("explainCard").scrollIntoView({ behavior: "smooth", block: "nearest" }); return; }
    const item = current();
    $("explainTitle").textContent = item.en;
    $("explainBody").innerHTML = `
      <p><strong>Nghĩa:</strong> ${escapeHtml(item.vi)}</p>
      <p><strong>Từ trọng tâm:</strong> <code>${escapeHtml(item.focus)}</code> — ${escapeHtml(item.focusVi || "xem trong ngữ cảnh của câu")}</p>
      <p><strong>Ngữ pháp:</strong> ${escapeHtml(item.grammar)}</p>
      <p><strong>Tách mảnh câu:</strong></p>
      <div>${(item.chunks || []).map(([en, vi]) =>
        `<span class="chunk"><b>${escapeHtml(en)}</b><small>${escapeHtml(vi)}</small></span>`).join("")}</div>
      <p><strong>Cách nhớ:</strong> đọc nghĩa tiếng Việt → nói từng mảnh tiếng Anh → gõ lại toàn bộ câu mà không nhìn mẫu.</p>
    `;
    if (scroll) $("explainCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function maybeAutoSpeak() {
    if (!$("autoSpeak").checked || state.autoSpoken) return;
    state.autoSpoken = true;
    speak();
  }

  function speak() {
    const item = current();
    if (!("speechSynthesis" in window)) {
      alert("Trình duyệt này chưa hỗ trợ đọc câu.");
      return;
    }
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(convertVariant(item.en, $("accent").value));
    utterance.lang = $("accent").value === "UK" ? "en-GB" : "en-US";
    utterance.rate = 0.88;
    speechSynthesis.speak(utterance);
  }

  // Mục "Tìm chủ đề để luyện": mỗi thẻ là một chủ đề, bấm để luyện ngay.
  function renderList() {
    const query = $("search").value.trim().toLowerCase();
    const byTopic = new Map();
    all.forEach((s) => {
      if (!byTopic.has(s.topic)) byTopic.set(s.topic, []);
      byTopic.get(s.topic).push(s);
    });

    const now = Date.now();
    const cards = [...byTopic.entries()]
      .filter(([topic, rows]) => !query ||
        [topic, ...rows.flatMap((s) => [s.en, s.vi, s.focus, s.level])]
          .join(" ").toLowerCase().includes(query))
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([topic, rows]) => {
        const levels = [...new Set(rows.map((s) => s.level))].sort().join("–");
        const due = rows.filter((s) => {
          const card = state.srsStore.cards[s.id];
          return card && card.state !== "new" && card.due && card.due <= now;
        }).length;
        const fresh = rows.filter((s) => !state.srsStore.cards[s.id] || state.srsStore.cards[s.id].state === "new").length;
        const mastered = rows.filter((s) => state.srsStore.cards[s.id]?.state === "mastered").length;
        return `
        <article class="topic-card">
          <div>
            <span class="tag">${escapeHtml(levels)} · ${rows.length} câu</span>
            <h3>${escapeHtml(topic)}</h3>
          </div>
          <p class="topic-meta">SRS: ${due} câu đến hạn · ${fresh} câu mới · ${mastered} câu đã thuộc</p>
          <div class="topic-actions">
            <button type="button" class="primary" data-topic-practice="${escapeHtml(topic)}">Luyện chủ đề này</button>
            <button type="button" data-topic-srs="${escapeHtml(topic)}">Ôn SRS</button>
          </div>
        </article>`;
      });

    $("topicList").innerHTML = cards.join("") || "<p>Không tìm thấy chủ đề phù hợp.</p>";

    document.querySelectorAll("[data-topic-practice]").forEach((button) => {
      button.addEventListener("click", () => {
        if (isSrs()) $("mode").value = "type";
        $("level").value = "";
        $("topic").value = button.dataset.topicPractice;
        applyFilters();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
    document.querySelectorAll("[data-topic-srs]").forEach((button) => {
      button.addEventListener("click", () => {
        $("level").value = "";
        $("topic").value = button.dataset.topicSrs;
        $("mode").value = "srs";
        startSrs(false);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
  }

  function bind() {
    document.querySelectorAll(".mode-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        if ($("mode").value === tab.dataset.mode) return;
        $("mode").value = tab.dataset.mode;
        $("mode").dispatchEvent(new Event("change"));
      });
    });
    $("mode").addEventListener("change", () => {
      syncModeTabs();
      if (isSrs()) startSrs(false);
      else applyFilters(current() && current().id);
    });
    $("level").addEventListener("change", () => applyFilters());
    $("topic").addEventListener("change", () => applyFilters());
    $("accent").addEventListener("change", () => {
      if ($("answer").value.trim()) check(false);
    });
    $("answer").addEventListener("input", () => { renderLive(); renderTarget(); });
    $("answer").addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") check();
    });
    $("checkBtn").addEventListener("click", () => check());
    $("hintBtn").addEventListener("click", () => {
      const words = tokens(current().en);
      state.hintWords = Math.min(words.length, state.hintWords + 1);
        $("liveDiff").innerHTML = `Gợi ý từ tiếp theo: <strong>${escapeHtml(words.slice(0, state.hintWords).join(" "))}</strong> …`;
      $("answer").focus();
    });
    $("speakBtn").addEventListener("click", speak);
    $("explainBtn").addEventListener("click", () => explain());
    const goToSentence = (delta) => {
      if (isSrs() && state.srsComplete) {
        if (delta > 0) startSrs(true);
        return;
      }
      if (!state.filtered.length) return;
      state.index = (state.index + delta + state.filtered.length) % state.filtered.length;
      renderSentence();
    };
    $("prevBtn").addEventListener("click", () => goToSentence(-1));
    $("nextBtn").addEventListener("click", () => goToSentence(1));
    document.addEventListener("keydown", (event) => {
      if (!event.altKey) return;
      if (event.key === "ArrowLeft") { event.preventDefault(); goToSentence(-1); }
      if (event.key === "ArrowRight") { event.preventDefault(); goToSentence(1); }
    });
    $("autoSpeak").addEventListener("change", () => {
      localStorage.setItem("typeEnglishLocalAutoSpeak", $("autoSpeak").checked ? "1" : "0");
    });
    document.querySelectorAll(".grade").forEach((button) => {
      button.addEventListener("click", () => gradeSrs(button.dataset.grade));
    });
    $("srsStartBtn").addEventListener("click", () => {
      $("mode").value = "srs";
      startSrs(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    $("srsNewLimit").addEventListener("change", () => {
      localStorage.setItem("typeEnglishLocalSrsNewLimit", $("srsNewLimit").value);
      if (isSrs()) startSrs(false);
    });
    $("srsResetBtn").addEventListener("click", () => {
      if (!confirm("Đặt lại toàn bộ lịch ôn SRS trên trình duyệt này?")) return;
      state.srsStore = SRS.createStore();
      saveSrs();
          if (isSrs()) startSrs(false);
    });
    $("srsExportBtn").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(state.srsStore, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "type-english-srs-progress.json";
      link.click();
      URL.revokeObjectURL(link.href);
    });
    $("srsImportBtn").addEventListener("click", () => $("srsImportFile").click());
    $("srsImportFile").addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      try {
        state.srsStore = SRS.normalizeStore(JSON.parse(await file.text()));
        saveSrs();
        if (isSrs()) startSrs(false);
        alert("Đã nhập tiến độ SRS.");
      } catch {
        alert("File tiến độ không hợp lệ.");
      }
      event.target.value = "";
    });
    $("search").addEventListener("input", renderList);
  }

  if (!all.length) {
    document.body.insertAdjacentHTML("afterbegin", "<p style='padding:1rem'>Chưa có dữ liệu. Hãy chạy generate_sentences.py để tạo data/sentences.js.</p>");
    return;
  }

  fillFilters();
  $("autoSpeak").checked = localStorage.getItem("typeEnglishLocalAutoSpeak") !== "0";
  const savedLimit = localStorage.getItem("typeEnglishLocalSrsNewLimit");
  if (savedLimit !== null) $("srsNewLimit").value = savedLimit;
  bind();
  renderStats();
  renderSrsPanel();
  applyFilters();
})();
