/* ==========================================================================
   科研文献深度精读工作台 v1.0.0 - Claude Editorial & Liquid Glass 交互引擎
   ========================================================================== */

const DB_NAME = 'TriSourceHP_DB';
const DB_VERSION = 1;
const STORE_NAME = 'papers';
const LS_FALLBACK_KEY = 'TriSourceHP_Papers_Fallback';
const LS_THEME_KEY = 'TriSourceHP_Theme_V1';
const LS_DRAFT_KEY = 'TriSourceHP_EditorDraft';
const PAGE_SIZE = 12;

let papers = [];
let selectedIds = new Set();
let activeTag = '';
let currentView = 'card';
let isCompact = false;
let currentPage = 1;
let collapsedGroups = new Set();
let currentEvidences = [];
let currentComponents = undefined;
let currentKpi = undefined;
let activePaperObj = null;
let isFullFormPopulated = false;
let currentImageData = '';
let debounceTimer = null;
let draftTimer = null;
let useLocalStorageFallback = false;

let lbScale = 1, lbX = 0, lbY = 0, lbDragging = false, lbStartX = 0, lbStartY = 0;

const memoryStorageFallback = {};
function safeStorageGet(key) {
  try {
    return window.localStorage ? localStorage.getItem(key) : (memoryStorageFallback[key] || null);
  } catch (e) {
    return memoryStorageFallback[key] || null;
  }
}
function safeStorageSet(key, val) {
  memoryStorageFallback[key] = val;
  try {
    if (window.localStorage) localStorage.setItem(key, val);
  } catch (e) {}
}
function safeStorageRemove(key) {
  delete memoryStorageFallback[key];
  try {
    if (window.localStorage) localStorage.removeItem(key);
  } catch (e) {}
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB not supported'));
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('IndexedDB open timeout')); }
    }, 1500);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(req.result); } };
      req.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(req.error); } };
    } catch (err) {
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    }
  });
}

async function dbGetAllPapers() {
  if (useLocalStorageFallback) {
    const raw = safeStorageGet(LS_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : [];
  }
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    useLocalStorageFallback = true;
    const raw = safeStorageGet(LS_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : [];
  }
}

async function dbSaveAllPapers(list) {
  if (useLocalStorageFallback) {
    safeStorageSet(LS_FALLBACK_KEY, JSON.stringify(list));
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
    useLocalStorageFallback = true;
    safeStorageSet(LS_FALLBACK_KEY, JSON.stringify(list));
  }
}

async function dbPutPaper(paper) {
  const idx = papers.findIndex((p) => p.id === paper.id);
  if (idx >= 0) papers[idx] = paper;
  else papers.unshift(paper);
  await dbSaveAllPapers(papers);
}

async function dbDeletePaper(id) {
  papers = papers.filter((p) => p.id !== id);
  selectedIds.delete(id);
  await dbSaveAllPapers(papers);
}

window.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  initLightboxEvents();
  initScrollSpy();

document.querySelectorAll('.modal-backdrop').forEach((bd) => {
  bd.addEventListener('wheel', (e) => {
    if (!e.target.closest('.modal-body')) e.preventDefault();
  }, { passive: false });
});


  const existing = await dbGetAllPapers();
  const defaults = typeof DEFAULT_PAPERS !== 'undefined' ? DEFAULT_PAPERS : [];
  if (!existing || existing.length === 0) {
    papers = JSON.parse(JSON.stringify(defaults));
    if (papers.length > 0) await dbSaveAllPapers(papers);
  } else {
    papers = existing;
    let changed = false;

    const normTitle = (s) => String(s || '').trim().toLowerCase().replace(/[\s\u3000]+/g, ' ');
    const findMatchIndex = (list, item) => list.findIndex((p) =>
      (item.id && p.id === item.id) ||
      (item.titleEn && p.titleEn && normTitle(p.titleEn) === normTitle(item.titleEn)) ||
      (item.titleZh && p.titleZh && normTitle(p.titleZh) === normTitle(item.titleZh))
    );

    // 1. 启动去重：清理历史版本遗留的同题不同 ID 重复条目
    const deduped = [];
    papers.forEach((p) => {
      const dupIdx = findMatchIndex(deduped, p);
      if (dupIdx < 0) {
        deduped.push(p);
      } else {
        changed = true;
        const existingScore = (deduped[dupIdx].evidences?.length || 0) + (deduped[dupIdx].kpi ? 2 : 0) + (deduped[dupIdx].missingInfo?.length || 0) / 100;
        const currentScore = (p.evidences?.length || 0) + (p.kpi ? 2 : 0) + (p.missingInfo?.length || 0) / 100;
        if (currentScore > existingScore) {
          deduped[dupIdx] = p;
        }
      }
    });
    papers = deduped;

    // 2. 与内置 5 篇标杆文献同步（按 id 或中英文标题匹配，绝不重复追加）
    defaults.forEach((defItem) => {
      const idx = findMatchIndex(papers, defItem);
      if (idx < 0) {
        papers.push(JSON.parse(JSON.stringify(defItem)));
        changed = true;
      } else {
        const cur = papers[idx];
        const needsUpgrade =
          (defItem.id === 'demo_eng_1' && ((cur.s5 || '').includes('抬高了水箱初始温度') || (cur.evidences || []).length < 4 || !cur.components || (cur.kpi && cur.kpi.grounds && cur.kpi.grounds.num === '91 天实测校验，月误差 ≤10.51%'))) ||
          (defItem.kpi && (!cur.kpi || !cur.kpi.headline));
        if (needsUpgrade) {
          const preservedImg = cur.imageData || '';
          papers[idx] = JSON.parse(JSON.stringify(defItem));
          if (preservedImg && !papers[idx].imageData) papers[idx].imageData = preservedImg;
          changed = true;
        }
      }
    });

    if (changed) await dbSaveAllPapers(papers);
  }
  renderAll();
  requestAnimationFrame(() => {
    updateSegmentedGlider('.view-tabs');
  });
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    if (document.getElementById('editorModal')?.classList.contains('open')) {
      e.preventDefault();
      savePaper();
    }
  } else if (e.key === 'Escape') {
    if (document.getElementById('imageLightbox')?.classList.contains('open')) {
      closeLightbox();
      return;
    }
    ['editorModal', 'batchImportModal', 'synthesisModal'].forEach((id) => {
      if (document.getElementById(id)?.classList.contains('open')) closeModal(id);
    });
  }
});

function initTheme() {
  const saved = safeStorageGet(LS_THEME_KEY) || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  const btn = document.getElementById('themeToggleBtn');
  if (btn) btn.textContent = saved === 'dark' ? '☀️' : '🌙';
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  safeStorageSet(LS_THEME_KEY, next);
  const btn = document.getElementById('themeToggleBtn');
  if (btn) btn.textContent = next === 'dark' ? '☀️' : '🌙';
}

function toggleCompactMode() {
  isCompact = !isCompact;
  const btn = document.getElementById('compactToggleBtn');
  if (btn) {
    btn.classList.toggle('btn-primary', isCompact);
    btn.classList.toggle('btn-outline', !isCompact);
  }
  document.querySelectorAll('#mainContent .card-grid').forEach((g) => g.classList.toggle('compact-mode', isCompact));
}

function resetAllFilters() {
  const s = document.getElementById('searchInput');
  const c = document.getElementById('categoryFilter');
  const st = document.getElementById('statusFilter');
  const g = document.getElementById('groupByFilter');
  if (s) s.value = '';
  if (c) c.value = 'ALL';
  if (st) st.value = 'ALL';
  if (g) g.value = 'NONE';
  activeTag = '';
  currentPage = 1;
  renderAll();
  showToast('🔄 已重置全部检索与筛选条件');
}

function replayPanelAnim(el) {
  if (!el) return;
  el.classList.remove('panel-fade-in');
  void el.offsetWidth;
  el.classList.add('panel-fade-in');
}

