/**
 * DuoSpace - PWA Web Push Notifications Module
 * Đăng ký Service Worker & PushManager, lưu subscription lên Cloudflare D1
 * để nhận thông báo To-Do tới hạn lúc 08:00 sáng mỗi ngày.
 */
class PushNotificationsModule {
  constructor(app) {
    this.app = app;
    this.registration = null;
    this.subscription = null;
    this._busy = false;
  }

  get apiUrl() {
    return (typeof CONFIG !== 'undefined' && CONFIG.D1_API_URL) ? CONFIG.D1_API_URL.replace(/\/$/, '') : '';
  }

  isSupported() {
    return (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    );
  }

  isIosBrowserNotStandalone() {
    if (typeof navigator === 'undefined') return false;
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;
    return isIos && !isStandalone;
  }

  urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i++) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  async init() {
    if (!this.isSupported()) {
      this.refreshUI();
      return;
    }
    try {
      this.registration = await navigator.serviceWorker.register('./sw.js');
      this.subscription = await this.registration.pushManager.getSubscription();
    } catch (err) {
      console.warn('[Push] Service worker register failed:', err);
    }
    this.refreshUI();
  }

  async enablePush() {
    if (this._busy) return;
    if (this.isIosBrowserNotStandalone()) {
      Utils.notify('Trên iPhone, hãy mở DuoSpace từ biểu tượng ngoài Màn hình chính để bật thông báo!', 'error');
      return;
    }
    if (!this.isSupported()) {
      Utils.notify('Trình duyệt hiện tại không hỗ trợ Web Push Notification.', 'error');
      return;
    }

    const idToken = await window.authManager?.getIdToken();
    if (!idToken) {
      Utils.notify('Vui lòng đăng nhập trước khi bật thông báo.', 'error');
      return;
    }

    this._busy = true;
    this.refreshUI();
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        Utils.notify('Bạn đã từ chối quyền thông báo. Hãy bật lại trong Cài đặt trình duyệt/điện thoại.', 'error');
        return;
      }

      if (!this.registration) {
        this.registration = await navigator.serviceWorker.register('./sw.js');
      }
      await navigator.serviceWorker.ready;

      const keyRes = await fetch(`${this.apiUrl}/api/push/vapid-public-key`);
      if (!keyRes.ok) throw new Error('Không lấy được VAPID public key từ server');
      const keyData = await keyRes.json();
      if (!keyData.publicKey) throw new Error('Server chưa cấu hình VAPID public key');

      const existing = await this.registration.pushManager.getSubscription();
      const sub = existing || await this.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: this.urlBase64ToUint8Array(keyData.publicKey)
      });

      const subRes = await fetch(`${this.apiUrl}/api/push/subscribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`
        },
        body: JSON.stringify({ subscription: sub.toJSON() })
      });
      if (!subRes.ok) throw new Error(`HTTP ${subRes.status}`);

      this.subscription = sub;
      Utils.notify('Đã bật thông báo nhắc việc To-Do (08:00 sáng mỗi ngày)!', 'success');
    } catch (err) {
      console.error('[Push] Enable failed:', err);
      Utils.notify(`Không thể bật thông báo: ${err.message || err}`, 'error');
    } finally {
      this._busy = false;
      this.refreshUI();
    }
  }

  async disablePush() {
    if (this._busy) return;
    this._busy = true;
    this.refreshUI();
    try {
      const sub = this.subscription || (this.registration && await this.registration.pushManager.getSubscription());
      if (sub) {
        const endpoint = sub.endpoint;
        await sub.unsubscribe().catch(() => {});
        const idToken = await window.authManager?.getIdToken();
        if (idToken && this.apiUrl) {
          await fetch(`${this.apiUrl}/api/push/unsubscribe`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${idToken}`
            },
            body: JSON.stringify({ endpoint })
          }).catch(() => {});
        }
      }
      this.subscription = null;
      Utils.notify('Đã tắt thông báo trên thiết bị này.', 'success');
    } catch (err) {
      console.error('[Push] Disable failed:', err);
      Utils.notify('Không thể tắt thông báo lúc này.', 'error');
    } finally {
      this._busy = false;
      this.refreshUI();
    }
  }

  async sendTestPush() {
    if (this._busy) return;
    const idToken = await window.authManager?.getIdToken();
    if (!idToken) {
      Utils.notify('Vui lòng đăng nhập để gửi thử thông báo.', 'error');
      return;
    }
    this._busy = true;
    this.refreshUI();
    try {
      const res = await fetch(`${this.apiUrl}/api/push/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`
        },
        body: JSON.stringify({ endpoint: this.subscription?.endpoint || null })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        Utils.notify('Đã gửi thông báo thử! Kiểm tra thanh thông báo của máy nhé.', 'success');
      } else {
        Utils.notify(data.error || 'Gửi thông báo thử thất bại.', 'error');
      }
    } catch (err) {
      Utils.notify('Lỗi kết nối khi gửi thông báo thử.', 'error');
    } finally {
      this._busy = false;
      this.refreshUI();
    }
  }

  refreshUI() {
    const statusEl = document.getElementById('pushStatusBadge');
    const descEl = document.getElementById('pushStatusDesc');
    const toggleBtn = document.getElementById('pushToggleBtn');
    const testBtn = document.getElementById('pushTestBtn');
    if (!statusEl || !toggleBtn) return;

    if (this.isIosBrowserNotStandalone()) {
      statusEl.textContent = 'Cần mở từ Màn hình chính';
      statusEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300';
      if (descEl) descEl.textContent = 'Trên iPhone, hãy mở DuoSpace từ biểu tượng đã thêm ngoài Màn hình chính (PWA) để bật thông báo.';
      toggleBtn.disabled = true;
      toggleBtn.textContent = 'Mở từ Màn hình chính';
      if (testBtn) testBtn.classList.add('hidden');
      return;
    }

    if (!this.isSupported()) {
      statusEl.textContent = 'Không hỗ trợ';
      statusEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-slate-700 text-gray-500';
      toggleBtn.disabled = true;
      toggleBtn.textContent = 'Trình duyệt không hỗ trợ';
      if (testBtn) testBtn.classList.add('hidden');
      return;
    }

    const isEnabled = Boolean(this.subscription && Notification.permission === 'granted');
    toggleBtn.disabled = this._busy;
    if (testBtn) testBtn.disabled = this._busy;

    if (isEnabled) {
      statusEl.textContent = 'Đã bật';
      statusEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300';
      if (descEl) descEl.textContent = 'Tự động nhắc các việc To-Do quá hạn / đến hạn lúc 08:00 sáng mỗi ngày.';
      toggleBtn.innerHTML = '<i class="fa-regular fa-bell-slash mr-1.5"></i>Tắt thông báo';
      toggleBtn.className = 'flex-1 py-2 bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 rounded-xl text-xs font-semibold transition-colors';
      toggleBtn.onclick = () => this.disablePush();
      if (testBtn) testBtn.classList.remove('hidden');
    } else {
      statusEl.textContent = 'Chưa bật';
      statusEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-400';
      if (descEl) descEl.textContent = 'Nhận thông báo đẩy trực tiếp trên điện thoại / máy tính lúc 08:00 sáng khi có việc To-Do tới hạn.';
      toggleBtn.innerHTML = '<i class="fa-regular fa-bell mr-1.5"></i>Bật thông báo';
      toggleBtn.className = 'flex-1 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-colors';
      toggleBtn.onclick = () => this.enablePush();
      if (testBtn) testBtn.classList.add('hidden');
    }
  }
}
