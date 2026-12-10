(function () {
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatInr(amount) {
    const num = Number(amount) || 0;
    return '₹' + num.toLocaleString('en-IN');
  }

  function ensureToastContainer() {
    let container = document.getElementById('ewaste-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'ewaste-toast-container';
      container.style.cssText =
        'position:fixed;bottom:20px;right:20px;left:auto;z-index:99999;display:flex;flex-direction:column;gap:10px;max-width:360px;';
      document.body.appendChild(container);
    }
    return container;
  }

  function toast(message, type = 'success') {
    const container = ensureToastContainer();
    const el = document.createElement('div');
    const colors = {
      success: '#1b5e20',
      error: '#b71c1c',
      info: '#0d47a1',
      warning: '#e65100',
    };
    const bg = colors[type] || colors.success;
    const icon =
      type === 'error'
        ? 'fa-exclamation-circle'
        : type === 'info'
          ? 'fa-info-circle'
          : type === 'warning'
            ? 'fa-exclamation-triangle'
            : 'fa-check-circle';

    el.style.cssText = `background:${bg};color:#fff;padding:12px 18px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,0.22);display:flex;align-items:center;gap:10px;font-size:0.95rem;font-weight:500;opacity:0;transform:translateY(12px);transition:all 0.25s ease;`;
    el.innerHTML = `<i class="fas ${icon}"></i><span>${escapeHtml(message)}</span>`;
    container.appendChild(el);
    requestAnimationFrame(() => {
      el.style.opacity = '1';
      el.style.transform = 'translateY(0)';
    });
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(12px)';
      setTimeout(() => el.remove(), 260);
    }, 3500);
  }

  async function apiFetch(url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      ...options,
    };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string') {
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, opts);
    let data = {};
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      data = await res.json();
    } else {
      data = { text: await res.text() };
    }
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function getCurrentUser() {
    try {
      const data = await apiFetch('/api/auth/me');
      return data.user || null;
    } catch {
      return null;
    }
  }

  async function requireAuth() {
    const user = await getCurrentUser();
    if (!user) {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.href = `login.html?next=${next}`;
      return null;
    }
    return user;
  }

  async function logout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    toast('Logged out successfully', 'info');
    setTimeout(() => {
      window.location.href = 'login.html';
    }, 400);
  }

  function bindLogoutLinks() {
    document.querySelectorAll('a[href="#logout"], .logout-trigger').forEach((el) => {
      if (el.dataset.logoutBound) return;
      el.dataset.logoutBound = '1';
      el.addEventListener('click', (e) => {
        e.preventDefault();
        logout();
      });
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('ewasteTheme', theme);
    document.querySelectorAll('.theme-toggle-btn i').forEach((icon) => {
      icon.className = theme === 'dark' ? 'fas fa-sun' : 'fas fa-moon';
    });
  }

  function initResponsiveNav() {
    const savedTheme = localStorage.getItem('ewasteTheme') || 'light';
    applyTheme(savedTheme);

    const headerNav = document.querySelector('header nav') || document.querySelector('.topbar');
    if (!headerNav) return;

    const menuList = headerNav.querySelector('.nav-links, .topbar-links');
    if (!menuList) return;

    // Highlight active link
    const currentFile = (window.location.pathname.split('/').pop() || 'index.html').toLowerCase();
    menuList.querySelectorAll('a').forEach((a) => {
      const href = (a.getAttribute('href') || '').split('#')[0].toLowerCase();
      if (href && href === currentFile) {
        a.classList.add('active-link');
      }
    });

    // Inject unified controls (theme toggle + hamburger toggle) if not already added
    let controls = headerNav.querySelector('.nav-controls');
    if (!controls) {
      controls = document.createElement('div');
      controls.className = 'nav-controls';

      const themeBtn = document.createElement('button');
      themeBtn.type = 'button';
      themeBtn.className = 'theme-toggle-btn';
      themeBtn.setAttribute('aria-label', 'Toggle dark mode');
      themeBtn.title = 'Toggle Dark / Light Mode';
      themeBtn.innerHTML = `<i class="fas ${savedTheme === 'dark' ? 'fa-sun' : 'fa-moon'}"></i>`;
      themeBtn.addEventListener('click', () => {
        const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        applyTheme(next);
      });

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'nav-toggle';
      toggleBtn.setAttribute('aria-label', 'Toggle navigation menu');
      toggleBtn.setAttribute('aria-expanded', 'false');
      toggleBtn.innerHTML = '<i class="fas fa-bars"></i>';

      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = menuList.classList.toggle('open');
        toggleBtn.setAttribute('aria-expanded', String(isOpen));
        toggleBtn.innerHTML = isOpen ? '<i class="fas fa-times"></i>' : '<i class="fas fa-bars"></i>';
      });

      controls.appendChild(themeBtn);
      controls.appendChild(toggleBtn);
      headerNav.insertBefore(controls, menuList);

      // Close menu on link click or outside click or Escape
      menuList.addEventListener('click', (e) => {
        if (e.target.closest('a') && window.innerWidth <= 860) {
          menuList.classList.remove('open');
          toggleBtn.setAttribute('aria-expanded', 'false');
          toggleBtn.innerHTML = '<i class="fas fa-bars"></i>';
        }
      });

      document.addEventListener('click', (e) => {
        if (window.innerWidth <= 860 && menuList.classList.contains('open') && !headerNav.contains(e.target)) {
          menuList.classList.remove('open');
          toggleBtn.setAttribute('aria-expanded', 'false');
          toggleBtn.innerHTML = '<i class="fas fa-bars"></i>';
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && menuList.classList.contains('open')) {
          menuList.classList.remove('open');
          toggleBtn.setAttribute('aria-expanded', 'false');
          toggleBtn.innerHTML = '<i class="fas fa-bars"></i>';
        }
      });
    }
  }

  async function syncNavUser(navSelector = 'header nav .nav-links, .topbar .topbar-links') {
    bindLogoutLinks();
    const user = await getCurrentUser();
    const navList = document.querySelector(navSelector);
    if (!navList) return user;

    navList.querySelectorAll('.dynamic-nav-item').forEach((n) => n.remove());

    if (user) {
      const isUl = navList.tagName === 'UL';
      const walletEl = document.createElement(isUl ? 'li' : 'span');
      walletEl.className = 'dynamic-nav-item';
      walletEl.innerHTML = `<a href="payment.html" title="E-Waste Wallet" style="background:rgba(255,255,255,0.18);padding:6px 12px;border-radius:20px;font-weight:700;"><i class="fas fa-wallet"></i> ${formatInr(user.wallet_balance)}</a>`;
      navList.appendChild(walletEl);

      if (user.role === 'admin') {
        const adminEl = document.createElement(isUl ? 'li' : 'span');
        adminEl.className = 'dynamic-nav-item';
        adminEl.innerHTML = `<a href="admin.html" style="background:#ff9800;color:#fff;padding:6px 12px;border-radius:20px;font-weight:700;"><i class="fas fa-shield-alt"></i> Admin</a>`;
        navList.appendChild(adminEl);
      }
    }
    return user;
  }

  document.addEventListener('DOMContentLoaded', () => {
    initResponsiveNav();
    bindLogoutLinks();
  });

  window.ewasteApp = {
    escapeHtml,
    formatInr,
    toast,
    apiFetch,
    getCurrentUser,
    requireAuth,
    logout,
    bindLogoutLinks,
    initResponsiveNav,
    syncNavUser,
    applyTheme,
  };
})();
