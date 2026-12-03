/* ==========================================================================
   三源热泵（TRNSYS）科研级文献研读工作台 v4.0 - 核心交互与存储引擎 (app.js)
   ========================================================================== */

const DB_NAME = 'TriSourceHP_DB';
const DB_VERSION = 1;
const STORE_NAME = 'papers';
const LS_FALLBACK_KEY = 'TriSourceHP_Papers_Fallback';
const LS_THEME_KEY = 'TriSourceHP_Theme';
const LS_DRAFT_KEY = 'TriSourceHP_EditorDraft';
const PAGE_SIZE = 12;

let papers = [];
let selectedIds = new Set();
let activeTag = '';
let currentView = 'card'; // 'card' | 'matrix' | 'evidence'
let isCompact = false;
let currentPage = 1;
let collapsedGroups = new Set();
let currentEvidences = [];
let currentImageData = '';
let debounceTimer = null;
let draftTimer = null;
let useLocalStorageFallback = false;

/* ==================== 1. 存储层 (IndexedDB + localStorage 降级) ==================== */

function openDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('IndexedDB not supported'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGetAllPapers() {
  if (useLocalStorageFallback) {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : [];
  }
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('IndexedDB 读取失败，降级至 localStorage:', err);
    useLocalStorageFallback = true;
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : [];
  }
}

async function dbSaveAllPapers(list) {
  if (useLocalStorageFallback) {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(list));
    return;
  }
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      list.forEach((item) => store.put(item));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('IndexedDB 写入失败，降级至 localStorage:', err);
    useLocalStorageFallback = true;
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(list));
  }
}

async function dbPutPaper(paper) {
  const idx = papers.findIndex((p) => p.id === paper.id);
  if (idx >= 0) {
    papers[idx] = paper;
  } else {
    papers.unshift(paper);
  }
  await dbSaveAllPapers(papers);
}

async function dbDeletePaper(id) {
  papers = papers.filter((p) => p.id !== id);
  selectedIds.delete(id);
  await dbSaveAllPapers(papers);
}

/* ==================== 2. 初始化与全局快捷键 ==================== */

window.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  populateChapterSelect();

  const existing = await dbGetAllPapers();
  const seedVer = typeof DATA_SEED_VERSION !== 'undefined' ? DATA_SEED_VERSION : '';
  const savedSeedVer = localStorage.getItem('TriSourceHP_SeedVersion') || '';

  if (!existing || existing.length === 0) {
    papers = JSON.parse(JSON.stringify(DEFAULT_PAPERS || []));
    await dbSaveAllPapers(papers);
    if (seedVer) localStorage.setItem('TriSourceHP_SeedVersion', seedVer);
  } else if (seedVer && savedSeedVer !== seedVer) {
    papers = existing.filter((p) => !(p.id === 'p4' && p.status === 'TODO'));
    (DEFAULT_PAPERS || []).forEach((def) => {
      const idx = papers.findIndex((p) => p.id === def.id);
      if (idx >= 0) {
        papers[idx] = JSON.parse(JSON.stringify(def));
      } else {
        papers.push(JSON.parse(JSON.stringify(def)));
      }
    });
    await dbSaveAllPapers(papers);
    localStorage.setItem('TriSourceHP_SeedVersion', seedVer);
  } else {
    papers = existing;
  }

  renderAll();
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    const editorModal = document.getElementById('editorModal');
    if (editorModal && editorModal.classList.contains('open')) {
      e.preventDefault();
      savePaper();
    }
  } else if (e.key === 'Escape') {
    ['editorModal', 'batchImportModal', 'synthesisModal'].forEach((id) => {
      const el = document.getElementById(id);
      if (el && el.classList.contains('open')) {
        closeModal(id);
      }
    });
  }
});

function populateChapterSelect() {
  const sel = document.getElementById('f_chapterRef');
  if (!sel) return;
  const opts = typeof CHAPTER_OPTIONS !== 'undefined' ? CHAPTER_OPTIONS : ['未指定章节'];
  sel.innerHTML = opts.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
}

/* ==================== 3. 主题、紧凑模式与视图切换 ==================== */

function initTheme() {
  const saved = localStorage.getItem(LS_THEME_KEY) || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  updateThemeBtnText(saved);
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem(LS_THEME_KEY, next);
  updateThemeBtnText(next);
}

function updateThemeBtnText(theme) {
  const btn = document.getElementById('themeToggleBtn');
  if (btn) {
    btn.textContent = theme === 'dark' ? '☀️ 浅色' : '🌙 暗色';
  }
}

function toggleCompactMode() {
  isCompact = !isCompact;
  const btn = document.getElementById('compactToggleBtn');
  if (btn) {
    btn.classList.toggle('btn-primary', isCompact);
    btn.classList.toggle('btn-outline', !isCompact);
  }
  document.querySelectorAll('#mainContent .card-grid').forEach((grid) => {
    grid.classList.toggle('compact-mode', isCompact);
  });
}

function switchView(v) {
  currentView = v;
  ['card', 'matrix', 'evidence'].forEach((name) => {
    const tab = document.getElementById('tab' + name.charAt(0).toUpperCase() + name.slice(1));
    if (tab) tab.classList.toggle('active', name === v);
  });
  renderMainContent();
}

/* ==================== 4. 筛选、检索、分组与主渲染 ==================== */

function debouncedRender() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    currentPage = 1;
    renderAll();
  }, 300);
}

function resetPageAndRender() {
  currentPage = 1;
  renderAll();
}

function getSearchQuery() {
  const el = document.getElementById('searchInput');
  return el ? el.value.trim() : '';
}

