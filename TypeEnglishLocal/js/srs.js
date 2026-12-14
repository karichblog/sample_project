/*
 * Ôn tập giãn cách (SRS) cho TypeEnglish Local.
 * Thuật toán dựa trên ý tưởng SM-2, rút gọn cho việc gõ câu:
 * - Again: quên / sai nhiều  -> ôn lại sau 10 phút, giảm ease
 * - Hard : nhớ nhưng khó    -> khoảng ngắn hơn
 * - Good : nhớ đúng         -> 1 ngày -> 3 ngày -> nhân với ease
 * - Easy : nhớ rất dễ       -> khoảng dài hơn, tăng ease
 * Toàn bộ tiến độ nằm trong localStorage, không dùng database.
 */
(function (global) {
  "use strict";

  var DAY = 24 * 60 * 60 * 1000;
  var MINUTE = 60 * 1000;

  function todayKey(now) {
    var d = new Date(now || Date.now());
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function createStore() {
    return { version: 1, cards: {}, daily: {} };
  }

  function normalizeStore(raw) {
    if (!raw || typeof raw !== "object") return createStore();
    if (!raw.cards || typeof raw.cards !== "object") raw.cards = {};
    if (!raw.daily || typeof raw.daily !== "object") raw.daily = {};
    raw.version = 1;
    return raw;
  }

  function newCard() {
    return {
      state: "new", // new | learning | review | mastered
      reps: 0,
      lapses: 0,
      ease: 2.5,
      intervalDays: 0,
      due: null,
      lastScore: null,
      lastReviewedAt: null
    };
  }

  function ensureCard(store, id) {
    if (!store.cards[id]) store.cards[id] = newCard();
    return store.cards[id];
  }

  // Điểm gõ câu 1-100 -> mức tự đánh giá gợi ý.
  function gradeFromScore(score) {
    if (score >= 95) return "easy";
    if (score >= 80) return "good";
    if (score >= 55) return "hard";
    return "again";
  }

  function clampEase(ease) {
    return Math.max(1.3, Math.min(2.8, Math.round(ease * 100) / 100));
  }

  // Tính khoảng ôn tiếp theo (số ngày, có thể là phân số cho 10 phút).
  function nextIntervalDays(card, grade) {
    var interval = Number(card.intervalDays) || 0;
    var ease = Number(card.ease) || 2.5;
    if (grade === "again") return 10 * MINUTE / DAY;
    if (grade === "hard") return interval <= 0 ? 1 : Math.max(1, Math.round(interval * 1.2));
    if (grade === "easy") return interval <= 0 ? 4 : Math.max(4, Math.round(interval * ease * 1.3));
    // good
    if (card.reps <= 0 || interval <= 0) return 1;
    if (card.reps === 1) return 3;
    return Math.max(3, Math.round(interval * ease));
  }

  function formatInterval(days) {
    if (days < 1) return Math.round(days * 24 * 60) + " phút";
    if (days === 1) return "1 ngày";
    if (days < 30) return days + " ngày";
    if (days < 365) return Math.round(days / 30 * 10) / 10 + " tháng";
    return Math.round(days / 365 * 10) / 10 + " năm";
  }

  function previewIntervals(card) {
    return {
      again: formatInterval(nextIntervalDays(card, "again")),
      hard: formatInterval(nextIntervalDays(card, "hard")),
      good: formatInterval(nextIntervalDays(card, "good")),
      easy: formatInterval(nextIntervalDays(card, "easy"))
    };
  }

  function applyGrade(store, id, grade, score, now) {
    now = now || Date.now();
    var card = ensureCard(store, id);
    var wasNew = card.state === "new";
    var days = nextIntervalDays(card, grade);

    if (grade === "again") {
      card.lapses += 1;
      card.reps = 0;
      card.ease = clampEase(card.ease - 0.2);
      card.state = "learning";
    } else {
      card.reps += 1;
      if (grade === "hard") card.ease = clampEase(card.ease - 0.15);
      if (grade === "easy") card.ease = clampEase(card.ease + 0.15);
      card.state = days >= 21 ? "mastered" : "review";
    }
    card.intervalDays = days;
    card.due = now + days * DAY;
    card.lastScore = typeof score === "number" ? score : card.lastScore;
    card.lastReviewedAt = now;

    var key = todayKey(now);
    if (!store.daily[key]) store.daily[key] = { reviews: 0, newIntroduced: 0 };
    store.daily[key].reviews += 1;
    if (wasNew) store.daily[key].newIntroduced += 1;

    return card;
  }

  function newIntroducedToday(store, now) {
    var entry = store.daily[todayKey(now)];
    return entry ? entry.newIntroduced || 0 : 0;
  }

  /*
   * Hàng đợi ôn: câu đến hạn trước (quá hạn lâu nhất trước),
   * sau đó câu mới trong giới hạn mỗi ngày.
   * newLimit = 0 nghĩa là không giới hạn câu mới.
   */
  function buildQueue(sentences, store, now, newLimit, includeExtraNew) {
    now = now || Date.now();
    var due = [];
    var fresh = [];
    sentences.forEach(function (sentence) {
      var card = store.cards[sentence.id];
      if (!card || card.state === "new") fresh.push(sentence);
      else if (card.due && card.due <= now) due.push(sentence);
    });
    due.sort(function (a, b) {
      return (store.cards[a.id].due || 0) - (store.cards[b.id].due || 0);
    });

    var allowance = fresh.length;
    if (!includeExtraNew && newLimit > 0) {
      allowance = Math.max(0, newLimit - newIntroducedToday(store, now));
    }
    return {
      queue: due.concat(fresh.slice(0, allowance)),
      dueCount: due.length,
      newAvailable: fresh.length,
      newInQueue: Math.min(fresh.length, allowance)
    };
  }

  function stats(sentences, store, now) {
    now = now || Date.now();
    var result = { due: 0, fresh: 0, learning: 0, review: 0, mastered: 0, nextDue: null };
    sentences.forEach(function (sentence) {
      var card = store.cards[sentence.id];
      if (!card || card.state === "new") { result.fresh += 1; return; }
      if (card.state === "learning") result.learning += 1;
      else if (card.state === "mastered") result.mastered += 1;
      else result.review += 1;
      if (card.due && card.due <= now) result.due += 1;
      else if (card.due && (!result.nextDue || card.due < result.nextDue)) result.nextDue = card.due;
    });
    var today = store.daily[todayKey(now)] || { reviews: 0, newIntroduced: 0 };
    result.reviewsToday = today.reviews || 0;
    result.newToday = today.newIntroduced || 0;
    return result;
  }

  var api = {
    DAY: DAY,
    todayKey: todayKey,
    createStore: createStore,
    normalizeStore: normalizeStore,
    newCard: newCard,
    ensureCard: ensureCard,
    gradeFromScore: gradeFromScore,
    nextIntervalDays: nextIntervalDays,
    formatInterval: formatInterval,
    previewIntervals: previewIntervals,
    applyGrade: applyGrade,
    buildQueue: buildQueue,
    stats: stats
  };

  global.TypeEnglishSRS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
