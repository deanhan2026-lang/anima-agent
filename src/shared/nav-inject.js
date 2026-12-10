/**
 * ANIMA AGENT 4.0 — Nav Injector
 * Renders navigation bar from PAGES_CONFIG.
 * Include AFTER navigation.js and theme.js in each page.
 *
 * ⚠️ FULL ERROR TOLERANCE: never block page rendering.
 */

(function() {
  'use strict';

  // Safety: always show the page, regardless of what happens next
  try { document.body.style.opacity = '1'; } catch(_) {}

  try {
    var container = document.getElementById('nav-container');
    if (!container) {
      console.warn('[Nav] #nav-container not found');
      return;
    }

    var current = (window.StellarNav && StellarNav._currentPage) || '';

    function isActive(id) {
      return id === current ? ' class="active"' : '';
    }

    function pageLink(p) {
      if (!p || !p.id) return '';
      return '<a' + isActive(p.id) + ' onclick="StellarNav.navigate(\'' + p.id + '\')">' +
             (p.icon || '') + ' ' + (p.label || '') + '</a>';
    }

    // Safe access to PAGES_CONFIG globals (fallback to empty array if undefined)
    var primaryPages = (typeof PRIMARY_PAGES !== 'undefined' && Array.isArray(PRIMARY_PAGES)) ? PRIMARY_PAGES : [];
    var toolsPages = (typeof TOOLS_PAGES !== 'undefined' && Array.isArray(TOOLS_PAGES)) ? TOOLS_PAGES : [];

    var primaryHtml = '';
    for (var i = 0; i < primaryPages.length; i++) {
      primaryHtml += pageLink(primaryPages[i]);
      if (i < primaryPages.length - 1) primaryHtml += '\n          ';
    }

    var toolsHtml = '';
    for (var j = 0; j < toolsPages.length; j++) {
      var p = toolsPages[j];
      if (p && p.id) {
        toolsHtml += '<a onclick="StellarNav.navigate(\'' + p.id + '\')">' +
                     (p.icon || '') + ' ' + (p.label || '') + '</a>';
      }
    }

    container.innerHTML =
      '<nav class="nav" id="mainNav">' +
        '<div class="nav-logo" onclick="StellarNav.navigate(\'dashboard\')" style="cursor:pointer;">' +
          '<span class="logo-icon">✨</span>' +
          '<span>ANIMA AGENT</span>' +
        '</div>' +
        '<div class="nav-links">' +
          primaryHtml +
          '<a class="nav-dropdown-btn" id="toolsBtn" onclick="StellarNav.toggleTools(event)">▼ 工具</a>' +
          '<a' + isActive('settings') + ' onclick="StellarNav.navigate(\'settings\')" class="nav-settings-btn">⚙️</a>' +
        '</div>' +
        '<div class="nav-dropdown" id="toolsDropdown">' + toolsHtml + '</div>' +
        '<div class="nav-status">' +
          '<span class="dot live" id="statusDot"></span>' +
          '<span id="statusText">在线</span>' +
        '</div>' +
      '</nav>';

    console.log('[Nav] Rendered successfully, page:', current);
  } catch (err) {
    console.error('[Nav] Render error:', err.message);
    // Render a minimal fallback nav
    try {
      var c = document.getElementById('nav-container');
      if (c) {
        c.innerHTML = '<div style="height:56px;display:flex;align-items:center;padding:0 20px;background:#111827;border-bottom:1px solid #1f2d45;">' +
          '<span style="color:#00d4aa;font-weight:700;font-size:1.1rem;">✨ ANIMA AGENT</span>' +
          '<span style="margin-left:auto;color:#6b7c99;font-size:0.8rem;">nav error</span></div>';
      }
    } catch(_) {}
  }
})();