function getFilteredPapers() {
  const q = getSearchQuery().toLowerCase();
  const cat = document.getElementById('categoryFilter')?.value || 'ALL';
  const status = document.getElementById('statusFilter')?.value || 'ALL';

  return papers.filter((p) => {
    if (cat !== 'ALL' && p.category !== cat) return false;
    if (status !== 'ALL' && p.status !== status) return false;
    if (activeTag && !(p.tags || '').toLowerCase().includes(activeTag.toLowerCase())) return false;

    if (!q) return true;
    const evText = (p.evidences || [])
      .map((e) => `${e.claim || ''} ${e.evidence || ''} ${e.location || ''}`)
      .join(' ');
    const haystack = [
      p.titleZh,
      p.titleEn,
      p.authors,
      p.journal,
      p.yearDoi,
      p.tags,
      p.oneLiner,
      p.s1,
      p.s2,
      p.s3a,
      p.s3b,
      p.s3c,
      p.missingInfo,
      p.s5,
      p.s6,
      p.s7,
      p.s8,
      evText
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

function renderAll() {
  renderStats();
  renderTags();
  updateSelectionBar();
  renderMainContent();
}

function renderStats() {
  const grid = document.getElementById('statsGrid');
  if (!grid) return;

  const total = papers.length;
  const doneCount = papers.filter((p) => p.status === 'DONE').length;
  const sciCount = papers.filter((p) => p.category === 'SCI').length;
  const cnCount = papers.filter((p) => p.category === 'CN').length;
  const evCount = papers.reduce((sum, p) => sum + ((p.evidences && p.evidences.length) || 0), 0);

  grid.innerHTML = `
    <div class="stat-card">
      <div>
        <div class="label">文献库总量</div>
        <div class="value">${total} 篇</div>
        <div class="sub">SCI ${sciCount} 篇 · 中文核心 ${cnCount} 篇</div>
      </div>
      <div class="stat-icon">📚</div>
    </div>
    <div class="stat-card">
      <div>
        <div class="label">深度审计进度</div>
        <div class="value">${doneCount} / ${total}</div>
        <div class="sub">完成率 ${total ? Math.round((doneCount / total) * 100) : 0}%（待补充 ${total - doneCount} 篇）</div>
      </div>
      <div class="stat-icon">✅</div>
    </div>
    <div class="stat-card">
      <div>
        <div class="label">可溯源证据锚点</div>
        <div class="value">${evCount} 条</div>
        <div class="sub">Claim–Evidence–Location 锁定</div>
      </div>
      <div class="stat-icon">🧾</div>
    </div>
    <div class="stat-card">
      <div>
        <div class="label">已勾选综述素材</div>
        <div class="value">${selectedIds.size} 篇</div>
        <div class="sub">支持一键导出 Word / AI Prompt</div>
      </div>
      <div class="stat-icon">✍️</div>
    </div>
  `;
}

function renderTags() {
  const bar = document.getElementById('tagBar');
  if (!bar) return;

  const tagCounts = {};
  papers.forEach((p) => {
    const tokens = (p.tags || '').split(/\s+/).filter((t) => t.startsWith('#'));
    tokens.forEach((t) => {
      tagCounts[t] = (tagCounts[t] || 0) + 1;
    });
  });

  const sortedTags = Object.entries(tagCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16);

  let html = `<span style="font-size:12px; color:var(--text-muted); font-weight:600;">🏷️ 高频锚点：</span>`;
  html += `<button class="tag-pill ${activeTag === '' ? 'active' : ''}" onclick="setTagFilter('')">全部</button>`;
  sortedTags.forEach(([tag, count]) => {
    const isAct = activeTag === tag;
    html += `<button class="tag-pill ${isAct ? 'active' : ''}" onclick="setTagFilter('${escapeHtml(tag)}')">${escapeHtml(tag)} (${count})</button>`;
  });
  bar.innerHTML = html;
}

function setTagFilter(tag) {
  activeTag = activeTag === tag ? '' : tag;
  currentPage = 1;
  renderAll();
}

function renderMainContent() {
  const container = document.getElementById('mainContent');
  if (!container) return;

  const filtered = getFilteredPapers();
  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="paper-card" style="text-align:center; padding:42px 20px;">
        <div style="font-size:32px; margin-bottom:10px;">🔍</div>
        <div style="font-size:15px; font-weight:700; color:var(--primary); margin-bottom:6px;">未检索到匹配的文献</div>
        <div style="font-size:13px; color:var(--text-muted);">尝试清空搜索关键词、切换筛选条件，或点击右上角「＋ 新增精读卡」。</div>
      </div>
    `;
    return;
  }

  if (currentView === 'matrix') {
    renderMatrixView(container, filtered);
  } else if (currentView === 'evidence') {
    renderEvidenceView(container, filtered);
  } else {
    renderCardView(container, filtered);
  }
}

function renderCardView(container, filtered) {
  const groupBy = document.getElementById('groupByFilter')?.value || 'NONE';
  const q = getSearchQuery();

  if (groupBy === 'NONE') {
    const visible = filtered.slice(0, currentPage * PAGE_SIZE);
    let html = `<div class="card-grid ${isCompact ? 'compact-mode' : ''}">`;
    html += visible.map((p) => buildPaperCardHTML(p, q)).join('');
    html += `</div>`;

    if (visible.length < filtered.length) {
      html += `
        <div class="load-more-bar">
          <button class="btn btn-outline" onclick="loadMoreCards()">
            显示更多文献（已展示 ${visible.length} / ${filtered.length} 篇）
          </button>
        </div>
      `;
    }
    container.innerHTML = html;
    return;
  }

  // 分组模式
  const groups = {};
  filtered.forEach((p) => {
    let key = '未分类';
    if (groupBy === 'STATUS') key = p.status === 'DONE' ? '✓ 已深度审计' : '⏳ 待补充精读';
    else if (groupBy === 'CATEGORY') key = p.category === 'SCI' ? 'SCI 国际期刊' : '中文核心期刊';

    if (!groups[key]) groups[key] = [];
    groups[key].push(p);
  });

  let html = '';
  Object.entries(groups).forEach(([groupName, list]) => {
    const isCollapsed = collapsedGroups.has(groupName);
    html += `
      <div class="group-header" onclick="toggleGroupCollapse('${escapeHtml(groupName)}')">
        <h3>${isCollapsed ? '▶' : '▼'} ${escapeHtml(groupName)}</h3>
        <span class="group-count">${list.length} 篇</span>
      </div>
    `;
    if (!isCollapsed) {
      html += `<div class="card-grid ${isCompact ? 'compact-mode' : ''}">`;
      html += list.map((p) => buildPaperCardHTML(p, q)).join('');
      html += `</div>`;
    }
  });

  container.innerHTML = html;
}

function loadMoreCards() {
  currentPage += 1;
  renderMainContent();
}

function toggleGroupCollapse(groupName) {
  if (collapsedGroups.has(groupName)) {
    collapsedGroups.delete(groupName);
  } else {
    collapsedGroups.add(groupName);
  }
  renderMainContent();
}

function buildPaperCardHTML(p, q) {
  const isSelected = selectedIds.has(p.id);
  const evList = p.evidences || [];
  const evCount = evList.length;
  const strongCount = evList.filter((e) => (e.strength || '').includes('强')).length;

  const evBadgeText =
    evCount === 0
      ? '🧾 待补证据'
      : strongCount > 0
      ? `🧾 ${evCount}条证据 (${strongCount}强)`
      : `🧾 ${evCount}条证据`;

  const evTooltip =
    evCount === 0
      ? '暂无证据卡，点击直达 Step 5 添加原文证据锚点'
      : '点击直达 Step 5 证据追溯卡：\n' +
        evList.map((e, i) => `#${i + 1} ${e.claim || ''} (${e.location || '未标页码'})`).join('\n');

  const tagsArr = (p.tags || '').split(/\s+/).filter(Boolean);

  return `
    <div class="paper-card ${isSelected ? 'selected' : ''}">
      <div>
        <div class="card-top">
          <div class="badges">
            <span class="badge ${p.category === 'SCI' ? 'badge-sci' : 'badge-cn'}">${p.category === 'SCI' ? 'SCI' : '中文核心'}</span>
            <span class="badge ${p.status === 'DONE' ? 'badge-done' : 'badge-todo'}">${p.status === 'DONE' ? '✓ 已审计' : '⏳ 待补充'}</span>
            <span class="badge ${evCount > 0 ? 'badge-ev' : 'badge-ev-empty'}" title="${escapeHtml(evTooltip)}" onclick="openEditorToStep('${escapeHtml(p.id)}', 'sec-step5')">${evBadgeText}</span>
          </div>
          <label style="display:flex; align-items:center; gap:5px; font-size:12px; cursor:pointer; color:var(--text-secondary); font-weight:600;">
            <input type="checkbox" ${isSelected ? 'checked' : ''} onchange="toggleSelectPaper('${escapeHtml(p.id)}', this.checked)" />
            选中
          </label>
        </div>

        <div class="title-block" onclick="openEditor('${escapeHtml(p.id)}', 'quick')">
          <div class="title-zh">${highlightText(p.titleZh || '未命名文献', q)}</div>
          <div class="title-en">${highlightText(p.titleEn || '', q)}</div>
        </div>

        <div class="card-meta">
          ${highlightText(p.authors || '', q)} · <strong>${highlightText(p.journal || '', q)}</strong> (${highlightText(p.yearDoi || '', q)})
        </div>

        <div class="card-one-liner">
          ${highlightText(p.oneLiner || '暂无一句话定位', q)}
        </div>

        <div class="card-snippets">
          <div class="snippet-row"><strong>🟢 方法与拓扑：</strong>${highlightText(p.s3b || p.s3a || '未填写', q)}</div>
          <div class="snippet-row"><strong>🟡 核心结论：</strong>${highlightText(p.s6 || '未填写', q)}</div>
        </div>

        <div class="card-tags">
          ${tagsArr.map((t) => `<span class="mini-tag">${highlightText(t, q)}</span>`).join('')}
        </div>
      </div>

      <div class="card-footer">
        <span style="font-size:12px; color:var(--amber); letter-spacing:1px;">${escapeHtml(p.stars || '')}</span>
        <div style="display:flex; gap:6px;">
          <button class="btn btn-outline btn-sm" onclick="openEditor('${escapeHtml(p.id)}', 'quick')">⚡ 结论卡</button>
          <button class="btn btn-primary btn-sm" onclick="openEditor('${escapeHtml(p.id)}', 'full')">📖 精读编辑</button>
        </div>
      </div>
    </div>
  `;
}

function renderMatrixView(container, filtered) {
  const q = getSearchQuery();
  const rows = filtered
    .map((p) => {
      const isSelected = selectedIds.has(p.id);
      return `
        <tr>
          <td style="width:42px; text-align:center;">
            <input type="checkbox" ${isSelected ? 'checked' : ''} onchange="toggleSelectPaper('${escapeHtml(p.id)}', this.checked)" />
          </td>
          <td style="min-width:220px;">
            <div style="font-weight:700; color:var(--primary); cursor:pointer;" onclick="openEditor('${escapeHtml(p.id)}', 'full')">
              ${highlightText(p.titleZh || '', q)}
            </div>
            <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">${highlightText(p.journal || '', q)} · ${highlightText(p.yearDoi || '', q)}</div>
            <div style="margin-top:5px;">
              <span class="badge ${p.category === 'SCI' ? 'badge-sci' : 'badge-cn'}">${escapeHtml(p.category)}</span>
              <span class="badge ${p.status === 'DONE' ? 'badge-done' : 'badge-todo'}">${p.status === 'DONE' ? '✓ 已审计' : '⏳ 待补充'}</span>
            </div>
          </td>
          <td>${highlightText(p.s3a || '—', q)}</td>
          <td>${highlightText(p.s3b || '—', q)}</td>
          <td>${highlightText(p.s3c || '—', q)}</td>
          <td>${highlightText(p.s6 || '—', q)}</td>
          <td style="color:var(--rose);">${highlightText(p.missingInfo || p.s7 || '—', q)}</td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="matrix-wrap">
      <table class="matrix-table">
        <thead>
          <tr>
            <th>选</th>
            <th>文献基本信息</th>
            <th>系统拓扑与架构 (3a)</th>
            <th>核心组件/算法与验证误差 (3b)</th>
            <th>控制策略与优化算法 (3c)</th>
            <th>绑定证据的核心结论 (6)</th>
            <th>复现缺失与局限性 (Audit)</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderEvidenceView(container, filtered) {
  const q = getSearchQuery();
  const allRows = [];

  filtered.forEach((p) => {
    (p.evidences || []).forEach((ev, idx) => {
      allRows.push({ paper: p, ev, idx });
    });
  });

  if (allRows.length === 0) {
    container.innerHTML = `
      <div class="paper-card" style="text-align:center; padding:36px;">
        <div style="font-size:14px; color:var(--text-muted);">当前筛选文献下暂无已录入的 Claim–Evidence–Location 证据卡。</div>
      </div>
    `;
    return;
  }

  const rowsHtml = allRows
    .map(
      ({ paper, ev }) => `
      <tr>
        <td style="min-width:190px;">
          <div style="font-weight:700; color:var(--primary); cursor:pointer;" onclick="openEditor('${escapeHtml(paper.id)}', 'full')">
            ${highlightText(paper.titleZh || '', q)}
          </div>
          <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">${escapeHtml(paper.authors || '')}</div>
        </td>
        <td style="font-weight:600; color:var(--primary);">${highlightText(ev.claim || '', q)}</td>
        <td>${highlightText(ev.evidence || '', q)}</td>
        <td style="white-space:nowrap; font-weight:600; color:var(--accent);">${highlightText(ev.location || '', q)}</td>
        <td><span class="badge badge-done">${highlightText(ev.strength || '', q)}</span></td>
        <td style="font-size:12px;">
          <div style="color:var(--teal);"><strong>✓ 能证明：</strong>${highlightText(ev.canProve || '', q)}</div>
          <div style="color:var(--rose); margin-top:4px;"><strong>✕ 不能证明：</strong>${highlightText(ev.cannotProve || '', q)}</div>
        </td>
      </tr>
    `
    )
    .join('');

  container.innerHTML = `
    <div class="matrix-wrap">
      <table class="matrix-table">
        <thead>
          <tr>
            <th>所属文献</th>
            <th>核心主张 (Claim)</th>
            <th>直接数值与证据 (Evidence)</th>
            <th>原文精确定位 (Location)</th>
            <th>证据强度</th>
            <th>论证边界（防越界审计）</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

/* ==================== 5. 勾选管理 ==================== */

function toggleSelectPaper(id, checked) {
  if (checked) {
    selectedIds.add(id);
  } else {
    selectedIds.delete(id);
  }
  updateSelectionBar();
  renderStats();
  if (currentView === 'card') {
    renderMainContent();
  }
}

function selectAllVisible() {
  const filtered = getFilteredPapers();
  filtered.forEach((p) => selectedIds.add(p.id));
  renderAll();
  showToast(`已选中当前筛选下的 ${filtered.length} 篇文献`);
}

function clearSelection() {
  selectedIds.clear();
  renderAll();
  showToast('已清空勾选');
}

function updateSelectionBar() {
  const el = document.getElementById('selectedCountText');
  if (!el) return;
  if (selectedIds.size === 0) {
    el.textContent = '💡 勾选文献后，可一键生成 Word 综述素材或 AI 辅助写作 Prompt（未勾选时默认基于当前筛选文献）。';
  } else {
    el.textContent = `✅ 已勾选 ${selectedIds.size} 篇文献，点击右侧「综述导出 & AI 写作助手」即可生成论文素材。`;
  }
}

/* ==================== 6. 详情弹窗、自适应高度与 9 步精读编辑 ==================== */

function autoResizeTextarea(el) {
  if (!el) return;
  const row = el.closest('.two-col, .three-col');
  const targets = row ? Array.from(row.querySelectorAll('textarea')) : [el];
  targets.forEach((ta) => {
    ta.style.height = 'auto';
    if (ta.scrollHeight > 0) {
      ta.style.height = ta.scrollHeight + 4 + 'px';
    }
  });
}

function autoResizeAllTextareas(root = document) {
  requestAnimationFrame(() => {
    root.querySelectorAll('#editorModal textarea').forEach((ta) => {
      autoResizeTextarea(ta);
    });
  });
}

function openEditorToStep(id, stepId) {
  openEditor(id, 'full');
  setTimeout(() => {
    const bodyScroll = document.getElementById('modalBodyScroll');
    const target = document.getElementById(stepId);
    if (bodyScroll && target) {
      bodyScroll.scrollTo({ top: target.offsetTop - 14, behavior: 'smooth' });
      target.classList.add('highlight-flash');
      setTimeout(() => target.classList.remove('highlight-flash'), 1200);
    }
  }, 80);
}

function openEditor(id, initialMode = 'full') {
  populateChapterSelect();
  const modal = document.getElementById('editorModal');
  const deleteBtn = document.getElementById('deleteBtn');
  const badge = document.getElementById('draftSavedBadge');
  if (badge) badge.classList.add('hidden');

  let paper = id ? papers.find((p) => p.id === id) : null;

  if (!paper) {
    document.getElementById('editId').value = '';
    document.getElementById('modalTitle').textContent = '➕ 新增文献科研级精读卡';
    if (deleteBtn) deleteBtn.classList.add('hidden');

    const emptyFields = [
      'f_titleZh', 'f_titleEn', 'f_authors', 'f_journal', 'f_yearDoi',
      'f_tags', 'f_oneLiner', 'f_s1', 'f_s2', 'f_s6',
      'f_s3a', 'f_s3b', 'f_s3c', 'f_missingInfo',
      'f_figAudit', 'f_s5', 'f_s7', 'f_reviewer3', 'f_s8'
    ];
    emptyFields.forEach((fid) => {
      const el = document.getElementById(fid);
      if (el) el.value = '';
    });
    document.getElementById('f_category').value = 'SCI';
    document.getElementById('f_status').value = 'TODO';
    document.getElementById('f_stars').value = '★★★★☆';
    document.getElementById('f_chapterRef').value = (typeof CHAPTER_OPTIONS !== 'undefined' && CHAPTER_OPTIONS[0]) || '未指定章节';
    currentEvidences = [];
    currentImageData = '';
  } else {
    document.getElementById('editId').value = paper.id;
    document.getElementById('modalTitle').textContent = `📖 ${paper.titleZh || '文献详情'}`;
    if (deleteBtn) deleteBtn.classList.remove('hidden');

    document.getElementById('f_titleZh').value = paper.titleZh || '';
    document.getElementById('f_titleEn').value = paper.titleEn || '';
    document.getElementById('f_authors').value = paper.authors || '';
    document.getElementById('f_journal').value = paper.journal || '';
    document.getElementById('f_yearDoi').value = paper.yearDoi || '';
    document.getElementById('f_category').value = paper.category || 'SCI';
    document.getElementById('f_status').value = paper.status || 'TODO';
    document.getElementById('f_stars').value = paper.stars || '★★★★☆';
    document.getElementById('f_chapterRef').value = paper.chapterRef || (typeof CHAPTER_OPTIONS !== 'undefined' && CHAPTER_OPTIONS[0]) || '未指定章节';
    document.getElementById('f_tags').value = paper.tags || '';
    document.getElementById('f_oneLiner').value = paper.oneLiner || '';
    document.getElementById('f_s1').value = paper.s1 || '';
    document.getElementById('f_s2').value = paper.s2 || '';
    document.getElementById('f_s6').value = paper.s6 || '';
    document.getElementById('f_s3a').value = paper.s3a || '';
    document.getElementById('f_s3b').value = paper.s3b || '';
    document.getElementById('f_s3c').value = paper.s3c || '';
    document.getElementById('f_missingInfo').value = paper.missingInfo || '';
    document.getElementById('f_figAudit').value = paper.figAudit || '';
    document.getElementById('f_s5').value = paper.s5 || '';
    document.getElementById('f_s7').value = paper.s7 || '';
    document.getElementById('f_reviewer3').value = paper.reviewer3 || '';
    document.getElementById('f_s8').value = paper.s8 || '';

    currentEvidences = JSON.parse(JSON.stringify(paper.evidences || []));
    currentImageData = paper.imageData || '';
  }

  renderEvidenceEditorList();
  renderImagePreview();

  modal.classList.add('open');
  setAuditMode(initialMode);

  const bodyScroll = document.getElementById('modalBodyScroll');
  if (bodyScroll) bodyScroll.scrollTop = 0;
}

function closeModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.remove('open');
}

function setAuditMode(mode) {
  const fullContainer = document.getElementById('fullEditorContainer');
  const quickContainer = document.getElementById('quickCardContainer');
  const stepNav = document.getElementById('stepNavBar');
  const btnFull = document.getElementById('btnModeFull');
  const btnQuick = document.getElementById('btnModeQuick');

  if (mode === 'quick') {
    fullContainer.classList.add('hidden');
    if (stepNav) stepNav.classList.add('hidden');
    quickContainer.classList.remove('hidden');
    btnQuick.classList.add('active');
    btnFull.classList.remove('active');
    renderQuickCardView();
  } else {
    quickContainer.classList.add('hidden');
    fullContainer.classList.remove('hidden');
    if (stepNav) stepNav.classList.remove('hidden');
    btnFull.classList.add('active');
    btnQuick.classList.remove('active');
    autoResizeAllTextareas();
  }
}

function collectFormData() {
  syncEvidenceInputsFromDOM();
  const existingId = document.getElementById('editId').value;
  return {
    id: existingId || 'p_' + Date.now(),
    titleZh: document.getElementById('f_titleZh').value.trim(),
    titleEn: document.getElementById('f_titleEn').value.trim(),
    authors: document.getElementById('f_authors').value.trim(),
    journal: document.getElementById('f_journal').value.trim(),
    yearDoi: document.getElementById('f_yearDoi').value.trim(),
    category: document.getElementById('f_category').value,
    status: document.getElementById('f_status').value,
    stars: document.getElementById('f_stars').value,
    chapterRef: document.getElementById('f_chapterRef').value,
    tags: document.getElementById('f_tags').value.trim(),
    oneLiner: document.getElementById('f_oneLiner').value.trim(),
    s1: document.getElementById('f_s1').value.trim(),
    s2: document.getElementById('f_s2').value.trim(),
    s6: document.getElementById('f_s6').value.trim(),
    s3a: document.getElementById('f_s3a').value.trim(),
    s3b: document.getElementById('f_s3b').value.trim(),
    s3c: document.getElementById('f_s3c').value.trim(),
    missingInfo: document.getElementById('f_missingInfo').value.trim(),
    evidences: currentEvidences,
    figAudit: document.getElementById('f_figAudit').value.trim(),
    imageData: currentImageData,
    s5: document.getElementById('f_s5').value.trim(),
    s7: document.getElementById('f_s7').value.trim(),
    reviewer3: document.getElementById('f_reviewer3').value.trim(),
    s8: document.getElementById('f_s8').value.trim()
  };
}

function renderQuickCardView() {
  const box = document.getElementById('quickCardContainer');
  if (!box) return;
  const d = collectFormData();

  const evHtml =
    d.evidences && d.evidences.length
      ? d.evidences
          .map(
            (e, i) => `
          <div class="ops-ev-row">
            <div><strong>[#${i + 1} 主张]</strong> ${escapeHtml(e.claim || '')} <span style="color:var(--accent); font-weight:700;">(${escapeHtml(e.location || '未标页码')})</span></div>
            <div style="margin-top:3px; color:var(--text-secondary);"><strong>证据：</strong>${escapeHtml(e.evidence || '')}</div>
            <div style="margin-top:3px; font-size:12px;">
              <span style="color:var(--teal);">✓ 能证明：${escapeHtml(e.canProve || '—')}</span> ｜ 
              <span style="color:var(--rose);">✕ 不能证明：${escapeHtml(e.cannotProve || '—')}</span>
            </div>
          </div>
        `
          )
          .join('')
      : '<div style="font-size:12.5px; color:var(--text-muted);">暂无证据卡记录</div>';

  box.innerHTML = `
    <div class="one-page-sheet">
      <div class="ops-header">
        <div class="ops-title-zh">${escapeHtml(d.titleZh || '未命名文献')}</div>
        <div class="ops-title-en">${escapeHtml(d.titleEn || '')}</div>
        <div class="ops-meta-row">
          <span>👤 ${escapeHtml(d.authors || '—')}</span>
          <span>📰 ${escapeHtml(d.journal || '—')}</span>
          <span>📅 ${escapeHtml(d.yearDoi || '—')}</span>
          <span>${escapeHtml(d.stars || '')}</span>
        </div>
      </div>

      <div class="ops-one-liner">💡 一句话定位：${escapeHtml(d.oneLiner || '未填写')}</div>

      <div class="ops-grid">
        <div class="ops-card">
          <h4>🟡 1–2. 科学问题与 Research Gap</h4>
          <p><strong>问题：</strong>${escapeHtml(d.s1 || '—')}\n<strong>缺口：</strong>${escapeHtml(d.s2 || '—')}</p>
        </div>
        <div class="ops-card">
          <h4>🎯 6. 核心结论（绑定定位）</h4>
          <p>${escapeHtml(d.s6 || '—')}</p>
        </div>
        <div class="ops-card">
          <h4>🟢 3a–3b. 系统拓扑与核心建模</h4>
          <p><strong>架构：</strong>${escapeHtml(d.s3a || '—')}\n<strong>组件与验证：</strong>${escapeHtml(d.s3b || '—')}</p>
        </div>
        <div class="ops-card">
          <h4>⚙️ 3c & ⚠️ 控制策略与复现缺失</h4>
          <p><strong>控制/优化：</strong>${escapeHtml(d.s3c || '—')}\n<strong>复现缺失：</strong>${escapeHtml(d.missingInfo || '—')}</p>
        </div>
      </div>

      <div class="ops-card" style="margin-bottom:14px;">
        <h4>🔵 4. Claim–Evidence–Location 证据追溯（共 ${d.evidences.length} 条）</h4>
        <div class="ops-ev-list">${evHtml}</div>
      </div>

      ${
        d.imageData
          ? `<div class="ops-card" style="margin-bottom:14px; text-align:center;">
              <h4>🖼️ 系统流程图 / 核心结果图</h4>
              <img src="${d.imageData}" style="max-width:100%; max-height:300px; border-radius:8px; margin-top:6px;" />
            </div>`
          : ''
      }

      <div class="ops-grid">
        <div class="ops-card">
          <h4>🧠 5. 机制解释（四层隔离）</h4>
          <p>${escapeHtml(d.s5 || '—')}</p>
        </div>
        <div class="ops-card">
          <h4>🔴 7 & 🟣 8. 审稿人局限性与科研复用</h4>
          <p><strong>局限：</strong>${escapeHtml(d.s7 || '—')}\n<strong>复用：</strong>${escapeHtml(d.s8 || '—')}</p>
        </div>
      </div>
    </div>
  `;
}

/* 证据卡动态管理 */
function syncEvidenceInputsFromDOM() {
  const items = document.querySelectorAll('#evidenceListContainer .ev-item');
  if (!items.length) return;
  const updated = [];
  items.forEach((item) => {
    updated.push({
      claim: item.querySelector('.ev-claim')?.value.trim() || '',
      evidence: item.querySelector('.ev-evidence')?.value.trim() || '',
      location: item.querySelector('.ev-location')?.value.trim() || '',
      strength: item.querySelector('.ev-strength')?.value.trim() || '',
      canProve: item.querySelector('.ev-can')?.value.trim() || '',
      cannotProve: item.querySelector('.ev-cannot')?.value.trim() || ''
    });
  });
  currentEvidences = updated;
}

function renderEvidenceEditorList() {
  const container = document.getElementById('evidenceListContainer');
  if (!container) return;

  if (!currentEvidences.length) {
    container.innerHTML = `<div style="font-size:12.5px; color:var(--text-muted); padding:6px 0;">暂无证据卡，点击右上角「＋ 添加一条证据卡」锁定关键数据与页码。</div>`;
    return;
  }

  container.innerHTML = currentEvidences
    .map(
      (ev, idx) => `
      <div class="ev-item">
        <div class="ev-header">
          <span class="ev-badge-num">证据锚点 #${idx + 1}</span>
          <button type="button" class="btn btn-rose btn-sm" onclick="removeEvidenceCard(${idx})">删除此条</button>
        </div>
        <div class="two-col">
          <div class="field-group">
            <label>核心主张 (Claim)</label>
            <input type="text" class="ev-claim" value="${escapeHtml(ev.claim || '')}" oninput="markDraftDirty()" />
          </div>
          <div class="field-group">
            <label>原文精确定位 (PDF页码 / Fig / Table)</label>
            <input type="text" class="ev-location" value="${escapeHtml(ev.location || '')}" oninput="markDraftDirty()" placeholder="如：PDF p.6 / Table 3" />
          </div>
        </div>
        <div class="field-group">
          <label>直接数值与证据 (Evidence)</label>
          <textarea class="ev-evidence" oninput="markDraftDirty(); autoResizeTextarea(this)">${escapeHtml(ev.evidence || '')}</textarea>
        </div>
        <div class="three-col">
          <div class="field-group">
            <label>证据强度评级</label>
            <input type="text" class="ev-strength" value="${escapeHtml(ev.strength || '')}" oninput="markDraftDirty()" placeholder="如：强（91天实测对比）" />
          </div>
          <div class="field-group">
            <label>✓ 能证明什么</label>
            <input type="text" class="ev-can" value="${escapeHtml(ev.canProve || '')}" oninput="markDraftDirty()" />
          </div>
          <div class="field-group">
            <label>✕ 不能证明什么（防越界）</label>
            <input type="text" class="ev-cannot" value="${escapeHtml(ev.cannotProve || '')}" oninput="markDraftDirty()" />
          </div>
        </div>
      </div>
    `
    )
    .join('');

  autoResizeAllTextareas(container);
}

function addEvidenceCard() {
  syncEvidenceInputsFromDOM();
  currentEvidences.push({
    claim: '',
    evidence: '',
    location: '',
    strength: '强',
    canProve: '',
    cannotProve: ''
  });
  renderEvidenceEditorList();
  markDraftDirty();
}

function removeEvidenceCard(idx) {
  syncEvidenceInputsFromDOM();
  currentEvidences.splice(idx, 1);
  renderEvidenceEditorList();
  markDraftDirty();
}

/* 四层标签快捷插入 */
function insertLayerTag(tag) {
  const ta = document.getElementById('f_s5');
  if (!ta) return;
  const start = ta.selectionStart || 0;
  const end = ta.selectionEnd || 0;
  const val = ta.value;
  const prefix = start > 0 && val[start - 1] !== '\n' ? '\n' : '';
  ta.value = val.slice(0, start) + prefix + tag + val.slice(end);
  ta.focus();
  const cursor = start + prefix.length + tag.length;
  ta.setSelectionRange(cursor, cursor);
  autoResizeTextarea(ta);
  markDraftDirty();
}

/* 图片上传与 Canvas 自动压缩 (<200KB, 宽度 <=1000px) */
function handleImageUpload(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const maxW = 1000;
      let w = img.width;
      let h = img.height;
      if (w > maxW) {
        h = Math.round((h * maxW) / w);
        w = maxW;
      }
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);

      let quality = 0.82;
      let dataUrl = canvas.toDataURL('image/jpeg', quality);
      while (dataUrl.length > 270000 && quality > 0.3) {
        quality -= 0.1;
        dataUrl = canvas.toDataURL('image/jpeg', quality);
      }

      currentImageData = dataUrl;
      renderImagePreview();
      markDraftDirty();
      showToast(`图片已自动压缩并加载（约 ${Math.round((dataUrl.length * 0.75) / 1024)} KB）`);
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function renderImagePreview() {
  const box = document.getElementById('imgPreviewBox');
  if (!box) return;
  if (!currentImageData) {
    box.innerHTML = `<span style="font-size:12px; color:var(--text-muted);">暂未上传截图（支持粘贴/选择系统拓扑图或关键曲线图）</span>`;
  } else {
    box.innerHTML = `
      <img src="${currentImageData}" alt="文献截图" />
      <div style="margin-top:6px;">
        <button type="button" class="btn btn-rose btn-sm" onclick="removeUploadedImage()">🗑 移除截图</button>
      </div>
    `;
  }
}

function removeUploadedImage() {
  currentImageData = '';
  renderImagePreview();
  markDraftDirty();
}

/* 草稿自动暂存提示与正式保存 */
function markDraftDirty() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try {
      const draft = collectFormData();
      localStorage.setItem(LS_DRAFT_KEY, JSON.stringify(draft));
      const badge = document.getElementById('draftSavedBadge');
      if (badge) badge.classList.remove('hidden');
    } catch (e) {
      // 忽略 localStorage 容量满的情况
    }
  }, 500);
}

async function savePaper() {
  const data = collectFormData();
  if (!data.titleZh) {
    showToast('⚠️ 请至少填写「中文标题 / 组会通俗译题」');
    document.getElementById('f_titleZh')?.focus();
    return;
  }

  await dbPutPaper(data);
  document.getElementById('editId').value = data.id;
  localStorage.removeItem(LS_DRAFT_KEY);
  const badge = document.getElementById('draftSavedBadge');
  if (badge) badge.classList.add('hidden');

  renderAll();
  if (!document.getElementById('quickCardContainer').classList.contains('hidden')) {
    renderQuickCardView();
  }
  showToast('💾 精读记录已保存到本地数据库');
}

async function deletePaper() {
  const id = document.getElementById('editId').value;
  if (!id) return;
  if (!confirm('确定要删除这篇文献的精读记录吗？此操作不可撤销。')) return;

  await dbDeletePaper(id);
  closeModal('editorModal');
  renderAll();
  showToast('🗑 文献记录已删除');
}

/* 单篇导出 Markdown 与复制结论卡 */
function exportSingleMarkdown() {
  const d = collectFormData();
  const evText = (d.evidences || [])
    .map(
      (e, i) =>
        `### 证据 #${i + 1}：${e.claim}\n- **直接证据**：${e.evidence}\n- **原文定位**：${e.location}\n- **证据强度**：${e.strength}\n- **能证明**：${e.canProve}\n- **不能证明**：${e.cannotProve}`
    )
    .join('\n\n');

  const md = `# ${d.titleZh || '未命名文献'}
> **Original Title**: ${d.titleEn || ''}
> **作者/单位**: ${d.authors || ''} | **期刊**: ${d.journal || ''} | **年份/DOI**: ${d.yearDoi || ''}
> **标签**: ${d.tags || ''}

## 一句话定位
${d.oneLiner || ''}

## 1. 科学问题与 Research Gap
- **科学问题**：${d.s1 || ''}
- **研究缺口 (Gap)**：${d.s2 || ''}

## 2. 系统拓扑与建模审计
- **系统拓扑与架构**：${d.s3a || ''}
- **核心组件/算法与验证误差**：${d.s3b || ''}
- **控制策略与优化算法**：${d.s3c || ''}
- **复现缺失项审计**：${d.missingInfo || ''}

## 3. Claim–Evidence–Location 证据追溯
${evText || '暂无'}

## 4. 关键图表与机制解释（四层隔离）
- **必留图表**：${d.figAudit || ''}
- **机制分析**：
${d.s5 || ''}

## 5. 核心结论（绑定定位）
${d.s6 || ''}

## 6. 审稿人视角局限性与科研复用
- **局限性审计**：${d.s7 || ''}
- **审稿人 3 问**：${d.reviewer3 || ''}
- **科研复用清单**：${d.s8 || ''}
`;

  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const filename = `${(d.titleZh || 'paper_audit').replace(/[\\/:*?"<>|]/g, '_')}.md`;
  triggerDownload(blob, filename);
  showToast('📄 已导出 Markdown 精读笔记');
}

function copyOnePageText() {
  const d = collectFormData();
  const text = `【${d.titleZh}】(${d.journal}, ${d.yearDoi})
• 一句话定位：${d.oneLiner}
• 科学问题与Gap：${d.s1} / ${d.s2}
• 系统与建模：${d.s3a} | ${d.s3b}
• 控制与优化：${d.s3c}
• 核心结论：${d.s6}
• 可复用点：${d.s8}`;
  copyToClipboard(text, '📋 一页结论卡文本已复制到剪贴板');
}

/* ==================== 7. 批量导入 AI 解析 JSON 与全库备份 ==================== */

function openBatchImportModal() {
  const input = document.getElementById('batchJsonInput');
  if (input) input.value = '';
  document.getElementById('batchImportModal').classList.add('open');
}

function copyAIPrompt() {
  const promptText =
    typeof AI_PARSE_PROMPT_TEMPLATE !== 'undefined'
      ? AI_PARSE_PROMPT_TEMPLATE
      : '请输出合法的文献精读 JSON 对象。';
  copyToClipboard(promptText, '📋 AI 精读提示词（含 JSON 模板）已复制');
}

async function executeBatchImport() {
  const raw = document.getElementById('batchJsonInput')?.value.trim();
  if (!raw) {
    showToast('⚠️ 请先粘贴 AI 输出的 JSON 内容');
    return;
  }

  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    showToast('❌ JSON 格式解析失败，请检查括号或引号是否完整');
    return;
  }

  const incomingList = Array.isArray(parsed) ? parsed : [parsed];
  let added = 0;
  let updated = 0;

  incomingList.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    if (!item.evidences) item.evidences = [];
    if (!item.chapterRef) item.chapterRef = (typeof CHAPTER_OPTIONS !== 'undefined' && CHAPTER_OPTIONS[0]) || '未指定章节';

    const matchIdx = papers.findIndex(
      (p) =>
        (item.id && p.id === item.id) ||
        (item.titleEn && p.titleEn && p.titleEn.trim().toLowerCase() === item.titleEn.trim().toLowerCase())
    );

    if (matchIdx >= 0) {
      item.id = papers[matchIdx].id;
      papers[matchIdx] = { ...papers[matchIdx], ...item };
      updated += 1;
    } else {
      if (!item.id) item.id = `p_${Date.now()}_${idx}`;
      papers.unshift(item);
      added += 1;
    }
  });

  await dbSaveAllPapers(papers);
  closeModal('batchImportModal');
  renderAll();
  showToast(`✅ 导入成功：新增 ${added} 篇，合并更新 ${updated} 篇`);
}