function updateSegmentedGlider(selector, instant = false) {
  const container = typeof selector === 'string' ? document.querySelector(selector) : selector;
  if (!container) return;
  const activeBtn = container.querySelector('.active');
  if (!activeBtn) return;
  let glider = container.querySelector(':scope > .seg-glider');
  if (!glider) {
    glider = document.createElement('span');
    glider.className = 'seg-glider';
    container.insertBefore(glider, container.firstChild);
    glider.style.transition = 'none';
    glider.style.width = activeBtn.offsetWidth + 'px';
    glider.style.height = activeBtn.offsetHeight + 'px';
    glider.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0)`;
    void glider.offsetWidth;
    glider.style.transition = '';
    return;
  }
  const prevX = glider.dataset.x ? parseFloat(glider.dataset.x) : activeBtn.offsetLeft;
  const moved = !instant && Math.abs(prevX - activeBtn.offsetLeft) > 4;
  glider.dataset.x = activeBtn.offsetLeft;

  glider.style.width = activeBtn.offsetWidth + 'px';
  glider.style.height = activeBtn.offsetHeight + 'px';
  if (moved) {
    clearTimeout(glider._glideTimer);
    glider.classList.add('is-gliding');
    glider.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0) scaleX(1.06) scaleY(1.08)`;
    glider._glideTimer = setTimeout(() => {
      glider.classList.remove('is-gliding');
      glider.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0) scale(1, 1)`;
    }, 190);
  } else {
    glider.style.transform = `translate3d(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px, 0) scale(1, 1)`;
  }
}

function switchView(v) {
  currentView = v;
  ['card', 'matrix', 'evidence'].forEach((name) => {
    const tab = document.getElementById('tab' + name.charAt(0).toUpperCase() + name.slice(1));
    if (tab) tab.classList.toggle('active', name === v);
  });
  updateSegmentedGlider('.view-tabs');
  renderMainContent();
}

function debouncedRender() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { currentPage = 1; renderAll(); }, 260);
}

function resetPageAndRender() { currentPage = 1; renderAll(); }
function getSearchQuery() { return document.getElementById('searchInput')?.value.trim() || ''; }

function getFilteredPapers() {
  const q = getSearchQuery().toLowerCase();
  const cat = document.getElementById('categoryFilter')?.value || 'ALL';
  const status = document.getElementById('statusFilter')?.value || 'ALL';

  return papers.filter((p) => {
    if (cat !== 'ALL' && p.category !== cat) return false;
    if (status !== 'ALL' && p.status !== status) return false;
    if (activeTag && !(p.tags || '').toLowerCase().includes(activeTag.toLowerCase())) return false;
    if (!q) return true;
    const evText = (p.evidences || []).map((e) => `${e.claim || ''} ${e.evidence || ''} ${e.location || ''}`).join(' ');
    const hay = [p.titleZh, p.titleEn, p.authors, p.journal, p.yearDoi, p.tags, p.oneLiner, p.s1, p.s2, p.s3a, p.s3b, p.s3c, p.missingInfo, p.s5, p.s6, p.s7, p.s8, evText].join(' ').toLowerCase();
    return hay.includes(q);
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
  const evCount = papers.reduce((sum, p) => sum + ((p.evidences && p.evidences.length) || 0), 0);

  grid.innerHTML = `
    <span class="stat-pill">📚 文献 <strong>${total}</strong> 篇</span>
    <span class="stat-pill">✅ 已审计 <strong>${doneCount}/${total}</strong></span>
    <span class="stat-pill">🧾 证据锚点 <strong>${evCount}</strong> 条</span>
    <span class="stat-pill">✍️ 已选综述 <strong>${selectedIds.size}</strong> 篇</span>
  `;
}

/* P1-2 修复：使用 data-tag 与事件委托，杜绝英文标签含单引号导致的语法报错 */
function renderTags() {
  const bar = document.getElementById('tagBar');
  if (!bar) return;
  const counts = {};
  papers.forEach((p) => {
    (p.tags || '').split(/\s+/).filter((t) => t.startsWith('#')).forEach((t) => { counts[t] = (counts[t] || 0) + 1; });
  });
  const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 15);
  let html = `<span style="font-size:13px; color:var(--text-muted); font-weight:600;">🏷️ 索引锚点：</span>`;
  html += `<button type="button" class="tag-pill ${activeTag === '' ? 'active' : ''}" data-tag="">全部</button>`;
  sorted.forEach(([tag, c]) => {
    html += `<button type="button" class="tag-pill ${activeTag === tag ? 'active' : ''}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)} (${c})</button>`;
  });
  bar.innerHTML = html;
  bar.querySelectorAll('.tag-pill[data-tag]').forEach((btn) => {
    btn.addEventListener('click', () => setTagFilter(btn.dataset.tag || ''));
  });
}

function setTagFilter(tag) {
  activeTag = activeTag === tag ? '' : tag;
  currentPage = 1;
  renderAll();
}

function renderMainContent() {
  const container = document.getElementById('mainContent');
  if (!container) return;

  if (papers.length === 0) {
    container.innerHTML = `
      <div class="glass-panel" style="padding:38px 28px; text-align:center;">
        <div style="font-family:var(--font-serif); font-size:20px; font-weight:700; margin-bottom:8px;">✦ 欢迎使用科研文献深度精读工作台</div>
        <p style="font-size:13.5px; color:var(--ink-secondary); max-width:600px; margin:0 auto;">所有笔记与图表均保存在本地浏览器 IndexedDB 中，数据完全私密。按下方三步即可开启高效精读：</p>
        <div class="welcome-grid">
          <div class="welcome-step">
            <div class="welcome-step-num">STEP 01</div>
            <h4 style="margin:6px 0; font-family:var(--font-serif);">复制跨学科精读提示词</h4>
            <p style="font-size:12.5px; color:var(--ink-secondary); margin-bottom:12px;">内置分条去水、页码锁定与四层来源隔离铁律。</p>
            <button type="button" class="btn btn-primary btn-sm" onclick="copyAIPrompt()">📋 复制提示词</button>
          </div>
          <div class="welcome-step">
            <div class="welcome-step-num">STEP 02</div>
            <h4 style="margin:6px 0; font-family:var(--font-serif);">导入 AI 解析 JSON</h4>
            <p style="font-size:12.5px; color:var(--ink-secondary); margin-bottom:12px;">将 PDF 与提示词发给 AI，把输出的 JSON 一键导入。</p>
            <button type="button" class="btn btn-terracotta-soft btn-sm" onclick="openBatchImportModal()">📥 导入 JSON</button>
          </div>
          <div class="welcome-step">
            <div class="welcome-step-num">STEP 03</div>
            <h4 style="margin:6px 0; font-family:var(--font-serif);">Bento 卡片回顾 & 写综述</h4>
            <p style="font-size:12.5px; color:var(--ink-secondary); margin-bottom:12px;">点击卡片查看 Liquid Glass 一页结论卡，勾选多篇导出综述。</p>
            <button type="button" class="btn btn-outline btn-sm" onclick="openEditor(null, 'full')">＋ 手动新建</button>
          </div>
        </div>
      </div>
    `;
    return;
  }

  const filtered = getFilteredPapers();
  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="glass-panel" style="text-align:center; padding:42px 24px;">
        <div style="font-size:15px; font-weight:600; margin-bottom:10px;">未检索到匹配的文献，请尝试调整搜索词或筛选标签。</div>
        <button type="button" class="btn btn-outline btn-sm" onclick="resetAllFilters()">🔄 重置全部筛选</button>
      </div>`;
    return;
  }

  if (currentView === 'matrix') renderMatrixView(container, filtered);
  else if (currentView === 'evidence') renderEvidenceView(container, filtered);
  else renderCardView(container, filtered);
}

function renderCardView(container, filtered) {
  const groupBy = document.getElementById('groupByFilter')?.value || 'NONE';
  const q = getSearchQuery();

  if (groupBy === 'NONE') {
    const visible = filtered.slice(0, currentPage * PAGE_SIZE);
    let html = `<div class="card-grid ${isCompact ? 'compact-mode' : ''}">${visible.map((p) => buildPaperCardHTML(p, q)).join('')}</div>`;
    if (visible.length < filtered.length) {
      html += `<div class="load-more-bar"><button type="button" class="btn btn-outline" onclick="loadMoreCards()">加载更多（已展示 ${visible.length} / ${filtered.length} 篇）</button></div>`;
    }
    container.innerHTML = html;
    return;
  }

  const groups = {};
  filtered.forEach((p) => {
    const key = groupBy === 'STATUS' ? (p.status === 'DONE' ? '✓ 已深度审计' : '⏳ 待补充精读') : (p.category === 'SCI' ? 'SCI / 国际期刊' : '中文核心期刊');
    if (!groups[key]) groups[key] = [];
    groups[key].push(p);
  });

  let html = '';
  Object.entries(groups).forEach(([gName, list]) => {
    const collapsed = collapsedGroups.has(gName);
    html += `<div class="group-header" onclick="toggleGroupCollapse('${escapeHtml(gName)}')"><h3>${collapsed ? '▶' : '▼'} ${escapeHtml(gName)}</h3><span class="group-count">${list.length} 篇</span></div>`;
    if (!collapsed) html += `<div class="card-grid ${isCompact ? 'compact-mode' : ''}">${list.map((p, idx) => buildPaperCardHTML(p, q, idx)).join('')}</div>`;
  });
  container.innerHTML = html;
}

function loadMoreCards() { currentPage += 1; renderMainContent(); }
function toggleGroupCollapse(g) { collapsedGroups.has(g) ? collapsedGroups.delete(g) : collapsedGroups.add(g); renderMainContent(); }

function buildPaperCardHTML(p, q, idx = 0) {
  const isSelected = selectedIds.has(p.id);
  const evList = p.evidences || [];
  const evCount = evList.length;
  const strongCount = evList.filter((e) => (e.strength || '').includes('强')).length;
  const evBadgeText = evCount === 0 ? '🧾 待补证据' : strongCount > 0 ? `🧾 ${evCount}条证据 (${strongCount}强)` : `🧾 ${evCount}条证据`;
  const evTooltip = evCount === 0 ? '点击直达 Step 5 添加原文证据' : '点击直达 Step 5 证据卡：\n' + evList.map((e, i) => `#${i + 1} ${e.claim || ''} (${e.location || ''})`).join('\n');
  const tagsArr = (p.tags || '').split(/\s+/).filter(Boolean);
  const visibleTags = tagsArr.slice(0, 3);
  const extraTagCount = tagsArr.length - visibleTags.length;

  const rawAuthors = String(p.authors || '').split('|')[0].trim();
  const authorParts = rawAuthors.split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
  const shortAuthor = authorParts.length > 1 ? `${authorParts[0].replace(/\s*[(（].*?[)）]/g, '').trim()} 等` : (rawAuthors || '');
  const cleanJournal = String(p.journal || '').replace(/[（(][^）)]*(?:分区|Top|核验|SCI|CSCD|核心)[^）)]*[）)]/gi, '').trim();
  const yearMatch = String(p.yearDoi || '').match(/\b(19|20)\d{2}\b/);
  const shortYear = yearMatch ? yearMatch[0] : String(p.yearDoi || '').split('|')[0].trim();
  const metaParts = [
    shortAuthor ? highlightText(shortAuthor, q) : '',
    cleanJournal ? `<strong>${highlightText(cleanJournal, q)}</strong>` : '',
    shortYear ? highlightText(shortYear, q) : ''
  ].filter(Boolean);
  const fullMetaTooltip = [p.authors, p.journal, p.yearDoi].filter(Boolean).join(' · ');

  return `
    <div class="paper-card ${p.status === 'DONE' ? 'is-done' : ''} ${isSelected ? 'selected' : ''}" data-paper-id="${escapeHtml(p.id)}" style="animation-delay:${Math.min(idx * 42, 260)}ms;">
      <div>
        <div class="card-top">
          <div class="badges">
            <span class="badge badge-cat">${p.category === 'SCI' ? 'SCI' : '中文核心'}</span>
            <span class="badge ${p.status === 'DONE' ? 'badge-done' : 'badge-todo'}">${p.status === 'DONE' ? '✓ 已审计' : '⏳ 待补充'}</span>
            <span class="badge ${evCount > 0 ? 'badge-ev' : 'badge-ev-empty'}" title="${escapeHtml(evTooltip)}" onclick="openEditorToStep('${escapeHtml(p.id)}', 'sec-step5')">${evBadgeText}</span>
          </div>
          <label style="display:flex; align-items:center; gap:5px; font-size:12px; cursor:pointer; color:var(--ink-secondary); font-weight:600;">
            <input type="checkbox" ${isSelected ? 'checked' : ''} onchange="toggleSelectPaper('${escapeHtml(p.id)}', this.checked)" />
            选中
          </label>
        </div>

        <div class="title-block" onclick="openEditor('${escapeHtml(p.id)}', 'quick')">
          <div class="title-zh">${highlightText(p.titleZh || '未命名文献', q)}</div>
          <div class="title-en">${highlightText(p.titleEn || '', q)}</div>
        </div>

        <div class="card-meta" title="${escapeHtml(fullMetaTooltip)}">${metaParts.join(' · ') || '暂无出处信息'}</div>

        <div class="editorial-quote" onclick="openEditor('${escapeHtml(p.id)}', 'quick')" style="cursor:pointer;">
          <div class="summary-eyebrow">概要</div>
          <span>${highlightText(p.oneLiner || '暂无概要，点击查看或补充精读笔记', q)}</span>
        </div>

        <div class="card-tags">${visibleTags.map((t) => `<span class="mini-tag">${highlightText(t, q)}</span>`).join('')}${extraTagCount > 0 ? `<span class="mini-tag-more">+${extraTagCount}</span>` : ''}</div>
      </div>

      <div class="card-footer">
        <span style="font-size:12px; color:var(--terracotta); letter-spacing:1px;">${escapeHtml(p.stars || '')}</span>
        <div style="display:flex; gap:6px;">
          <button type="button" class="btn btn-outline btn-sm" onclick="openEditor('${escapeHtml(p.id)}', 'quick')">✦ Bento 结论卡</button>
          <button type="button" class="btn btn-primary btn-sm" onclick="openEditor('${escapeHtml(p.id)}', 'full')">📖 精读编辑</button>
        </div>
      </div>
    </div>
  `;
}

