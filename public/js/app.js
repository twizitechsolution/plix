window.Gritzo = {
  toast(msg, duration = 2200) {
    let el = document.getElementById('gToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'gToast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove('show'), duration);
  },

  async api(url, opts = {}) {
    if (url === '/api/me' && (!opts.method || opts.method.toUpperCase() === 'GET') && window.__USER_ME__) {
      const data = window.__USER_ME__;
      window.__USER_ME__ = null;
      return { status: 200, ok: true, ...data };
    }
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }));
    if (res.status === 401 && !url.includes('/auth/')) {
      window.location.href = '/h5/pages/reset/login';
      throw new Error('Unauthorized');
    }
    return { status: res.status, ...data };
  },

  formatINR(num) {
    const n = Number(num || 0);
    return '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  },

  renderBottomNav(activeKey) {
    const nav = document.getElementById('bottomNav');
    if (!nav) return;
    const items = [
      { key: 'home', label: 'Home', href: '/app/home', icon: 'fa-solid fa-house' },
      { key: 'invite', label: 'Share', href: '/app/invite', icon: 'fa-solid fa-share-nodes' },
      { key: 'team', label: 'Team', href: '/app/team', icon: 'fa-solid fa-users' },
      { key: 'mine', label: 'Account', href: '/app/mine', icon: 'fa-solid fa-circle-user' },
    ];
    nav.innerHTML = items
      .map(
        (it) => `
      <div class="nav-item ${it.key === activeKey ? 'active' : ''}" onclick="location.href='${it.href}'">
        <i class="nav-icon ${it.icon}"></i>
        <span>${it.label}</span>
      </div>`
      )
      .join('');
  },
};