function exportJSON() {
  const jsonStr = JSON.stringify(papers, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
  const dateStr = new Date().toISOString().slice(0, 10);
  triggerDownload(blob, `TriSourceHP_Backup_${dateStr}.json`);
  showToast(`⬇ 已导出全库备份（共 ${papers.length} 篇）`);
}

function importJSONFile(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const data = JSON.parse(e.target.result);
      if (!Array.isArray(data)) {
        showToast('❌ 备份文件格式不正确（应为 JSON 数组）');
        return;
      }
      if (!confirm(`检测到备份文件中包含 ${data.length} 篇文献，是否合并到当前文献库？（同 ID 将被更新）`)) {
        return;
      }
      let added = 0;
      let updated = 0;
      data.forEach((item) => {
        const idx = papers.findIndex((p) => p.id === item.id);
        if (idx >= 0) {
          papers[idx] = item;
          updated += 1;
        } else {
          papers.push(item);
          added += 1;
        }
      });
      await dbSaveAllPapers(papers);
      renderAll();
      showToast(`⬆ 恢复成功：新增 ${added} 篇，更新 ${updated} 篇`);
    } catch (err) {
      showToast('❌ 读取备份文件失败，请确认文件未损坏');
    } finally {
      event.target.value = '';
    }
  };
  reader.readAsText(file);
}