function renderMatrixView(container, filtered) {
  const q = getSearchQuery();
  const rows = filtered.map((p) => `
    <tr>
      <td style="width:42px; text-align:center;"><input type="checkbox" ${selectedIds.has(p.id) ? 'checked' : ''} onchange="toggleSelectPaper('${escapeHtml(p.id)}', this.checked)" /></td>
      <td style="min-width:220px;">
        <div style="font-family:var(--font-serif); font-weight:700; cursor:pointer;" onclick="openEditor('${escapeHtml(p.id)}', 'quick')">${highlightText(p.titleZh || '', q)}</div>
        <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">${highlightText(p.journal || '', q)} · ${highlightText(p.yearDoi || '', q)}</div>
      </td>
      <td>${highlightText(p.s3a || '—', q)}</td>
      <td>${highlightText(p.s3b || '—', q)}</td>
      <td>${highlightText(p.s3c || '—', q)}</td>
      <td>${highlightText(p.s6 || '—', q)}</td>
      <td style="color:var(--terracotta);">${highlightText(p.missingInfo || p.s7 || '—', q)}</td>
    </tr>
  `).join('');

  container.innerHTML = `<div class="matrix-wrap"><table class="matrix-table"><thead><tr><th>选</th><th>文献信息</th><th>研究架构 (3a)</th><th>组件/模型与验证 (3b)</th><th>变量与优化 (3c)</th><th>核心结论 (6)</th><th>复现缺失与局限</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderEvidenceView(container, filtered) {
  const q = getSearchQuery();
  const allRows = [];
  filtered.forEach((p) => (p.evidences || []).forEach((ev) => allRows.push({ paper: p, ev })));
  if (!allRows.length) {
    container.innerHTML = `<div class="glass-panel" style="text-align:center; padding:36px;">暂无已录入的 Claim–Evidence–Location 证据卡。</div>`;
    return;
  }
  const rowsHtml = allRows.map(({ paper, ev }) => `
    <tr>
      <td style="min-width:190px;"><div style="font-family:var(--font-serif); font-weight:700; cursor:pointer;" onclick="openEditor('${escapeHtml(paper.id)}', 'quick')">${highlightText(paper.titleZh || '', q)}</div></td>
      <td style="font-weight:600;">${highlightText(ev.claim || '', q)}</td>
      <td>${highlightText(ev.evidence || '', q)}</td>
      <td><span class="loc-tag">${highlightText(ev.location || '', q)}</span></td>
      <td><span class="badge badge-done">${highlightText(ev.strength || '', q)}</span></td>
      <td style="font-size:12px;"><div style="color:var(--ink);"><strong>✓ 能证明：</strong>${highlightText(ev.canProve || '', q)}</div><div style="color:var(--terracotta); margin-top:4px;"><strong>✕ 不能证明：</strong>${highlightText(ev.cannotProve || '', q)}</div></td>
    </tr>
  `).join('');
  container.innerHTML = `<div class="matrix-wrap"><table class="matrix-table"><thead><tr><th>所属文献</th><th>核心主张 (Claim)</th><th>量化证据 (Evidence)</th><th>原文定位</th><th>证据强度</th><th>论证边界</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
}

function toggleSelectPaper(id, checked) {
  checked ? selectedIds.add(id) : selectedIds.delete(id);
  updateSelectionBar();
  renderStats();
  if (currentView === 'card') renderMainContent();
}
function selectAllVisible() {
  const list = getFilteredPapers();
  list.forEach((p) => selectedIds.add(p.id));
  renderAll();
  showToast(`已选中 ${list.length} 篇文献`);
}
function clearSelection() { selectedIds.clear(); renderAll(); showToast('已清空勾选'); }
function updateSelectionBar() {
  const el = document.getElementById('selectedCountText');
  const clearBtn = document.getElementById('clearSelBtn');
  if (clearBtn) clearBtn.disabled = selectedIds.size === 0;
  if (!el) return;
  if (selectedIds.size === 0) {
    el.textContent = '💡 请先勾选文献（或点右侧「全选当前」），再生成 Word 综述或 AI 写作 Prompt。';
  } else {
    el.textContent = `✅ 已勾选 ${selectedIds.size} 篇文献，点击右侧「综述导出 & AI 写作」即可生成。`;
  }
}

function autoResizeTextarea(el) {
  if (!el) return;
  const row = el.closest('.two-col, .three-col');
  const targets = row ? Array.from(row.querySelectorAll('textarea')) : [el];
  targets.forEach((ta) => { ta.style.height = '0px'; });
  const heights = targets.map((ta) => (ta.scrollHeight > 0 ? ta.scrollHeight + 2 : 44));
  const maxH = Math.max(44, ...heights);
  targets.forEach((ta) => { ta.style.height = maxH + 'px'; });
}

