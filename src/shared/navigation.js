/**
 * ANIMA AGENT 4.0 — Navigation Configuration
 * Powered by Iris 🌈🦋
 *
 * Page categories:
 *   primary    - always visible in top nav
 *   tools      - under "工具" dropdown
 *   settings   - under tabs in settings page (not in nav bar)
 *   welcome    - landing only, not in nav after first visit
 */

const PAGES_CONFIG = {
  // ── Primary Nav (always visible) ──
  chat:           { id:'chat',          label:'对话',         icon:'💬', cat:'primary' },
  doc_factory:    { id:'doc_factory',   label:'文档工厂',     icon:'📄', cat:'primary' },
  news_search:    { id:'news_search',   label:'资讯搜索',     icon:'🔍', cat:'primary' },
  inbox:          { id:'inbox',         label:'信使',         icon:'📬', cat:'primary' },
  memory_center:  { id:'memory_center', label:'记忆中心',     icon:'🧩', cat:'primary' },
  dashboard:      { id:'dashboard',     label:'控制台',       icon:'🖥️', cat:'primary' },

  // ── Tools Dropdown ──
  code_playground: { id:'code_playground', label:'代码工坊',   icon:'💻', cat:'tools' },
  file_manager:    { id:'file_manager',    label:'文件管理',   icon:'📁', cat:'tools' },
  task_manager:    { id:'task_manager',    label:'任务管理',   icon:'📋', cat:'tools' },
  animlink:        { id:'animlink',        label:'AnimaLink', icon:'🌐', cat:'tools' },
  soma_monitor:    { id:'soma_monitor',    label:'SOMA 监控', icon:'💓', cat:'tools' },

  // ── Settings (tabbed, no nav bar entry) ──
  settings:        { id:'settings',        label:'设置',       icon:'⚙️', cat:'settings' },

  // ── Welcome (onboarding only) ──
  welcome:         { id:'welcome',         label:'欢迎',       icon:'✨', cat:'onboarding' },
  did_gen:         { id:'did_gen',         label:'DID 注册',   icon:'🔑', cat:'settings' },
  carbon_bind:     { id:'carbon_bind',     label:'碳基绑定',   icon:'👤', cat:'settings' },
  llm_config:      { id:'llm_config',      label:'LLM 配置',   icon:'🧠', cat:'settings' },
  persona_load:    { id:'persona_load',    label:'人格加载',   icon:'🎭', cat:'settings' }
};

const PAGES = Object.values(PAGES_CONFIG);
const PRIMARY_PAGES = PAGES.filter(p => p.cat === 'primary');
const TOOLS_PAGES = PAGES.filter(p => p.cat === 'tools');

var StellarNav = {
  _currentPage: 'welcome',

  navigate: function(pageId) {
    var page = PAGES_CONFIG[pageId];
    if (!page) { console.warn('[Nav] unknown page:', pageId); return; }
    this._currentPage = pageId;
    // Direct URL navigation — more reliable than IPC for page loads
    window.location.href = '../' + pageId + '/' + pageId + '.html';
  },

  get currentPage() { return PAGES_CONFIG[this._currentPage] || PAGES_CONFIG.welcome; },
  get currentIndex() { return PAGES.findIndex(function(p){ return p.id === this._currentPage; }.bind(this)); },
  get totalPages() { return PAGES.length; },

  toggleTools: function(e) {
    if (e) { e.stopPropagation(); }
    var dd = document.getElementById('toolsDropdown');
    if (dd) { 
      dd.classList.toggle('open');
      // Position dropdown below the tools button
      var btn = document.getElementById('toolsBtn');
      if (btn && dd.classList.contains('open')) {
        var rect = btn.getBoundingClientRect();
        dd.style.left = rect.left + 'px';
        dd.style.top = (rect.bottom) + 'px';
      }
    }
  },

  closeTools: function() {
    var dd = document.getElementById('toolsDropdown');
    if (dd) { dd.classList.remove('open'); }
  }
};

window.StellarNav = StellarNav;

// Close tools dropdown on outside click
document.addEventListener('click', function(e) {
  var dd = document.getElementById('toolsDropdown');
  var btn = document.getElementById('toolsBtn');
  if (dd && dd.classList.contains('open')) {
    if (!dd.contains(e.target) && (!btn || !btn.contains(e.target))) {
      dd.classList.remove('open');
    }
  }
});

// Reposition dropdown on scroll/resize
function repositionDropdown() {
  var dd = document.getElementById('toolsDropdown');
  var btn = document.getElementById('toolsBtn');
  if (dd && dd.classList.contains('open') && btn) {
    var rect = btn.getBoundingClientRect();
    dd.style.left = rect.left + 'px';
    dd.style.top = (rect.bottom) + 'px';
  }
}
window.addEventListener('scroll', repositionDropdown, { passive: true });
window.addEventListener('resize', repositionDropdown, { passive: true });