/* ==================== 8. Word 综述与 AI 写作助手 ==================== */

function getTargetPapersForSynthesis() {
  if (selectedIds.size > 0) {
    return papers.filter((p) => selectedIds.has(p.id));
  }
  return getFilteredPapers();
}

function openSynthesisModal() {
  const list = getTargetPapersForSynthesis();
  if (list.length === 0) {
    showToast('⚠️ 当前没有可用于生成综述的文献');
    return;
  }
  document.getElementById('synthesisModal').classList.add('open');
  generateSynthesis('review');
}

function generateSynthesis(mode) {
  const list = getTargetPapersForSynthesis();
  const out = document.getElementById('synthesisOutput');
  if (!out) return;

  let text = '';

  if (mode === 'review') {
    text += `====================================================================\n`;
    text += `【模式 A：国内外研究现状、核心结论与 Research Gap 综述素材】（共 ${list.length} 篇）\n`;
    text += `====================================================================\n\n`;

    list.forEach((p, idx) => {
      const refNum = idx + 1;
      const evSummary = (p.evidences || [])
        .map((e) => `${e.claim}（${e.evidence}，见 ${e.location}）`)
        .join('；');
      text += `[${refNum}] ${p.authors || '佚名'}（${(p.yearDoi || '').split('|')[0].trim()}）针对“${p.s1 || p.titleZh}”问题，构建了${p.s3a || '多热源耦合系统'}。${p.s6 || p.oneLiner}${evSummary ? '关键量化证据表明：' + evSummary + '。' : ''}然而，该研究仍存在以下局限：${p.s7 || p.missingInfo || '待补充'}。\n\n`;
    });

    text += `--------------------------------------------------------------------\n`;
    text += `【参考文献列表（GB/T 7714 格式草稿）】\n`;
    text += `--------------------------------------------------------------------\n`;
    list.forEach((p, idx) => {
      const parts = (p.yearDoi || '').split('|');
      const year = (parts[0] || '').trim();
      const doi = (parts[1] || '').trim();
      const journalClean = (p.journal || '').replace(/（.*?）/g, '').trim();
      const title = p.category === 'SCI' && p.titleEn ? p.titleEn : p.titleZh;
      const authorClean = (p.authors || '').split('|')[0].trim();
      text += `[${idx + 1}] ${authorClean}. ${title}[J]. ${journalClean}, ${year}${doi ? ', DOI: ' + doi : ''}.\n`;
    });
  } else if (mode === 'trnsys') {
    text += `====================================================================\n`;
    text += `【模式 B：建模架构、控制策略与复现缺失项对照表】（共 ${list.length} 篇）\n`;
    text += `====================================================================\n\n`;

    list.forEach((p, idx) => {
      text += `【文献 ${idx + 1}】${p.titleZh}（${p.journal}）\n`;
      text += `• 系统拓扑与架构：${p.s3a || '未记录'}\n`;
      text += `• 核心组件/算法与验证误差：${p.s3b || '未记录'}\n`;
      text += `• 控制策略与优化算法：${p.s3c || '未记录'}\n`;
      text += `• ⚠️ 复现缺失项警告：${p.missingInfo || '未记录'}\n`;
      text += `--------------------------------------------------------------------\n`;
    });
  } else if (mode === 'ai_prompt') {
    text += `请你作为资深学术审稿人与论文写作专家，严格基于我下方提供的【已审计文献证据库】，为我的学位论文/核心期刊《文献综述》撰写一段逻辑严密、学术表达规范的综述正文。\n\n`;
    text += `【防幻觉与学术写作铁律】\n`;
    text += `1. 严禁编造任何未在下方素材中出现的数值、年份、组件编号或作者姓名。\n`;
    text += `2. 必须使用右上角标 [1]、[2] 准确对应下方提供的文献编号。\n`;
    text += `3. 写作结构要求：按“研究背景与系统架构 → 核心仿真/实验方法与控制优化 → 现有研究的共同局限性与本文 Research Gap”三层递进展开。\n\n`;
    text += `【已审计文献证据库】\n`;

    list.forEach((p, idx) => {
      const evStr = (p.evidences || [])
        .map((e) => `[主张:${e.claim} | 数据:${e.evidence} | 定位:${e.location}]`)
        .join('；');
      text += `[${idx + 1}] 标题：${p.titleZh} (${p.titleEn || ''}) | 作者期刊：${p.authors} / ${p.journal} (${p.yearDoi})\n`;
      text += `    - 系统与方法：${p.s3a}；${p.s3b}\n`;
      text += `    - 控制与优化：${p.s3c}\n`;
      text += `    - 核心结论：${p.s6}\n`;
      text += `    - 锁定证据：${evStr || '无'}\n`;
      text += `    - 局限性/Gap：${p.s7}\n\n`;
    });
  }

  out.value = text;
}