function autoResizeAllTextareas(root = document, sync = false) {
  const run = () => {
    const seen = new Set();
    root.querySelectorAll('#editorModal textarea').forEach((ta) => {
      if (seen.has(ta)) return;
      const row = ta.closest('.two-col, .three-col');
      const targets = row ? Array.from(row.querySelectorAll('textarea')) : [ta];
      targets.forEach((t) => seen.add(t));
      autoResizeTextarea(ta);
    });
  };
  if (sync) run();
  else requestAnimationFrame(run);
}

window.addEventListener('resize', () => {
  updateSegmentedGlider('.view-tabs');
  if (document.getElementById('editorModal')?.classList.contains('open')) {
    autoResizeAllTextareas();
    updateSegmentedGlider('.mode-switch', skipAnim);
  }
  if (document.getElementById('synthesisModal')?.classList.contains('open')) {
    updateSegmentedGlider('.synth-mode-tabs');
  }
});

/* P0-2 修复：使用 getBoundingClientRect() 计算相对容器的精确偏移 */
function initScrollSpy() {
  const scrollBox = document.getElementById('modalBodyScroll');
  const navBar = document.getElementById('stepNavBar');
  if (navBar && scrollBox) {
    navBar.querySelectorAll('a[data-step]').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const stepId = a.getAttribute('data-step');
        const target = document.getElementById(stepId);
        if (!target) return;
        navBar.querySelectorAll('a').forEach((lnk) => lnk.classList.toggle('active-step', lnk === a));
        const top = target.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top + scrollBox.scrollTop - 16;
        scrollBox.scrollTo({ top, behavior: 'smooth' });
        target.classList.add('highlight-flash');
        setTimeout(() => target.classList.remove('highlight-flash'), 1100);
      });
    });
  }
  if (!scrollBox) return;
  scrollBox.addEventListener('scroll', () => {
    const links = document.querySelectorAll('#stepNavBar a');
    const containerTop = scrollBox.getBoundingClientRect().top;
    let activeId = '';
    links.forEach((a) => {
      const target = document.getElementById(a.getAttribute('data-step'));
      if (target) {
        const relTop = target.getBoundingClientRect().top - containerTop;
        if (relTop <= 75) activeId = a.getAttribute('data-step');
      }
    });
    links.forEach((a) => a.classList.toggle('active-step', a.getAttribute('data-step') === activeId));
  });
}

function openEditorToStep(id, stepId) {
  openEditor(id, 'full');
  setTimeout(() => {
    const bodyScroll = document.getElementById('modalBodyScroll');
    const target = document.getElementById(stepId);
    if (bodyScroll && target) {
      const top = target.getBoundingClientRect().top - bodyScroll.getBoundingClientRect().top + bodyScroll.scrollTop - 16;
      bodyScroll.scrollTo({ top, behavior: 'smooth' });
      target.classList.add('highlight-flash');
      setTimeout(() => target.classList.remove('highlight-flash'), 1200);
    }
  }, 80);
}

function fillEditorFields(paper) {
  const deleteBtn = document.getElementById('deleteBtn');
  if (!paper) {
    document.getElementById('editId').value = '';
    document.getElementById('modalTitle').textContent = '➕ 新增文献精读卡';
    deleteBtn?.classList.add('hidden');
    ['f_titleZh', 'f_titleEn', 'f_authors', 'f_journal', 'f_yearDoi', 'f_tags', 'f_oneLiner', 'f_s1', 'f_s2', 'f_s6', 'f_s3a', 'f_s3b', 'f_s3c', 'f_missingInfo', 'f_figAudit', 'f_s5', 'f_s7', 'f_reviewer3', 'f_s8'].forEach((fid) => {
      const el = document.getElementById(fid);
      if (el) el.value = '';
    });
    document.getElementById('f_category').value = 'SCI';
    document.getElementById('f_status').value = 'TODO';
    document.getElementById('f_stars').value = '★★★★☆';
    currentEvidences = [];
    currentComponents = undefined;
    currentKpi = undefined;
    currentImageData = '';
  } else {
    document.getElementById('editId').value = paper.id;
    document.getElementById('modalTitle').textContent = `✦ ${paper.titleZh || '文献详情'}`;
    deleteBtn?.classList.remove('hidden');
    document.getElementById('f_titleZh').value = paper.titleZh || '';
    document.getElementById('f_titleEn').value = paper.titleEn || '';
    document.getElementById('f_authors').value = paper.authors || '';
    document.getElementById('f_journal').value = paper.journal || '';
    document.getElementById('f_yearDoi').value = paper.yearDoi || '';
    document.getElementById('f_category').value = paper.category || 'SCI';
    document.getElementById('f_status').value = paper.status || 'TODO';
    document.getElementById('f_stars').value = paper.stars || '★★★★☆';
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
    currentComponents = Array.isArray(paper.components) ? [...paper.components] : undefined;
    currentKpi = paper.kpi ? JSON.parse(JSON.stringify(paper.kpi)) : undefined;
    currentImageData = paper.imageData || '';
  }
  renderEvidenceEditorList();
  renderImagePreview();
}

function openEditor(id, initialMode = 'quick') {
  const modal = document.getElementById('editorModal');
  document.getElementById('draftSavedBadge')?.classList.add('hidden');
  const paper = id ? papers.find((p) => p.id === id) : null;
  activePaperObj = paper ? JSON.parse(JSON.stringify(paper)) : null;
  isFullFormPopulated = false;

  const targetMode = paper ? initialMode : 'full';
  if (targetMode === 'full') {
    fillEditorFields(paper);
    isFullFormPopulated = true;
  } else {
    document.getElementById('editId').value = paper.id;
    document.getElementById('modalTitle').textContent = `✦ ${paper.titleZh || '文献详情'}`;
    document.getElementById('deleteBtn')?.classList.remove('hidden');
  }

  const evtTarget = typeof window.event !== 'undefined' && window.event && window.event.target ? window.event.target : null;
  const originEl = (evtTarget && evtTarget.closest && (evtTarget.closest('.paper-card') || evtTarget.closest('.btn'))) ||
    (id ? document.querySelector(`.paper-card[data-paper-id="${CSS.escape(id)}"]`) : null);
  modal._originEl = originEl || null;

  modal.classList.add('open');
  setAuditMode(targetMode, true);
  runGenieEffect(modal, originEl, 'open');
}

