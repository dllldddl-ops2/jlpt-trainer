const KEY = "jlptAdaptiveTrainer.v1";
const DEFAULT = {
  history: [],
  answerLog: [],
  streak: 0,
  lastStudyDate: null,
  sessionLength: 20,
  grammarRate: 30,
  currentSession: null
};

let state = load();

function clone(x) { return JSON.parse(JSON.stringify(x)); }
function load() {
  try {
    return { ...clone(DEFAULT), ...(JSON.parse(localStorage.getItem(KEY) || "null") || {}) };
  } catch (e) {
    return clone(DEFAULT);
  }
}
function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
function today() { return new Date().toLocaleDateString("sv-SE"); }
function fmtDate(iso) {
  const d = new Date(iso + "T00:00:00");
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

function levelStats(lv, recent = 60) {
  const a = state.answerLog.filter(x => x.lv === lv).slice(-recent);
  const c = a.filter(x => x.ok).length;
  return { count: a.length, correct: c, acc: a.length ? c / a.length : 0 };
}
function typeStats(type, recent = 60) {
  const a = state.answerLog.filter(x => x.type === type).slice(-recent);
  const c = a.filter(x => x.ok).length;
  return { count: a.length, correct: c, acc: a.length ? c / a.length : 0 };
}

// 급수별 승급 게이트. N3가 충분히 안정되기 전에는 N1 비중이 크게 오르지 않는다.
function getWeights() {
  const s3 = levelStats("N3");
  const s2 = levelStats("N2");
  const s1 = levelStats("N1");
  let n3 = 0.68, n2 = 0.27, n1 = 0.05;

  if (s3.count >= 10 && s3.acc >= 0.80) {
    const p3 = Math.min(1, (s3.acc - 0.80) / 0.15);
    n3 -= 0.18 + 0.12 * p3;
    n2 += 0.16 + 0.08 * p3;
    n1 += 0.02 + 0.04 * p3;
  }

  if (s2.count >= 10 && s2.acc >= 0.65) {
    const p2 = Math.min(1, (s2.acc - 0.65) / 0.25);
    n2 -= 0.10 + 0.12 * p2;
    n1 += 0.10 + 0.12 * p2;
  }

  if (s1.count >= 10 && s1.acc < 0.55) {
    n1 -= 0.08;
    n2 += 0.06;
    n3 += 0.02;
  }

  const floor = 0.04;
  n3 = Math.max(floor, n3);
  n2 = Math.max(floor, n2);
  n1 = Math.max(floor, n1);
  const sum = n3 + n2 + n1;
  return { N3: n3 / sum, N2: n2 / sum, N1: n1 / sum };
}

function pickLevel() {
  const w = getWeights();
  const r = Math.random();
  return r < w.N3 ? "N3" : r < w.N3 + w.N2 ? "N2" : "N1";
}

// 오답 가중치는 과거 로그만 본다. 현재 세션에서 방금 틀린 문제를 즉시 반복하지 않는다.
function mistakesBeforeSession(session) {
  const sessionStart = new Date(session.startedAt).getTime();
  const m = {};
  state.answerLog
    .filter(x => !x.ok && new Date(x.at).getTime() < sessionStart)
    .slice(-80)
    .forEach(x => { m[x.id] = (m[x.id] || 0) + 1; });
  return m;
}

function weightedPick(pool, mistakeMap) {
  if (!pool.length) return null;
  const weighted = [];
  pool.forEach(q => {
    const n = 1 + Math.min(3, mistakeMap[q.id] || 0);
    for (let i = 0; i < n; i++) weighted.push(q);
  });
  return weighted[Math.floor(Math.random() * weighted.length)] || pool[0];
}

function chooseQuestion(session) {
  // 핵심 수정: 같은 세션에서 이미 출제한 id는 어떤 fallback에서도 제외한다.
  const unused = BANK.filter(q => !session.askedIds.includes(q.id));
  if (!unused.length) return null;

  const wantGrammar = Math.random() < state.grammarRate / 100;
  const wantedType = wantGrammar ? "grammar" : "vocab";
  const wantedLevel = pickLevel();
  const mistakeMap = mistakesBeforeSession(session);

  // 1) 원하는 급수 + 유형
  let pool = unused.filter(q => q.lv === wantedLevel && q.type === wantedType);
  // 2) 유형 유지, 다른 급수 허용
  if (!pool.length) pool = unused.filter(q => q.type === wantedType);
  // 3) 급수 유지, 다른 유형 허용
  if (!pool.length) pool = unused.filter(q => q.lv === wantedLevel);
  // 4) 그래도 없으면 아직 안 나온 문항 전체
  if (!pool.length) pool = unused;

  return weightedPick(pool, mistakeMap);
}

function updateStreak() {
  const t = today();
  if (state.lastStudyDate === t) return;
  if (!state.lastStudyDate) state.streak = 1;
  else {
    const diff = Math.round((new Date(t + "T00:00:00") - new Date(state.lastStudyDate + "T00:00:00")) / 86400000);
    state.streak = diff === 1 ? state.streak + 1 : 1;
  }
  state.lastStudyDate = t;
}

function selectSessionLength(n) {
  state.sessionLength = Math.min(Number(n), BANK.length);
  save();
  renderHome();
}

function setGrammarRate(n) {
  state.grammarRate = Number(n);
  save();
  renderHome();
}

function startSession() {
  updateStreak();
  const target = Math.min(state.sessionLength, BANK.length);
  state.currentSession = {
    startedAt: new Date().toISOString(),
    target,
    answered: 0,
    correct: 0,
    wrong: 0,
    answers: [],
    askedIds: [],
    currentId: null,
    answeredCurrent: false
  };
  save();
  nextQuestion();
}

function nextQuestion() {
  const s = state.currentSession;
  if (!s) return;
  if (s.answered >= s.target) {
    finishSession();
    return;
  }
  const q = chooseQuestion(s);
  if (!q) {
    finishSession();
    return;
  }
  s.currentId = q.id;
  s.answeredCurrent = false;
  s.askedIds.push(q.id);
  save();
  renderQuiz(q);
}

function answerQuestion(i) {
  const s = state.currentSession;
  if (!s || s.answeredCurrent) return;
  const q = BANK.find(x => x.id === s.currentId);
  const ok = q.o[i] === q.a;
  s.answeredCurrent = true;
  s.answered++;
  ok ? s.correct++ : s.wrong++;
  s.answers.push({ id: q.id, lv: q.lv, type: q.type, ok, selected: q.o[i], at: new Date().toISOString() });
  state.answerLog.push({ id: q.id, lv: q.lv, type: q.type, ok, at: new Date().toISOString() });
  if (state.answerLog.length > 1000) state.answerLog = state.answerLog.slice(-1000);
  save();

  document.querySelectorAll(".option").forEach((b, j) => {
    if (q.o[j] === q.a) b.classList.add("correct");
    else if (j === i) b.classList.add("wrong");
    else b.classList.add("dim");
  });

  const ex = document.getElementById("explain");
  ex.classList.add("show");
  ex.innerHTML = `
    <div class="result" style="color:${ok ? 'var(--good)' : 'var(--bad)'}">${ok ? '정답' : '오답'}</div>
    <div class="meaning"><b>${q.type === "vocab" ? `${q.q} — ${q.a}` : `정답: ${q.a}`}</b></div>
    <div class="example"><div class="jp">${q.j}</div><div class="ko">${q.k}</div></div>
    <div class="note">${q.n}</div>
    <button class="next" onclick="nextQuestion()">${s.answered >= s.target ? '세션 결과 보기' : '다음 문제'}</button>`;
  updateQuizMeta();
}

function finishSession() {
  const s = state.currentSession;
  if (!s) return;
  const rec = {
    id: Date.now(),
    date: today(),
    startedAt: s.startedAt,
    finishedAt: new Date().toISOString(),
    correct: s.correct,
    wrong: s.wrong,
    answers: s.answers,
    weights: getWeights()
  };
  state.history.unshift(rec);
  state.history = state.history.slice(0, 120);
  state.currentSession = null;
  save();
  switchTab("summary");
  renderAll();
}

function sessionSummary(rec) {
  if (!rec) return "아직 완료된 학습 세션이 없습니다.";
  const a = rec.answers;
  const total = a.length;
  const acc = total ? Math.round(rec.correct / total * 100) : 0;
  const byLevel = ["N3", "N2", "N1"].map(lv => {
    const x = a.filter(v => v.lv === lv);
    const c = x.filter(v => v.ok).length;
    return x.length ? `${lv}: ${c}/${x.length} (${Math.round(c / x.length * 100)}%)` : `${lv}: 미출제`;
  });
  const byType = ["vocab", "grammar"].map(type => {
    const x = a.filter(v => v.type === type);
    const c = x.filter(v => v.ok).length;
    return x.length
      ? `${type === "vocab" ? "어휘" : "문법"}: ${c}/${x.length} (${Math.round(c / x.length * 100)}%)`
      : `${type === "vocab" ? "어휘" : "문법"}: 미출제`;
  });
  const wrongs = a.filter(x => !x.ok).map(x => {
    const q = BANK.find(b => b.id === x.id);
    return `- [${q.lv}/${q.type === "vocab" ? "어휘" : "문법"}] ${q.q}${q.r ? ` (${q.r})` : ""} | 내 답: ${x.selected} | 정답: ${q.a}`;
  });
  const w = getWeights();
  const weakest = ["N3", "N2", "N1"].map(lv => ({ lv, ...levelStats(lv) })).filter(x => x.count).sort((a, b) => a.acc - b.acc)[0];
  const weakType = ["vocab", "grammar"].map(type => ({ type, ...typeStats(type) })).filter(x => x.count).sort((a, b) => a.acc - b.acc)[0];

  return `[JLPT 적응형 학습 세션 요약]\n날짜: ${rec.date}\n총 문제: ${total}\n정답: ${rec.correct}\n오답: ${rec.wrong}\n정답률: ${acc}%\n\n[이번 세션 급수별]\n${byLevel.join("\n")}\n\n[이번 세션 유형별]\n${byType.join("\n")}\n\n[현재 자동 출제 비율]\nN3 ${Math.round(w.N3 * 100)}% / N2 ${Math.round(w.N2 * 100)}% / N1 ${Math.round(w.N1 * 100)}%\n\n[최근 누적 취약도]\n가장 취약한 급수: ${weakest ? `${weakest.lv} (${Math.round(weakest.acc * 100)}%, 최근 ${weakest.count}문제)` : "데이터 부족"}\n가장 취약한 유형: ${weakType ? `${weakType.type === "vocab" ? "어휘" : "문법"} (${Math.round(weakType.acc * 100)}%, 최근 ${weakType.count}문제)` : "데이터 부족"}\n\n[이번 세션 오답]\n${wrongs.length ? wrongs.join("\n") : "- 오답 없음"}\n\n[ChatGPT 요청]\n위 기록을 바탕으로 내 JLPT 취약점을 분석해줘.\n1) 단순 실수와 실제 취약 개념을 구분하고\n2) 헷갈리는 유의어·문법 표현을 묶어 설명하고\n3) 다음 학습에서 어떤 급수와 문제 유형 비중을 높일지 제안해줘.\n필요하면 오답 항목만 이용해 10문제 보충 퀴즈도 만들어줘.`;
}

async function copySummary() {
  const ta = document.getElementById("summaryText");
  if (!ta) return;
  try {
    await navigator.clipboard.writeText(ta.value);
    document.getElementById("copyStatus").textContent = "복사됨 — ChatGPT에 그대로 붙여넣으면 됩니다.";
  } catch (e) {
    ta.focus();
    ta.select();
    document.execCommand("copy");
    document.getElementById("copyStatus").textContent = "복사를 시도했습니다. 붙여넣기로 확인하세요.";
  }
}

function resetData() {
  if (!confirm("학습 기록과 적응형 비율을 모두 초기화할까요?")) return;
  localStorage.removeItem(KEY);
  state = clone(DEFAULT);
  renderAll();
}

function renderHome() {
  const c = document.getElementById("homeContent");
  if (state.currentSession) {
    const q = BANK.find(x => x.id === state.currentSession.currentId);
    q ? renderQuiz(q) : nextQuestion();
    return;
  }

  const w = getWeights();
  const maxQuestions = BANK.length;
  const lengths = [10, 20, 30, 50, 100].filter(n => n <= maxQuestions);

  c.innerHTML = `
    <div class="card hero">
      <div class="pill">자동 난이도 조절</div>
      <h2>N3부터 시작해 N1까지</h2>
      <p>N3 비중을 높게 시작하고 최근 정답률이 올라갈수록 N2·N1 비중을 자동으로 늘립니다. 같은 세션에서는 동일 문제가 다시 나오지 않습니다.</p>
      <div class="ratio">${["N3", "N2", "N1"].map(lv => `<div class="ratioBox"><div class="lv">${lv}</div><div class="pct">${Math.round(w[lv] * 100)}%</div></div>`).join("")}</div>
    </div>

    <div class="sectionTitle">문제 수 선택</div>
    <div class="choiceGrid sessionChoices">
      ${lengths.map(n => `<button class="choiceBtn ${state.sessionLength === n ? "selected" : ""}" onclick="selectSessionLength(${n})"><b>${n}</b><span>문제</span></button>`).join("")}
    </div>

    <div class="sectionTitle">문법 비중</div>
    <div class="choiceGrid grammarChoices">
      ${[20, 30, 40, 50].map(n => `<button class="choiceBtn compact ${state.grammarRate === n ? "selected" : ""}" onclick="setGrammarRate(${n})"><b>${n}%</b><span>문법</span></button>`).join("")}
    </div>

    <div class="startSummary">이번 세션 · <b>${state.sessionLength}문제</b> · 문법 약 <b>${Math.round(state.sessionLength * state.grammarRate / 100)}문제</b></div>
    <button class="primary" onclick="startSession()">${state.sessionLength}문제 학습 시작</button>
    <div class="footnote">오답 문항은 다음 세션에서 재출제 확률이 높아집니다. 현재 세션 안에서는 동일 문항을 반복하지 않습니다. 문제은행은 360문항입니다.</div>`;
}

function renderQuiz(q) {
  const c = document.getElementById("homeContent");
  const s = state.currentSession;
  if (!s) return renderHome();
  c.innerHTML = `
    <div class="progressWrap"><div class="metaLine"><span id="quizCount">${s.answered} / ${s.target}</span><span id="quizScore">정답 ${s.correct} · 오답 ${s.wrong}</span></div><div class="bar"><div id="quizBar" style="width:${Math.round(s.answered / s.target * 100)}%"></div></div></div>
    <div class="card qcard">
      <div class="qtop"><span class="level">${q.lv}</span><span class="qtype">${q.type === "vocab" ? "어휘" : "문법"}</span></div>
      ${q.type === "vocab" ? `<div class="word">${q.q}</div><div class="reading">${q.r}</div>` : `<div class="grammarText">${q.q.replace("＿＿", "<u>＿＿</u>")}</div>`}
      <div class="prompt">${q.type === "vocab" ? "가장 가까운 뜻을 고르세요." : "빈칸에 가장 자연스러운 표현을 고르세요."}</div>
      <div class="options">${q.o.map((x, i) => `<button class="option" onclick="answerQuestion(${i})">${String.fromCharCode(65 + i)}. ${x}</button>`).join("")}</div>
      <div class="explain" id="explain"></div>
    </div>`;
}

function updateQuizMeta() {
  const s = state.currentSession;
  if (!s) return;
  document.getElementById("quizCount").textContent = `${s.answered} / ${s.target}`;
  document.getElementById("quizScore").textContent = `정답 ${s.correct} · 오답 ${s.wrong}`;
  document.getElementById("quizBar").style.width = `${Math.round(s.answered / s.target * 100)}%`;
}

function renderHistory() {
  const c = document.getElementById("historyContent");
  if (!state.history.length) {
    c.innerHTML = `<div class="card empty">아직 완료된 학습 기록이 없습니다.<br>첫 세션을 끝내면 누적 기록을 확인할 수 있습니다.</div>`;
    return;
  }
  c.innerHTML = state.history.map(r => {
    const a = Math.round(r.correct / (r.correct + r.wrong) * 100);
    const w = r.weights || getWeights();
    return `<div class="historyItem"><div class="historyTop"><div class="historyDate">${fmtDate(r.date)}</div><div class="historyScore">${r.correct}/${r.correct + r.wrong} · ${a}%</div></div><div class="historySub">출제 비율 N3 ${Math.round(w.N3 * 100)}% · N2 ${Math.round(w.N2 * 100)}% · N1 ${Math.round(w.N1 * 100)}%</div></div>`;
  }).join("");
}

function renderSummary() {
  const c = document.getElementById("summaryContent");
  const text = sessionSummary(state.history[0]);
  c.innerHTML = `<div class="card summary"><div class="pill">CHATGPT HANDOFF</div><h2>학습 요약 복사</h2><p>세션 결과·오답·현재 난이도 비율을 한 번에 정리합니다. 아래 내용을 복사해서 ChatGPT에 붙여넣으면 바로 분석을 이어갈 수 있습니다.</p><textarea id="summaryText" readonly></textarea><button class="primary" onclick="copySummary()">요약 전체 복사</button><div class="copyStatus" id="copyStatus"></div><button class="secondary danger" onclick="resetData()">모든 학습 기록 초기화</button></div>`;
  document.getElementById("summaryText").value = text;
}

function renderAll() {
  document.getElementById("streak").textContent = `${state.streak || 0}일`;
  renderHome();
  renderHistory();
  renderSummary();
}

function switchTab(name) {
  document.querySelectorAll(".tab").forEach(x => x.classList.toggle("active", x.dataset.tab === name));
  document.querySelectorAll(".panel").forEach(x => x.classList.toggle("active", x.id === name));
  if (name === "history") renderHistory();
  if (name === "summary") renderSummary();
}

document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => switchTab(b.dataset.tab)));
if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
renderAll();
