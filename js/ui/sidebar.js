/**
 * DuoSpace UI - Sidebar Controller
 */
const SidebarManager = {
  isOpen: false,
  DESKTOP_BREAKPOINT: 1024,
  LOCK_THRESHOLD: 10,
  AXIS_RATIO: 1.33,
  OPEN_CLOSE_RATIO: 0.3,
  FLICK_VELOCITY: 0.35,
  FLICK_MIN_DISTANCE: 24,
  FAST_SWIPE_MIN_DISTANCE: 50,
  VELOCITY_STALE_MS: 80,
  DEFAULT_SIDEBAR_WIDTH: 256,
  BLOCKING_OVERLAY_IDS: [
    'loginOverlay',
    'addModal',
    'catHistoryModal',
    'bikePartsModal',
    'sellAssetModal',
    'eventModal',
    'noteModal',
    'noteUnsavedModal',
    'appDialogModal'
  ],
  _initialized: false,
  _swipe: null,
  _suppressClickUntil: 0,

  init() {
    if (this._initialized || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return;
    }
    this._initialized = true;

    document.addEventListener('touchstart', (e) => this._onTouchStart(e), { passive: true });
    document.addEventListener('touchmove', (e) => this._onTouchMove(e), { passive: false });
    document.addEventListener('touchend', (e) => this._onTouchEnd(e), { passive: true });
    document.addEventListener('touchcancel', () => this._cancelSwipe(), { passive: true });
    document.addEventListener('click', (e) => {
      if (Date.now() < this._suppressClickUntil) {
        this._suppressClickUntil = 0;
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        if (typeof e.preventDefault === 'function') e.preventDefault();
      }
    }, true);

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => {
        if (!this._isMobileViewport()) {
          this._cancelSwipe();
          if (this.isOpen) {
            this.close();
          }
        }
      });
    }
  },

  _isMobileViewport() {
    return !(typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth >= this.DESKTOP_BREAKPOINT);
  },

  _syncAriaExpanded(expanded) {
    const btn = typeof document !== 'undefined' ? document.getElementById('sidebarToggleBtn') : null;
    if (btn && typeof btn.setAttribute === 'function') {
      btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
  },

  _resetDragStyles() {
    const sidebar = typeof document !== 'undefined' ? document.getElementById('sidebar') : null;
    const overlay = typeof document !== 'undefined' ? document.getElementById('sidebarOverlay') : null;
    if (sidebar && sidebar.style) {
      sidebar.style.transform = '';
      sidebar.style.transition = '';
      sidebar.style.willChange = '';
    }
    if (overlay && overlay.style) {
      overlay.style.opacity = '';
      overlay.style.transition = '';
    }
  },

  _hasBlockingOverlay() {
    if (typeof document === 'undefined') return false;
    return this.BLOCKING_OVERLAY_IDS.some((id) => {
      const el = document.getElementById(id);
      if (!el) return false;
      if (el.style && el.style.display === 'none') return false;
      if (el.classList && el.classList.contains('hidden')) return false;
      if (el.classList && el.classList.contains('opacity-0') && el.classList.contains('pointer-events-none')) return false;
      return true;
    });
  },

  _isExcludedTarget(target) {
    if (typeof window !== 'undefined' && window.app && window.app.notes && window.app.notes._draggedNoteId) {
      return true;
    }
    if (!target) return false;

    if (typeof target.closest === 'function') {
      if (target.closest('input, textarea, select, [contenteditable="true"], canvas, .touch-none, [data-no-sidebar-swipe]')) {
        return true;
      }
    }

    const excludedTags = ['INPUT', 'TEXTAREA', 'SELECT', 'CANVAS'];
    let el = target;
    while (el && el !== document.body && el !== document.documentElement) {
      const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
      if (excludedTags.includes(tag)) {
        return true;
      }
      if (el.classList && el.classList.contains('touch-none')) {
        return true;
      }
      const attrs = el.attributes;
      if (attrs) {
        const hasNoSwipe = typeof el.getAttribute === 'function'
          ? el.getAttribute('data-no-sidebar-swipe') !== null && el.getAttribute('data-no-sidebar-swipe') !== undefined
          : false;
        const isEditable = typeof el.getAttribute === 'function'
          ? el.getAttribute('contenteditable') === 'true'
          : false;
        if (hasNoSwipe || isEditable) {
          return true;
        }
      }
      const scrollWidth = typeof el.scrollWidth === 'number' ? el.scrollWidth : 0;
      const clientWidth = typeof el.clientWidth === 'number' ? el.clientWidth : 0;
      if (scrollWidth > clientWidth + 1) {
        const computedOverflowX = (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function')
          ? window.getComputedStyle(el)?.overflowX
          : '';
        const isScrollableX = computedOverflowX === 'auto'
          || computedOverflowX === 'scroll'
          || Boolean(el.classList && (el.classList.contains('overflow-x-auto') || el.classList.contains('overflow-x-scroll')));
        if (isScrollableX) {
          return true;
        }
      }
      el = el.parentElement;
    }

    return false;
  },

  _getEventTime(e) {
    return (typeof e?.timeStamp === 'number' && e.timeStamp > 0) ? e.timeStamp : Date.now();
  },

  _applyDragPosition(swipe, dx) {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    const width = swipe.sidebarWidth || this.DEFAULT_SIDEBAR_WIDTH;

    if (swipe.mode === 'open') {
      const clamped = Math.max(0, Math.min(width, dx));
      if (sidebar && sidebar.style) {
        sidebar.style.transform = `translate3d(${-width + clamped}px, 0, 0)`;
      }
      if (overlay && overlay.style) {
        overlay.style.opacity = String(clamped / width);
      }
    } else {
      const clamped = Math.max(-width, Math.min(0, dx));
      if (sidebar && sidebar.style) {
        sidebar.style.transform = `translate3d(${clamped}px, 0, 0)`;
      }
      if (overlay && overlay.style) {
        overlay.style.opacity = String(1 + clamped / width);
      }
    }
  },

  _onTouchStart(e) {
    this._suppressClickUntil = 0;

    if (!this._isMobileViewport()) return;
    if (!e || !e.touches || e.touches.length !== 1) {
      if (this._swipe && this._swipe.dragging) {
        this._cancelSwipe();
      }
      return;
    }
    if (this._hasBlockingOverlay()) return;

    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    if (!sidebar || !overlay) return;

    const mode = this.isOpen ? 'close' : 'open';
    if (mode === 'open' && this._isExcludedTarget(e.target)) return;

    const touch = e.touches[0];
    const startTime = this._getEventTime(e);
    this._swipe = {
      mode,
      startX: touch.clientX,
      startY: touch.clientY,
      startTime,
      prevX: touch.clientX,
      prevTime: startTime,
      lastX: touch.clientX,
      lastTime: startTime,
      sidebarWidth: sidebar.offsetWidth || this.DEFAULT_SIDEBAR_WIDTH,
      dragging: false,
      rejected: false
    };
  },

  _onTouchMove(e) {
    const swipe = this._swipe;
    if (!swipe || swipe.rejected) return;

    if (!e || !e.touches || e.touches.length !== 1) {
      this._cancelSwipe();
      return;
    }

    const touch = e.touches[0];
    const dx = touch.clientX - swipe.startX;
    const dy = touch.clientY - swipe.startY;
    const now = this._getEventTime(e);

    if (!swipe.dragging) {
      if (Math.hypot(dx, dy) < this.LOCK_THRESHOLD) return;
      if (Math.abs(dx) <= Math.abs(dy) * this.AXIS_RATIO) {
        swipe.rejected = true;
        return;
      }
      if ((swipe.mode === 'open' && dx <= 0) || (swipe.mode === 'close' && dx >= 0)) {
        swipe.rejected = true;
        return;
      }

      swipe.dragging = true;
      const sidebar = document.getElementById('sidebar');
      const overlay = document.getElementById('sidebarOverlay');
      if (sidebar && sidebar.style) {
        sidebar.style.transition = 'none';
        sidebar.style.willChange = 'transform';
      }
      if (overlay && overlay.style) {
        overlay.style.transition = 'none';
      }
    }

    if (now !== swipe.lastTime || touch.clientX !== swipe.lastX) {
      swipe.prevX = swipe.lastX;
      swipe.prevTime = swipe.lastTime;
      swipe.lastX = touch.clientX;
      swipe.lastTime = now;
    }

    if (e.cancelable && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
    this._applyDragPosition(swipe, dx);
  },

  _onTouchEnd(e) {
    const swipe = this._swipe;
    this._swipe = null;
    if (!swipe || swipe.rejected) return;

    const touch = e && e.changedTouches && e.changedTouches[0];
    const endX = touch ? touch.clientX : swipe.lastX;
    const endY = touch ? touch.clientY : swipe.startY;
    const dx = endX - swipe.startX;
    const dy = endY - swipe.startY;
    const endTime = this._getEventTime(e);

    if (!swipe.dragging) {
      if (Math.abs(dx) >= this.FAST_SWIPE_MIN_DISTANCE && Math.abs(dx) > Math.abs(dy) * this.AXIS_RATIO) {
        if (swipe.mode === 'open' && dx > 0) {
          this._suppressClickUntil = Date.now() + 250;
          this.open();
        } else if (swipe.mode === 'close' && dx < 0) {
          this._suppressClickUntil = Date.now() + 250;
          this.close();
        }
      }
      return;
    }

    let vx = 0;
    if (endTime - swipe.lastTime > this.VELOCITY_STALE_MS) {
      vx = 0;
    } else if (swipe.lastTime - swipe.prevTime > 0) {
      vx = (swipe.lastX - swipe.prevX) / (swipe.lastTime - swipe.prevTime);
    } else if (endTime - swipe.startTime > 0) {
      vx = dx / (endTime - swipe.startTime);
    } else {
      vx = 0;
    }

    const distanceThreshold = swipe.sidebarWidth * this.OPEN_CLOSE_RATIO;
    this._suppressClickUntil = Date.now() + 250;
    this._resetDragStyles();

    if (swipe.mode === 'open') {
      const shouldOpen = (vx >= this.FLICK_VELOCITY && dx >= this.FLICK_MIN_DISTANCE)
        || (vx > -this.FLICK_VELOCITY && dx >= distanceThreshold);
      if (shouldOpen) {
        this.open();
      } else {
        this.close();
      }
    } else {
      const shouldClose = (vx <= -this.FLICK_VELOCITY && -dx >= this.FLICK_MIN_DISTANCE)
        || (vx < this.FLICK_VELOCITY && -dx >= distanceThreshold);
      if (shouldClose) {
        this.close();
      } else {
        this.open();
      }
    }
  },

  _cancelSwipe() {
    const wasDragging = Boolean(this._swipe && this._swipe.dragging);
    this._swipe = null;
    if (wasDragging) {
      this._resetDragStyles();
      if (this.isOpen) {
        this.open();
      } else {
        this.close();
      }
    }
  },

  toggle() {
    if (!this._isMobileViewport()) return;
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  },

  open() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    if (!sidebar || !overlay) return;

    this._resetDragStyles();
    sidebar.classList.remove('-translate-x-full');
    overlay.classList.remove('opacity-0', 'pointer-events-none');
    this._syncAriaExpanded(true);
    if (!this.isOpen) {
      this.isOpen = true;
      if (typeof Utils !== 'undefined' && Utils.lockScroll) {
        Utils.lockScroll();
      }
    }
  },

  close() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    this._resetDragStyles();
    if (sidebar) sidebar.classList.add('-translate-x-full');
    if (overlay) overlay.classList.add('opacity-0', 'pointer-events-none');
    this._syncAriaExpanded(false);
    if (this.isOpen) {
      this.isOpen = false;
      if (typeof Utils !== 'undefined' && Utils.unlockScroll) {
        Utils.unlockScroll();
      }
    }
  }
};

function toggleSidebar() {
  SidebarManager.toggle();
}