function runGenieEffect(modal, originEl, direction) {
  const panel = modal?.querySelector('.modal-panel');
  if (!panel) return;
  if (panel._genieWatchdog) {
    clearTimeout(panel._genieWatchdog);
    panel._genieWatchdog = null;
  }
  if (panel._genieAnim) {
    try { panel._genieAnim.cancel(); } catch (e) {}
    panel._genieAnim = null;
  }

  const cleanup = () => {
    if (panel._genieWatchdog) {
      clearTimeout(panel._genieWatchdog);
      panel._genieWatchdog = null;
    }
    panel._genieAnim = null;
    modal.classList.remove('genie-closing');
    if (direction === 'close') modal.classList.remove('open');
    panel.style.transform = '';
    panel.style.opacity = '';
  };

  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isMobile = window.innerWidth <= 768 || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

  if (!reduced && panel.animate && isMobile) {
    if (direction === 'open') {
      modal.classList.remove('genie-closing');
      const anim = panel.animate([
        { transform: 'translate3d(0, 22px, 0) scale(0.96)', opacity: 0 },
        { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 }
      ], { duration: 320, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'backwards' });
      panel._genieAnim = anim;
      panel._genieWatchdog = setTimeout(cleanup, 380);
      anim.onfinish = cleanup;
      anim.oncancel = () => { panel._genieAnim = null; };
    } else {
      modal.classList.add('genie-closing');
      const anim = panel.animate([
        { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
        { transform: 'translate3d(0, 20px, 0) scale(0.95)', opacity: 0 }
      ], { duration: 200, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' });
      panel._genieAnim = anim;
      panel._genieWatchdog = setTimeout(() => { try { anim.cancel(); } catch (e) {} cleanup(); }, 240);
      anim.onfinish = () => { try { anim.cancel(); } catch (e) {} cleanup(); };
      anim.oncancel = () => { panel._genieAnim = null; };
    }
    return;
  }

  if (reduced || !panel.animate || !originEl || !document.body.contains(originEl) || !originEl.getBoundingClientRect) {
    cleanup();
    return;
  }

  panel.style.transform = 'none';
  const dst = panel.getBoundingClientRect();
  const src = originEl.getBoundingClientRect();

  if (dst.width <= 0 || src.width <= 0) {
    cleanup();
    return;
  }

  const dx = (src.left + src.width / 2) - (dst.left + dst.width / 2);
  const dy = (src.top + src.height / 2) - (dst.top + dst.height / 2);
  const sx = Math.max(0.18, Math.min(0.88, src.width / dst.width));
  const sy = Math.max(0.14, Math.min(0.88, src.height / dst.height));

  if (direction === 'open') {
    modal.classList.remove('genie-closing');
    try {
      // 柔和无回弹版：卡片原位渐显 + 轻度纵向抽出再柔和横向铺满 + 490ms 零回弹缓停
      const p1X = (dx * 0.42).toFixed(1);
      const p1Y = (dy * 0.36).toFixed(1);
      const p1Sx = (sx + (1 - sx) * 0.32).toFixed(3);
      const p1Sy = (sy + (1 - sy) * 0.64).toFixed(3);

      const p2X = (dx * 0.08).toFixed(1);
      const p2Y = (dy * 0.06).toFixed(1);
      const p2Sx = (sx + (1 - sx) * 0.90).toFixed(3);
      const p2Sy = (sy + (1 - sy) * 0.95).toFixed(3);

      const anim = panel.animate([
        { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${(sx * 0.90).toFixed(3)}, ${(sy * 0.94).toFixed(3)})`, opacity: 0 },
        { transform: `translate3d(${p1X}px, ${p1Y}px, 0) scale(${p1Sx}, ${p1Sy})`, opacity: 0.78, offset: 0.36 },
        { transform: `translate3d(${p2X}px, ${p2Y}px, 0) scale(${p2Sx}, ${p2Sy})`, opacity: 0.96, offset: 0.74 },
        { transform: 'translate3d(0, 0, 0) scale(1, 1)', opacity: 1 }
      ], {
        duration: 490,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'backwards'
      });
      panel._genieAnim = anim;
      panel._genieWatchdog = setTimeout(cleanup, 550);
      anim.onfinish = cleanup;
      anim.oncancel = () => { panel._genieAnim = null; };
    } catch (e) {
      cleanup();
    }
  } else {
    modal.classList.add('genie-closing');
    // 利落不拖沓的 260ms 水滴收起
    const midX = (dx * 0.34).toFixed(1);
    const midY = (dy * 0.46).toFixed(1);
    const midSx = (1 - (1 - sx) * 0.54).toFixed(3);
    const midSy = (1 - (1 - sy) * 0.30).toFixed(3);

    const anim = panel.animate([
      { transform: 'translate3d(0, 0, 0) scale(1, 1)', opacity: 1 },
      { transform: `translate3d(${midX}px, ${midY}px, 0) scale(${midSx}, ${midSy})`, opacity: 0.88, offset: 0.45 },
      { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`, opacity: 0 }
    ], {
      duration: 260,
      easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
      fill: 'forwards'
    });
    panel._genieAnim = anim;
    panel._genieWatchdog = setTimeout(() => { try { anim.cancel(); } catch (e) {} cleanup(); }, 300);
    anim.onfinish = () => { try { anim.cancel(); } catch (e) {} cleanup(); };
    anim.oncancel = () => { panel._genieAnim = null; };
  }
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  if (modalId === 'editorModal' || modal._originEl) {
    runGenieEffect(modal, modal._originEl, 'close');
    return;
  }
  modal.classList.remove('open');
}

function setAuditMode(mode, skipAnim = false) {
  const modalPanel = document.querySelector('#editorModal .modal-panel');
  const fullContainer = document.getElementById('fullEditorContainer');
  const quickContainer = document.getElementById('quickCardContainer');
  const stepNav = document.getElementById('stepNavBar');
  const btnFull = document.getElementById('btnModeFull');
  const btnQuick = document.getElementById('btnModeQuick');
  const bodyScroll = document.getElementById('modalBodyScroll');
  if (bodyScroll) bodyScroll.scrollTo({ top: 0, behavior: 'instant' });

  if (mode === 'quick') {
    modalPanel?.classList.add('is-quick-mode');
    modalPanel?.classList.remove('is-full-mode');
    fullContainer.classList.add('hidden');
    stepNav?.classList.add('hidden');
    quickContainer.classList.remove('hidden');
    btnQuick.classList.add('active');
    btnFull.classList.remove('active');
    renderQuickCardView();
    updateSegmentedGlider('.mode-switch', skipAnim);
  } else {
    modalPanel?.classList.add('is-full-mode');
    modalPanel?.classList.remove('is-quick-mode');
    quickContainer.classList.add('hidden');
    fullContainer.classList.remove('hidden');
    stepNav?.classList.remove('hidden');
    btnFull.classList.add('active');
    btnQuick.classList.remove('active');
    ensureFullFormPopulated();
    autoResizeAllTextareas(document, true);
    updateSegmentedGlider('.mode-switch', skipAnim);
  }
}

function ensureFullFormPopulated() {
  if (!isFullFormPopulated) {
    fillEditorFields(activePaperObj);
    isFullFormPopulated = true;
  }
}

function collectFormData() {
  if (!isFullFormPopulated && activePaperObj) return JSON.parse(JSON.stringify(activePaperObj));
  syncEvidenceInputsFromDOM();
  return {
    id: document.getElementById('editId').value || 'p_' + Date.now(),
    titleZh: document.getElementById('f_titleZh').value.trim(),
    titleEn: document.getElementById('f_titleEn').value.trim(),
    authors: document.getElementById('f_authors').value.trim(),
    journal: document.getElementById('f_journal').value.trim(),
    yearDoi: document.getElementById('f_yearDoi').value.trim(),
    category: document.getElementById('f_category').value,
    status: document.getElementById('f_status').value,
    stars: document.getElementById('f_stars').value,
    components: currentComponents,
    kpi: currentKpi,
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

/* A2/A3 修复：优先读取显式 KPI 三元组（产出→代价→边界）与贡献率分解，剥离 [AI推测]/[原文矛盾] 噪声 */
function stripAuditAnnotations(text) {
  return String(text || '')
    .replace(/\[AI推测\][^。；\n)]*/gi, '')
    .replace(/\[AI推断\][^。；\n)]*/gi, '')
    .replace(/\[原文未披露\][^。；\n)]*/gi, '')
    .replace(/\[原文矛盾\][^。；\n)]*/gi, '');
}

function extractBentoMetrics(d) {
  const kpis = [];
  const breakdownBars = [];

  const typeMap = {
    sim: 'SIM · 仿真优化',
    exp: 'EXP · 实验实证',
    review: 'REVIEW · 综述',
    mech: 'MECH · 机理方法',
    social: 'SOCIAL · 社科实证'
  };

  // 1. 最高优先级：读取铁律 7 顶层三槽结构 d.kpi (headline / grounds / limits)
  if (d.kpi && d.kpi.headline) {
    const tLabel = typeMap[d.kpi.type] || 'HEADLINE';
    const h = d.kpi.headline || {};
    const g = d.kpi.grounds || {};
    const l = d.kpi.limits || {};
    kpis.push({
      eyebrow: `${tLabel} · 最硬结论`,
      num: h.num || null,
      label: h.label || '核心结论',
      context: h.context || ''
    });
    kpis.push({
      eyebrow: 'GROUNDS · 证据的代价',
      num: g.num || null,
      label: g.label || '校验与样本基础',
      context: g.context || (d.s3b ? d.s3b.slice(0, 80) : '未填写校验口径')
    });
    kpis.push({
      eyebrow: 'LIMITS · 失效边界',
      num: l.num || null,
      label: l.label || '适用边界与外推限制',
      context: l.context || (d.s7 ? d.s7.slice(0, 80) : '未填写失效边界')
    });
  } else {
    // 2. 兼容兜底：构造结构化三槽，避免孤立单卡出现
    const ev0 = (d.evidences || [])[0] || {};
    kpis.push({
      eyebrow: 'HEADLINE · 核心主张',
      num: (ev0.kpi && ev0.kpi.num) || null,
      label: (ev0.kpi && ev0.kpi.label) || ev0.claim || '核心结论',
      context: ev0.evidence ? `${ev0.evidence.slice(0, 90)}${ev0.location ? '（' + ev0.location + '）' : ''}` : (d.s6 || '未填写核心结论')
    });
    kpis.push({
      eyebrow: 'GROUNDS · 证据与校验',
      num: null,
      label: '方法与校验基础',
      context: stripAuditAnnotations(d.s3b || d.s3a || '待补充方法校验信息').slice(0, 110)
    });
    kpis.push({
      eyebrow: 'LIMITS · 失效边界',
      num: null,
      label: '局限与复现缺失',
      context: (d.s7 || d.missingInfo || '待补充批判性审读').slice(0, 110)
    });
  }

  // 3. 专项提取方差贡献率/占比分解条（严格避免拆分小数）
  const sources = [
    ...(d.evidences || []).map((e) => ({ text: stripAuditAnnotations(e.evidence || ''), label: e.claim || '' })),
    { text: stripAuditAnnotations(d.s6 || ''), label: '核心结论关键指标' }
  ];
  const fullStatsText = sources.map((s) => s.text).join('；');
  const contribRegex = /([^\s，。；：、（）()0-9.]{2,12}?)(?:方差)?贡献率(?:达|为|仅)?\s*(\d+(?:\.\d+)?)%/g;
  let m;
  while ((m = contribRegex.exec(fullStatsText)) !== null) {
    const rawLabel = m[1].replace(/^(?:显示|表明|加上|以及|和|与|其中|而)/, '').trim();
    const numVal = parseFloat(m[2]);
    if (rawLabel.length >= 2 && numVal > 0 && numVal <= 100 && !breakdownBars.some((b) => b.label === rawLabel)) {
      breakdownBars.push({ label: rawLabel, val: numVal });
    }
    if (breakdownBars.length >= 4) break;
  }

  return { kpis, breakdownBars };
}

function extractTechPills(d) {
  if (Array.isArray(d.components) && d.components.length > 0) {
    return d.components.slice(0, 6);
  }
  const cleanText = stripAuditAnnotations(`${d.s3b || ''} ${d.s3c || ''}`);
  const pills = [];
  const patterns = [
    /Type\s*\d+[a-zA-Z0-9-]*/g,
    /L\d+\(\d+[⁴³²\d]+\)/g,
    /\b(?:ANOVA|SNR|PID|TRNSYS|Fluent|EnergyPlus|Python|MATLAB|Minitab|CFD)\b/gi
  ];
  patterns.forEach((re) => {
    const matches = cleanText.match(re) || [];
    matches.forEach((token) => {
      const norm = token.trim();
      if (!pills.some((p) => p.toLowerCase() === norm.toLowerCase())) pills.push(norm);
    });
  });
  return pills.slice(0, 6);
}

function renderQuickCardView() {
  const box = document.getElementById('quickCardContainer');
  if (!box) return;
  const d = collectFormData();
  const totalEv = (d.evidences || []).length;
  const topEv = (d.evidences || []).slice(0, 2);
  const { kpis, breakdownBars } = extractBentoMetrics(d);
  const techPills = extractTechPills(d);

  const hasBars = breakdownBars.length >= 2;
  const topRowHtml = kpis.length
    ? `<div class="bento-top-row ${kpis.length === 2 ? 'two-col-only' : ''}">
        ${kpis.map((k, idx) => `
          <div class="bento-glass ${idx === 0 ? 'warm-tint' : ''} bento-kpi-card">
            <div class="bento-kpi-eyebrow">${escapeHtml(k.eyebrow)}</div>
            ${k.num ? `<div class="bento-kpi-num">${escapeHtml(k.num)}</div>` : `<div class="bento-kpi-qual">${escapeHtml(k.label)}</div>`}
            ${k.num ? `<div class="bento-kpi-label">${escapeHtml(k.label)}</div>` : ''}
            ${k.context ? `<div class="bento-kpi-context">${escapeHtml(k.context)}</div>` : ''}
          </div>
        `).join('')}
      </div>`
    : '';

  const breakdownHtml = hasBars
    ? `<div class="bento-glass bento-bars-card">
        <div class="bento-kpi-eyebrow" style="margin-bottom:2px;">ANOVA VARIANCE CONTRIBUTION · 参数贡献率分解</div>
        ${breakdownBars.map((b, i) => `
          <div class="bento-bar-row">
            <div class="bento-bar-meta">
              <span>${escapeHtml(b.label)}</span>
              <span class="bento-bar-val">${b.val}%</span>
            </div>
            <div class="bento-bar-track">
              <div class="bento-bar-fill" style="width:${Math.max(4, Math.min(100, b.val))}%; opacity:${i === 0 ? 1 : i === 1 ? 0.72 : 0.45};"></div>
            </div>
          </div>
        `).join('')}
      </div>`
    : '';

  const evHtml = topEv.length
    ? topEv.map((e, i) => `
        <div class="bento-ev-item">
          <div><strong>[#${i + 1}] ${escapeHtml(e.claim || '')}</strong> <span class="loc-tag">${escapeHtml(e.location || '未标页码')}</span></div>
          <div style="margin-top:4px; color:var(--ink-secondary);">${escapeHtml(e.evidence || '')}</div>
        </div>
      `).join('')
    : '<div style="font-size:12.5px; color:var(--text-muted); margin-top:6px;">暂无证据卡记录</div>';

  const boundaryText = [d.s7 ? `【局限】${d.s7}` : '', d.missingInfo ? `【缺失与矛盾】${d.missingInfo}` : ''].filter(Boolean).join('\n') || '未填写边界条件';

  box.innerHTML = `
    <div class="bento-sheet">
      <div class="bento-glass bento-hero">
        <div class="bento-title-zh">${escapeHtml(d.titleZh || '未命名文献')}</div>
        <div class="bento-title-en">${escapeHtml(d.titleEn || '')}</div>
        <div class="bento-meta">
          <span class="badge badge-cat">${d.category === 'SCI' ? 'SCI' : '中文核心'}</span>
          <span class="badge ${d.status === 'DONE' ? 'badge-done' : 'badge-todo'}">${d.status === 'DONE' ? '✓ 已审计' : '⏳ 待补充'}</span>
          <span>👤 ${escapeHtml(d.authors || '—')}</span>
          <span>📰 ${escapeHtml(d.journal || '—')}</span>
          <span class="loc-tag">${escapeHtml(d.yearDoi || '—')}</span>
          <span style="color:var(--terracotta);">${escapeHtml(d.stars || '')}</span>
        </div>
        <div class="bento-thesis">“${escapeHtml(d.oneLiner || '未填写一句话定位')}”</div>
      </div>

      ${topRowHtml}
      ${breakdownHtml}

      <div class="bento-grid-2">
        <div class="bento-glass warm-tint bento-box">
          <h4>🧩 研究空白 · Research Gap</h4>
          <p>${escapeHtml(d.s2 || d.s1 || '未填写')}</p>
        </div>
        <div class="bento-glass bento-box">
          <h4>⚙️ 方法架构与已验证组件</h4>
          ${techPills.length ? `<div class="bento-tech-pills">${techPills.map((t) => `<span class="bento-tech-pill">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
          <p><strong>架构：</strong>${escapeHtml(d.s3a || '—')}
<strong>组件/验证：</strong>${escapeHtml(d.s3b || '—')}</p>
        </div>
      </div>

      <div class="bento-grid-2">
        <div class="bento-glass bento-box">
          <h4>🎯 核心结论与 Top ${topEv.length} 硬核证据（共 ${totalEv} 条）</h4>
          <p style="font-weight:600; color:var(--ink);">${escapeHtml(d.s6 || '未填写核心结论')}</p>
          ${evHtml}
        </div>
        <div class="bento-glass bento-box b-boundary">
          <h4>⚠️ 边界与局限审计（防盲目引用）</h4>
          <p>${escapeHtml(boundaryText)}</p>
        </div>
      </div>

      ${d.imageData ? `
        <div class="bento-glass bento-box" style="text-align:center;">
          <h4>🖼️ 核心架构图 / 结果图（点击全屏放大）</h4>
          <img src="${d.imageData}" onclick="openLightbox(this.src)" style="max-width:100%; max-height:290px; border-radius:var(--r-md); margin-top:8px; cursor:zoom-in;" />
        </div>
      ` : ''}

      <div class="bento-glass bento-box">
        <h4>✦ 可直接复用的科研资产</h4>
        <p>${escapeHtml(d.s8 || '未填写可复用清单')}</p>
      </div>

      <div class="bento-switch-bar" onclick="setAuditMode('full')">
        📖 切换至「九步深度档案」查看全部 ${totalEv} 条证据、完整参数与编辑内容 ➔
      </div>
    </div>
  `;
}

function syncEvidenceInputsFromDOM() {
  const items = document.querySelectorAll('#evidenceListContainer .ev-item');
  if (!items.length) return;
  currentEvidences = Array.from(items).map((item, idx) => {
    const prev = currentEvidences[idx] || {};
    const obj = {
      claim: item.querySelector('.ev-claim')?.value.trim() || '',
      evidence: item.querySelector('.ev-evidence')?.value.trim() || '',
      location: item.querySelector('.ev-location')?.value.trim() || '',
      strength: item.querySelector('.ev-strength')?.value.trim() || '',
      canProve: item.querySelector('.ev-can')?.value.trim() || '',
      cannotProve: item.querySelector('.ev-cannot')?.value.trim() || ''
    };
    if (prev.kpi) obj.kpi = prev.kpi;
    return obj;
  });
}

function renderEvidenceEditorList() {
  const container = document.getElementById('evidenceListContainer');
  if (!container) return;
  if (!currentEvidences.length) {
    container.innerHTML = `<div style="font-size:12.5px; color:var(--text-muted);">暂无证据卡，前 2 条将自动置顶至 Bento 一页结论卡。</div>`;
    return;
  }
  container.innerHTML = currentEvidences.map((ev, idx) => `
    <div class="ev-item">
      <div class="ev-header">
        <span class="ev-badge-num">EVIDENCE #${idx + 1} ${idx < 2 ? '<span class="badge badge-done" style="margin-left:6px;">置顶 Bento 卡</span>' : ''}</span>
        <button type="button" class="btn btn-danger-soft btn-sm" onclick="removeEvidenceCard(${idx})">删除</button>
      </div>
      <div class="two-col">
        <div class="field-group"><label>核心主张 (Claim)</label><input type="text" class="ev-claim" value="${escapeHtml(ev.claim || '')}" oninput="markDraftDirty()" /></div>
        <div class="field-group"><label>原文定位 (PDF页码 / Fig / Table)</label><input type="text" class="ev-location" value="${escapeHtml(ev.location || '')}" oninput="markDraftDirty()" /></div>
      </div>
      <div class="field-group"><label>量化数值与证据 (Evidence)</label><textarea class="ev-evidence" oninput="markDraftDirty(); autoResizeTextarea(this)">${escapeHtml(ev.evidence || '')}</textarea></div>
      <div class="three-col">
        <div class="field-group"><label>证据强度</label><input type="text" class="ev-strength" value="${escapeHtml(ev.strength || '')}" oninput="markDraftDirty()" /></div>
        <div class="field-group"><label>✓ 能证明什么</label><input type="text" class="ev-can" value="${escapeHtml(ev.canProve || '')}" oninput="markDraftDirty()" /></div>
        <div class="field-group"><label>✕ 不能证明什么</label><input type="text" class="ev-cannot" value="${escapeHtml(ev.cannotProve || '')}" oninput="markDraftDirty()" /></div>
      </div>
    </div>
  `).join('');
  autoResizeAllTextareas(container);
}

function addEvidenceCard() {
  syncEvidenceInputsFromDOM();
  currentEvidences.push({ claim: '', evidence: '', location: '', strength: '强', canProve: '', cannotProve: '' });
  renderEvidenceEditorList();
  markDraftDirty();
}
function removeEvidenceCard(idx) {
  syncEvidenceInputsFromDOM();
  currentEvidences.splice(idx, 1);
  renderEvidenceEditorList();
  markDraftDirty();
}

function insertLayerTag(tag) {
  const ta = document.getElementById('f_s5');
  if (!ta) return;
  const s = ta.selectionStart || 0, e = ta.selectionEnd || 0;
  const prefix = s > 0 && ta.value[s - 1] !== '\n' ? '\n' : '';
  ta.value = ta.value.slice(0, s) + prefix + tag + ta.value.slice(e);
  ta.focus();
  autoResizeTextarea(ta);
  markDraftDirty();
}

function handleImageUpload(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const maxW = 1100;
      let w = img.width, h = img.height;
      if (w > maxW) { h = Math.round((h * maxW) / w); w = maxW; }
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      let q = 0.84, dataUrl = canvas.toDataURL('image/jpeg', q);
      while (dataUrl.length > 280000 && q > 0.3) { q -= 0.1; dataUrl = canvas.toDataURL('image/jpeg', q); }
      currentImageData = dataUrl;
      renderImagePreview();
      markDraftDirty();
      showToast('图片已压缩加载，点击图片可全屏缩放');
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

/* P0-3 修复：使用 openLightbox(this.src) 避免 base64 字符串重复写入 onclick 属性 */
function renderImagePreview() {
  const box = document.getElementById('imgPreviewBox');
  if (!box) return;
  box.innerHTML = currentImageData
    ? `<img src="${currentImageData}" onclick="openLightbox(this.src)" /><div style="margin-top:6px;"><button type="button" class="btn btn-danger-soft btn-sm" onclick="removeUploadedImage()">🗑 移除截图</button></div>`
    : `<span style="font-size:12px; color:var(--text-muted);">暂未上传截图</span>`;
}
function removeUploadedImage() { currentImageData = ''; renderImagePreview(); markDraftDirty(); }

function openLightbox(src) {
  const overlay = document.getElementById('imageLightbox');
  const img = document.getElementById('lightboxImg');
  if (!overlay || !img) return;
  img.src = src;
  resetLightboxZoom();
  overlay.classList.add('open');
}
function closeLightbox() { document.getElementById('imageLightbox')?.classList.remove('open'); }
function resetLightboxZoom() { lbScale = 1; lbX = 0; lbY = 0; applyLightboxTransform(); }
function applyLightboxTransform() {
  const img = document.getElementById('lightboxImg');
  if (img) img.style.transform = `translate(${lbX}px, ${lbY}px) scale(${lbScale})`;
}
function initLightboxEvents() {
  const overlay = document.getElementById('imageLightbox');
  const img = document.getElementById('lightboxImg');
  if (!overlay || !img) return;
  overlay.addEventListener('wheel', (e) => {
    if (!overlay.classList.contains('open')) return;
    e.preventDefault();
    lbScale = Math.min(4, Math.max(0.5, lbScale + (e.deltaY < 0 ? 0.15 : -0.15)));
    applyLightboxTransform();
  }, { passive: false });
  img.addEventListener('mousedown', (e) => { lbDragging = true; lbStartX = e.clientX - lbX; lbStartY = e.clientY - lbY; });
  window.addEventListener('mousemove', (e) => { if (!lbDragging) return; lbX = e.clientX - lbStartX; lbY = e.clientY - lbStartY; applyLightboxTransform(); });
  window.addEventListener('mouseup', () => { lbDragging = false; });
}

/* P2-7 修复：本地草稿存储异常时显式提示，不再静默吞错 */
function markDraftDirty() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    const badge = document.getElementById('draftSavedBadge');
    try {
      localStorage.setItem(LS_DRAFT_KEY, JSON.stringify(collectFormData()));
      if (badge) {
        badge.textContent = '✓ 草稿已暂存';
        badge.classList.remove('hidden');
      }
    } catch (e) {
      if (badge) {
        badge.textContent = '⚠️ 草稿暂存空间已满，请直接点击保存';
        badge.classList.remove('hidden');
      }
    }
  }, 500);
}

async function savePaper() {
  const data = collectFormData();
  if (!data.titleZh) { showToast('⚠️ 请至少填写中文标题'); return; }
  await dbPutPaper(data);
  document.getElementById('editId').value = data.id;
  safeStorageRemove(LS_DRAFT_KEY);
  document.getElementById('draftSavedBadge')?.classList.add('hidden');
  renderAll();
  if (!document.getElementById('quickCardContainer').classList.contains('hidden')) renderQuickCardView();
  showToast('💾 已保存到本地数据库');
}

async function deletePaper() {
  const id = document.getElementById('editId').value;
  if (!id || !confirm('确定要删除这篇文献的精读记录吗？')) return;
  await dbDeletePaper(id);
  closeModal('editorModal');
  renderAll();
  showToast('🗑 已删除');
}

function exportSingleMarkdown() {
  const d = collectFormData();
  const evText = (d.evidences || []).map((e, i) => `### 证据 #${i + 1}：${e.claim}
- **证据**：${e.evidence}
- **定位**：${e.location}
- **能证明**：${e.canProve}
- **不能证明**：${e.cannotProve}`).join('\n\n');
  const md = `# ${d.titleZh}
> ${d.titleEn} | ${d.authors} | ${d.journal} (${d.yearDoi})

## 一句话定位
${d.oneLiner}

## 研究问题与 Gap
- ${d.s1}
- ${d.s2}

## 方法与复现审计
- 架构：${d.s3a}
- 组件与验证：${d.s3b}
- 变量与优化：${d.s3c}
- 缺失与矛盾：${d.missingInfo}

## 证据锚点
${evText}

## 核心结论
${d.s6}

## 局限与复用
- 局限：${d.s7}
- 复用：${d.s8}
`;
  triggerDownload(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${(d.titleZh || 'paper').replace(/[\\/:*?"<>|]/g, '_')}.md`);
  showToast('📄 已导出 Markdown');
}

function copyOnePageText() {
  const d = collectFormData();
  const topEv = (d.evidences || []).slice(0, 2).map((e, i) => `  [${i + 1}] ${e.claim}：${e.evidence} (${e.location})`).join('\n');
  copyToClipboard(`【${d.titleZh}】(${d.journal}, ${d.yearDoi})
• 定位：${d.oneLiner}
• Gap：${d.s2 || d.s1}
• 方法：${d.s3a} | ${d.s3b}
• 结论：${d.s6}
• 硬核证据：
${topEv}
• 局限：${d.s7}
• 复用：${d.s8}`, '📋 一页结论卡已复制');
}

function openBatchImportModal() {
  const input = document.getElementById('batchJsonInput');
  if (input) input.value = '';
  const bm = document.getElementById('batchImportModal');
  const evtT = typeof window.event !== 'undefined' && window.event && window.event.target ? window.event.target : null;
  bm._originEl = evtT && evtT.closest ? evtT.closest('.btn') : null;
  bm.classList.add('open');
  runGenieEffect(bm, bm._originEl, 'open');
  setTimeout(() => input?.focus(), 180);
}
function copyAIPrompt() {
  copyToClipboard(typeof AI_PARSE_PROMPT_TEMPLATE !== 'undefined' ? AI_PARSE_PROMPT_TEMPLATE : '', '📋 跨学科 AI 精读提示词已复制');
}
async function executeBatchImport() {
  const raw = document.getElementById('batchJsonInput')?.value.trim();
  if (!raw) { showToast('⚠️ 请先粘贴 JSON'); return; }
  let parsed;
  try { parsed = JSON.parse(raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()); } catch (e) { showToast('❌ JSON 格式错误'); return; }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  let added = 0, updated = 0;
  list.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    if (!item.evidences) item.evidences = [];
    const mIdx = papers.findIndex((p) => (item.id && p.id === item.id) || (item.titleEn && p.titleEn && p.titleEn.trim().toLowerCase() === item.titleEn.trim().toLowerCase()));
    if (mIdx >= 0) { item.id = papers[mIdx].id; papers[mIdx] = { ...papers[mIdx], ...item }; updated++; }
    else { if (!item.id) item.id = `p_${Date.now()}_${idx}`; papers.unshift(item); added++; }
  });
  await dbSaveAllPapers(papers);
  closeModal('batchImportModal');
  renderAll();
  showToast(`✅ 导入完成：新增 ${added} 篇，更新 ${updated} 篇`);
}

function exportJSON() {
  triggerDownload(new Blob([JSON.stringify(papers, null, 2)], { type: 'application/json;charset=utf-8' }), `Literature_Backup_v1.0.0_${new Date().toISOString().slice(0, 10)}.json`);
  showToast(`⬇ 已备份 ${papers.length} 篇文献`);
}

/* P1-5 修复：导入备份时统一采用字段增量合并语义，与批量导入保持一致 */
function importJSONFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const data = JSON.parse(e.target.result);
      if (!Array.isArray(data)) { showToast('❌ 格式错误'); return; }
      if (!confirm(`检测到 ${data.length} 篇文献，确认合并导入？`)) return;
      data.forEach((item) => {
        if (!item || typeof item !== 'object') return;
        const idx = papers.findIndex((p) => (item.id && p.id === item.id) || (item.titleEn && p.titleEn && p.titleEn.trim().toLowerCase() === item.titleEn.trim().toLowerCase()));
        if (idx >= 0) {
          item.id = papers[idx].id;
          papers[idx] = { ...papers[idx], ...item };
        } else {
          if (!item.id) item.id = `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          papers.push(item);
        }
      });
      await dbSaveAllPapers(papers);
      renderAll();
      showToast('⬆ 恢复成功（已安全合并）');
    } catch (err) { showToast('❌ 读取失败'); }
    event.target.value = '';
  };
  reader.readAsText(file);
}

function formatAuthorsGBT(rawAuthors) {
  const listPart = (rawAuthors || '').split('|')[0].trim();
  if (!listPart) return '佚名';
  const cleaned = listPart.replace(/（通讯）|\(通讯\)|\*|等$/g, '').trim();
  const names = cleaned.split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean);
  if (names.length <= 3) return names.join(', ');
  const isEnglish = /^[A-Za-z\s.-]+$/.test(names[0]);
  return `${names.slice(0, 3).join(', ')}, ${isEnglish ? 'et al' : '等'}`;
}

function getTargetPapersForSynthesis() {
  return papers.filter((p) => selectedIds.has(p.id));
}
function openSynthesisModal() {
  const list = getTargetPapersForSynthesis();
  if (!list.length) {
    showToast('⚠️ 请先勾选至少 1 篇文献，或点击「全选当前」');
    const bar = document.querySelector('.synthesis-bar');
    if (bar) {
      bar.classList.remove('attention-pulse');
      void bar.offsetWidth;
      bar.classList.add('attention-pulse');
    }
    return;
  }
  const badge = document.getElementById('synthesisCountBadge');
  if (badge) badge.textContent = `已基于所选 ${list.length} 篇文献生成（可在下方切换三种输出模式）`;
  const sm = document.getElementById('synthesisModal');
  const evtT = typeof window.event !== 'undefined' && window.event && window.event.target ? window.event.target : null;
  sm._originEl = evtT && evtT.closest ? evtT.closest('.btn') : null;
  sm.classList.add('open');
  generateSynthesis('review');
  runGenieEffect(sm, sm._originEl, 'open');
}
function generateSynthesis(mode) {
  const list = getTargetPapersForSynthesis();
  const out = document.getElementById('synthesisOutput');
  document.querySelectorAll('#synthModeTabs .synth-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.synthMode === mode);
  });
  requestAnimationFrame(() => updateSegmentedGlider('#synthModeTabs'));
  if (!out) return;
  if (!list.length) {
    out.value = '⚠️ 当前未勾选任何文献，请先关闭弹窗勾选文献后再生成。';
    return;
  }
  let text = '';
  if (mode === 'review') {
    text += `【研究现状、核心结论与 Research Gap 综述骨架】（共 ${list.length} 篇｜提示：建议复制后使用「模式C」让 AI 润色为连贯学术段落）

`;
    list.forEach((p, idx) => {
      const year = (p.yearDoi || '').split('|')[0].trim();
      const evSummary = (p.evidences || []).map((e) => `${e.claim}（${e.evidence}，见 ${e.location}）`).join('；');
      const limitText = p.s7 || p.missingInfo;
      text += `[${idx + 1}] ${formatAuthorsGBT(p.authors)}（${year}）围绕“${p.s1 || p.titleZh}”展开研究，采用${p.s3a || '相应研究架构'}。${p.s6 || p.oneLiner}${evSummary ? '关键量化证据表明：' + evSummary + '。' : ''}${limitText ? '然而，该研究仍存在以下边界与局限：' + limitText + '。' : ''}

`;
    });
    text += `--------------------------------------------------------------------
【参考文献列表（GB/T 7714 格式草稿）】
`;
    list.forEach((p, idx) => {
      const parts = (p.yearDoi || '').split('|');
      const title = p.category === 'SCI' && p.titleEn ? p.titleEn : p.titleZh;
      const journalClean = (p.journal || '').replace(/（(?:中科院|JCR|分区|核心|北大|CSCD).*?）/g, '').trim();
      text += `[${idx + 1}] ${formatAuthorsGBT(p.authors)}. ${title}[J]. ${journalClean}, ${(parts[0] || '').trim()}${parts[1] ? ', DOI: ' + parts[1].trim() : ''}.
`;
    });
  } else if (mode === 'method') {
    text += `【研究架构、核心工具参数与复现边界对照表】（共 ${list.length} 篇）

`;
    list.forEach((p, idx) => {
      text += `【文献 ${idx + 1}】${p.titleZh}（${p.journal}）
• 架构：${p.s3a || '—'}
• 组件/验证：${p.s3b || '—'}
• 变量/优化：${p.s3c || '—'}
• ⚠️ 缺失与边界：${p.missingInfo || '—'}
--------------------------------------------------------------------
`;
    });
  } else {
    text += `请你作为资深学术审稿人与论文写作专家，严格基于我下方提供的【已审计文献证据库】，撰写一段逻辑严密的《文献综述》正文（严禁编造任何未出现的数值、年份或结论，用 [1][2] 标注引用）：

`;
    list.forEach((p, idx) => {
      const evStr = (p.evidences || []).map((e) => `[主张:${e.claim} | 数据:${e.evidence} | 定位:${e.location}]`).join('；');
      text += `[${idx + 1}] ${p.titleZh} (${p.titleEn || ''}) | ${p.authors} / ${p.journal} (${p.yearDoi})
    - 方法：${p.s3a}；${p.s3b}
    - 结论：${p.s6}
    - 证据：${evStr || '无'}
    - 局限：${p.s7}

`;
    });
  }
  out.value = text;
}
function copySynthesis() { const v = document.getElementById('synthesisOutput')?.value; if (v) copyToClipboard(v, '📋 综述素材已复制'); }
function downloadWordDoc() {
  const v = document.getElementById('synthesisOutput')?.value;
  if (!v) return;
  const htmlDoc = `<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'><head><meta charset='utf-8'></head><body style="font-family:'SimSun',serif;font-size:12pt;line-height:1.8;">${escapeHtml(v).replace(/\n/g, '<br/>')}</body></html>`;
  triggerDownload(new Blob(['﻿', htmlDoc], { type: 'application/msword;charset=utf-8' }), `文献综述素材_v1.0.0_${new Date().toISOString().slice(0, 10)}.doc`);
  showToast('📄 Word 文档已开始下载');
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function highlightText(text, query) {
  const safe = escapeHtml(text);
  if (!query) return safe;
  try { return safe.replace(new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark>$1</mark>'); } catch (e) { return safe; }
}
function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function copyToClipboard(text, msg) {
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => showToast(msg)).catch(() => fallbackCopy(text, msg));
  else fallbackCopy(text, msg);
}
function fallbackCopy(text, msg) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); showToast(msg); } catch (e) { showToast('❌ 复制失败'); }
  document.body.removeChild(ta);
}
let toastTimer = null;
function showToast(msg) {
  const box = document.getElementById('toastBox');
  if (!box) return;
  box.textContent = msg; box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 2600);
}