function copySynthesis() {
  const out = document.getElementById('synthesisOutput');
  if (!out || !out.value) return;
  copyToClipboard(out.value, '📋 综述素材已复制到剪贴板');
}

function downloadWordDoc() {
  const out = document.getElementById('synthesisOutput');
  if (!out || !out.value) return;

  const escapedBody = escapeHtml(out.value).replace(/\n/g, '<br/>');
  const htmlDoc = `
    <html xmlns:o='urn:schemas-microsoft-com:office:office'
          xmlns:w='urn:schemas-microsoft-com:office:word'
          xmlns='http://www.w3.org/TR/REC-html40'>
    <head><meta charset='utf-8'><title>科研文献综述素材</title></head>
    <body style="font-family:'SimSun','Microsoft YaHei',serif; font-size:12pt; line-height:1.8;">
      ${escapedBody}
    </body>
    </html>
  `;

  const blob = new Blob(['\ufeff', htmlDoc], { type: 'application/msword;charset=utf-8' });
  const dateStr = new Date().toISOString().slice(0, 10);
  triggerDownload(blob, `文献综述素材_${dateStr}.doc`);
  showToast('📄 Word 文档 (.doc) 已生成并开始下载');
}

/* ==================== 9. 通用工具函数 ==================== */

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function highlightText(text, query) {
  const safe = escapeHtml(text);
  if (!query) return safe;
  const escapedQ = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    const regex = new RegExp(`(${escapedQ})`, 'gi');
    return safe.replace(regex, '<mark>$1</mark>');
  } catch (e) {
    return safe;
  }
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function copyToClipboard(text, successMsg) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast(successMsg))
      .catch(() => fallbackCopy(text, successMsg));
  } else {
    fallbackCopy(text, successMsg);
  }
}

function fallbackCopy(text, successMsg) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast(successMsg);
  } catch (e) {
    showToast('❌ 复制失败，请手动全选复制');
  }
  document.body.removeChild(ta);
}

let toastTimer = null;
function showToast(msg) {
  const box = document.getElementById('toastBox');
  if (!box) return;
  box.textContent = msg;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.classList.remove('show');
  }, 2800);
}