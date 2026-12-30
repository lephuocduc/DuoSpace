const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createMockElement, createSandbox, loadScripts } = require('./helpers/loadScript');

const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function setupSidebar({ innerWidth = 390, extraElements = {}, computedStyles = new Map() } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();

  const sidebar = createMockElement('sidebar', {
    classes: ['-translate-x-full'],
    offsetWidth: 256
  });
  const sidebarOverlay = createMockElement('sidebarOverlay', {
    classes: ['opacity-0', 'pointer-events-none']
  });
  const sidebarToggleBtn = createMockElement('sidebarToggleBtn', {
    tagName: 'BUTTON',
    attributes: { 'aria-controls': 'sidebar', 'aria-expanded': 'false' }
  });
  const mainScrollContainer = createMockElement('mainScrollContainer');

  const elements = {
    sidebar,
    sidebarOverlay,
    sidebarToggleBtn,
    mainScrollContainer,
    ...extraElements
  };

  const ctx = createSandbox({
    elements,
    globals: {
      innerWidth,
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      getComputedStyle(el) {
        return computedStyles.get(el) || { overflowX: 'visible' };
      }
    }
  });

  ctx.document.addEventListener = (type, fn, opts) => {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push({ fn, capture: Boolean(opts === true || opts?.capture) });
  };

  ctx.document.documentElement = createMockElement('html', { tagName: 'HTML' });
  ctx.document.body = createMockElement('body', { tagName: 'BODY' });

  loadScripts(ctx, ['js/utils.js', 'js/ui/sidebar.js']);
  ctx.SidebarManager.init();

  function emitDoc(type, event = {}) {
    const list = docListeners.get(type) || [];
    for (const entry of list) {
      entry.fn(event);
    }
  }

  function emitWin(type, event = {}) {
    const list = winListeners.get(type) || [];
    for (const fn of list) {
      fn(event);
    }
  }

  function makeTouchEvent(touches, { changedTouches, target, timeStamp = 1000, cancelable = true } = {}) {
    let prevented = false;
    return {
      touches,
      changedTouches: changedTouches || touches,
      target: target || createMockElement('content', { tagName: 'DIV' }),
      timeStamp,
      cancelable,
      preventDefault() { prevented = true; },
      stopPropagation() { this._stopped = true; },
      get _prevented() { return prevented; }
    };
  }

  return { ctx, sidebar, sidebarOverlay, sidebarToggleBtn, elements, emitDoc, emitWin, makeTouchEvent };
}

test('swipe right opens closed sidebar with live drag tracking, locks scroll once, and updates aria-expanded', () => {
  const { ctx, sidebar, sidebarOverlay, sidebarToggleBtn, emitDoc, makeTouchEvent } = setupSidebar();

  emitDoc('touchstart', makeTouchEvent([{ clientX: 20, clientY: 200 }], { timeStamp: 1000 }));
  const move1 = makeTouchEvent([{ clientX: 148, clientY: 204 }], { timeStamp: 1080 });
  emitDoc('touchmove', move1);

  assert.equal(move1._prevented, true);
  assert.equal(sidebar.style.transition, 'none');
  assert.equal(sidebar.style.willChange, 'transform');
  assert.equal(sidebar.style.transform, 'translate3d(-128px, 0, 0)');
  assert.equal(sidebarOverlay.style.transition, 'none');
  assert.equal(sidebarOverlay.style.opacity, '0.5');

  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 148, clientY: 204 }],
    timeStamp: 1120
  }));

  assert.equal(ctx.SidebarManager.isOpen, true);
  assert.equal(sidebar.classList.contains('-translate-x-full'), false);
  assert.equal(sidebarOverlay.classList.contains('opacity-0'), false);
  assert.equal(sidebarOverlay.classList.contains('pointer-events-none'), false);
  assert.equal(sidebar.style.transform, '');
  assert.equal(sidebar.style.transition, '');
  assert.equal(sidebar.style.willChange, '');
  assert.equal(sidebarOverlay.style.opacity, '');
  assert.equal(sidebarOverlay.style.transition, '');
  assert.equal(ctx.Utils.lockCount, 1);
  assert.equal(sidebarToggleBtn.getAttribute('aria-expanded'), 'true');
});

test('swipe left closes open sidebar from both sidebar and overlay and balances scroll lock', () => {
  for (const targetId of ['sidebar', 'sidebarOverlay']) {
    const { ctx, sidebar, sidebarOverlay, sidebarToggleBtn, emitDoc, makeTouchEvent } = setupSidebar();
    ctx.SidebarManager.open();
    assert.equal(ctx.SidebarManager.isOpen, true);
    assert.equal(ctx.Utils.lockCount, 1);

    const target = targetId === 'sidebar' ? sidebar : sidebarOverlay;
    emitDoc('touchstart', makeTouchEvent([{ clientX: 200, clientY: 220 }], { target, timeStamp: 2000 }));
    const move = makeTouchEvent([{ clientX: 100, clientY: 225 }], { target, timeStamp: 2100 });
    emitDoc('touchmove', move);

    assert.equal(move._prevented, true);
    assert.equal(sidebar.style.transform, 'translate3d(-100px, 0, 0)');
    assert.equal(Number(sidebarOverlay.style.opacity).toFixed(2), (1 - 100 / 256).toFixed(2));

    emitDoc('touchend', makeTouchEvent([], {
      changedTouches: [{ clientX: 100, clientY: 225 }],
      target,
      timeStamp: 2140
    }));

    assert.equal(ctx.SidebarManager.isOpen, false);
    assert.equal(sidebar.classList.contains('-translate-x-full'), true);
    assert.equal(sidebarOverlay.classList.contains('opacity-0'), true);
    assert.equal(sidebarOverlay.classList.contains('pointer-events-none'), true);
    assert.equal(sidebar.style.transform, '');
    assert.equal(sidebarOverlay.style.opacity, '');
    assert.equal(ctx.Utils.lockCount, 0);
    assert.equal(sidebarToggleBtn.getAttribute('aria-expanded'), 'false');
  }
});

test('slow partial drag below 30% snaps back without flipping state or corrupting lockCount', () => {
  const { ctx, sidebar, emitDoc, makeTouchEvent } = setupSidebar();

  // Partial open drag (50px < 76.8px threshold, slow velocity)
  emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { timeStamp: 1000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 60, clientY: 200 }], { timeStamp: 1300 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 60, clientY: 200 }],
    timeStamp: 1450
  }));

  assert.equal(ctx.SidebarManager.isOpen, false);
  assert.equal(sidebar.classList.contains('-translate-x-full'), true);
  assert.equal(ctx.Utils.lockCount, 0);
  assert.equal(sidebar.style.transform, '');

  // Partial close drag (50px < 76.8px threshold, slow velocity)
  ctx.SidebarManager.open();
  assert.equal(ctx.Utils.lockCount, 1);

  emitDoc('touchstart', makeTouchEvent([{ clientX: 200, clientY: 200 }], { timeStamp: 2000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 150, clientY: 200 }], { timeStamp: 2300 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 150, clientY: 200 }],
    timeStamp: 2450
  }));

  assert.equal(ctx.SidebarManager.isOpen, true);
  assert.equal(sidebar.classList.contains('-translate-x-full'), false);
  assert.equal(ctx.Utils.lockCount, 1);
  assert.equal(sidebar.style.transform, '');
});

test('fast flick opens/closes below 30% width and reverse flick cancels commit', () => {
  const { ctx, emitDoc, makeTouchEvent } = setupSidebar();

  // Fast open flick: 40px (< 76.8px) at 40px / 50ms = 0.8 px/ms
  emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { timeStamp: 1000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 50, clientY: 200 }], { timeStamp: 1050 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 50, clientY: 200 }],
    timeStamp: 1060
  }));
  assert.equal(ctx.SidebarManager.isOpen, true);

  // Fast close flick: -40px at -0.8 px/ms
  emitDoc('touchstart', makeTouchEvent([{ clientX: 200, clientY: 200 }], { timeStamp: 2000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 160, clientY: 200 }], { timeStamp: 2050 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 160, clientY: 200 }],
    timeStamp: 2060
  }));
  assert.equal(ctx.SidebarManager.isOpen, false);

  // Reverse flick cancels open even past 30% width
  emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { timeStamp: 3000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 140, clientY: 200 }], { timeStamp: 3100 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 110, clientY: 200 }], { timeStamp: 3140 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 110, clientY: 200 }],
    timeStamp: 3150
  }));
  assert.equal(ctx.SidebarManager.isOpen, false);

  // Stale pause ignores velocity when under 30% distance
  emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { timeStamp: 4000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 50, clientY: 200 }], { timeStamp: 4040 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 50, clientY: 200 }],
    timeStamp: 4200
  }));
  assert.equal(ctx.SidebarManager.isOpen, false);
});

test('vertical scroll rejects horizontal swipe without opening or closing sidebar', () => {
  const { ctx, sidebar, emitDoc, makeTouchEvent } = setupSidebar();

  emitDoc('touchstart', makeTouchEvent([{ clientX: 20, clientY: 100 }], { timeStamp: 1000 }));
  const move = makeTouchEvent([{ clientX: 40, clientY: 180 }], { timeStamp: 1080 });
  emitDoc('touchmove', move);
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 120, clientY: 200 }],
    timeStamp: 1150
  }));

  assert.equal(move._prevented, false);
  assert.ok(!sidebar.style.transform);
  assert.equal(ctx.SidebarManager.isOpen, false);
});

test('desktop viewport ignores swipes and resizing to desktop closes an open mobile sidebar', () => {
  const desktop = setupSidebar({ innerWidth: 1280 });
  desktop.emitDoc('touchstart', desktop.makeTouchEvent([{ clientX: 10, clientY: 200 }], { timeStamp: 1000 }));
  desktop.emitDoc('touchmove', desktop.makeTouchEvent([{ clientX: 180, clientY: 200 }], { timeStamp: 1080 }));
  desktop.emitDoc('touchend', desktop.makeTouchEvent([], {
    changedTouches: [{ clientX: 180, clientY: 200 }],
    timeStamp: 1100
  }));
  assert.equal(desktop.ctx.SidebarManager.isOpen, false);

  const mobile = setupSidebar({ innerWidth: 390 });
  mobile.ctx.SidebarManager.open();
  assert.equal(mobile.ctx.SidebarManager.isOpen, true);
  assert.equal(mobile.ctx.Utils.lockCount, 1);

  mobile.ctx.innerWidth = 1024;
  mobile.emitWin('resize');
  assert.equal(mobile.ctx.SidebarManager.isOpen, false);
  assert.equal(mobile.ctx.Utils.lockCount, 0);
});

test('blocking overlays prevent sidebar swipe gestures', () => {
  const overlayIds = ['loginOverlay', 'addModal', 'noteModal', 'bikePartsModal', 'appDialogModal'];
  for (const id of overlayIds) {
    const overlay = createMockElement(id, { classes: ['flex'] });
    const { ctx, emitDoc, makeTouchEvent } = setupSidebar({ extraElements: { [id]: overlay } });

    emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { timeStamp: 1000 }));
    emitDoc('touchmove', makeTouchEvent([{ clientX: 180, clientY: 200 }], { timeStamp: 1080 }));
    emitDoc('touchend', makeTouchEvent([], {
      changedTouches: [{ clientX: 180, clientY: 200 }],
      timeStamp: 1100
    }));
    assert.equal(ctx.SidebarManager.isOpen, false, `Expected ${id} to block swipe-to-open`);
  }
});

test('excluded targets block swipe-to-open while non-overflowing containers still allow it', () => {
  const computedStyles = new Map();
  const inputTarget = createMockElement('searchInput', { tagName: 'INPUT' });
  const canvasTarget = createMockElement('chart', { tagName: 'CANVAS' });
  const touchNoneTarget = createMockElement('dragHandle', { classes: ['touch-none'] });
  const overflowingScroller = createMockElement('chipRow', {
    classes: ['overflow-x-auto'],
    scrollWidth: 600,
    clientWidth: 300
  });
  computedStyles.set(overflowingScroller, { overflowX: 'auto' });
  const chipInsideOverflow = createMockElement('chip', { parentElement: overflowingScroller });

  const nonOverflowingScroller = createMockElement('chipRowFit', {
    classes: ['overflow-x-auto'],
    scrollWidth: 280,
    clientWidth: 300
  });
  computedStyles.set(nonOverflowingScroller, { overflowX: 'auto' });
  const chipInsideFit = createMockElement('chipFit', { parentElement: nonOverflowingScroller });

  const { ctx, emitDoc, makeTouchEvent } = setupSidebar({ computedStyles });

  for (const target of [inputTarget, canvasTarget, touchNoneTarget, chipInsideOverflow]) {
    emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { target, timeStamp: 1000 }));
    emitDoc('touchmove', makeTouchEvent([{ clientX: 180, clientY: 200 }], { target, timeStamp: 1080 }));
    emitDoc('touchend', makeTouchEvent([], {
      changedTouches: [{ clientX: 180, clientY: 200 }],
      target,
      timeStamp: 1100
    }));
    assert.equal(ctx.SidebarManager.isOpen, false, `Expected ${target.id} to block swipe-to-open`);
  }

  emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { target: chipInsideFit, timeStamp: 2000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 180, clientY: 200 }], { target: chipInsideFit, timeStamp: 2080 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 180, clientY: 200 }],
    target: chipInsideFit,
    timeStamp: 2100
  }));
  assert.equal(ctx.SidebarManager.isOpen, true);
});

test('touchcancel and multi-touch reset drag styles and keep prior state', () => {
  const { ctx, sidebar, emitDoc, makeTouchEvent } = setupSidebar();

  // touchcancel during open drag
  emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { timeStamp: 1000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 140, clientY: 200 }], { timeStamp: 1050 }));
  assert.equal(sidebar.style.transform, 'translate3d(-126px, 0, 0)');
  emitDoc('touchcancel');
  assert.equal(ctx.SidebarManager.isOpen, false);
  assert.equal(sidebar.style.transform, '');
  assert.equal(ctx.Utils.lockCount, 0);

  // multi-touch during open drag
  emitDoc('touchstart', makeTouchEvent([{ clientX: 10, clientY: 200 }], { timeStamp: 2000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 120, clientY: 200 }], { timeStamp: 2050 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 120, clientY: 200 }, { clientX: 180, clientY: 220 }], { timeStamp: 2060 }));
  assert.equal(ctx.SidebarManager.isOpen, false);
  assert.equal(sidebar.style.transform, '');
});

test('fast coalesced swipe without touchmove still opens and closes sidebar', () => {
  const { ctx, emitDoc, makeTouchEvent } = setupSidebar();

  emitDoc('touchstart', makeTouchEvent([{ clientX: 20, clientY: 200 }], { timeStamp: 1000 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 90, clientY: 205 }],
    timeStamp: 1040
  }));
  assert.equal(ctx.SidebarManager.isOpen, true);

  emitDoc('touchstart', makeTouchEvent([{ clientX: 200, clientY: 200 }], { timeStamp: 2000 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 130, clientY: 205 }],
    timeStamp: 2040
  }));
  assert.equal(ctx.SidebarManager.isOpen, false);
});

test('trailing synthetic click after drag is suppressed while subsequent tap is allowed', () => {
  const { ctx, emitDoc, makeTouchEvent } = setupSidebar();

  emitDoc('touchstart', makeTouchEvent([{ clientX: 20, clientY: 200 }], { timeStamp: 1000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 160, clientY: 200 }], { timeStamp: 1060 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 160, clientY: 200 }],
    timeStamp: 1090
  }));
  assert.equal(ctx.SidebarManager.isOpen, true);

  let trailingPrevented = false;
  let trailingStopped = false;
  emitDoc('click', {
    preventDefault() { trailingPrevented = true; },
    stopPropagation() { trailingStopped = true; }
  });
  assert.equal(trailingPrevented, true);
  assert.equal(trailingStopped, true);

  // Another drag followed immediately by a new touchstart clears suppression for the next tap
  emitDoc('touchstart', makeTouchEvent([{ clientX: 200, clientY: 200 }], { timeStamp: 2000 }));
  emitDoc('touchmove', makeTouchEvent([{ clientX: 60, clientY: 200 }], { timeStamp: 2060 }));
  emitDoc('touchend', makeTouchEvent([], {
    changedTouches: [{ clientX: 60, clientY: 200 }],
    timeStamp: 2090
  }));
  emitDoc('touchstart', makeTouchEvent([{ clientX: 50, clientY: 50 }], { timeStamp: 2110 }));

  let tapPrevented = false;
  let tapStopped = false;
  emitDoc('click', {
    preventDefault() { tapPrevented = true; },
    stopPropagation() { tapStopped = true; }
  });
  assert.equal(tapPrevented, false);
  assert.equal(tapStopped, false);
});

test('index.html has accessible hamburger controls, non-conflicting sidebar classes, and bumped cache-busters', () => {
  assert.match(indexHtml, /<button[^>]*id="sidebarToggleBtn"[^>]*onclick="toggleSidebar\(\)"[^>]*aria-controls="sidebar"[^>]*aria-expanded="false"/);
  const sidebarTag = indexHtml.match(/<aside\s+id="sidebar"[^>]*>/);
  assert.ok(sidebarTag, 'Expected <aside id="sidebar">');
  assert.match(sidebarTag[0], /aria-label="Menu điều hướng"/);
  assert.doesNotMatch(sidebarTag[0], /\btransition-colors\b/);

  assert.match(indexHtml, /href="css\/custom\.css\?v=1\.2"/);
  assert.match(indexHtml, /src="js\/ui\/sidebar\.js\?v=3\.2"/);
  assert.match(indexHtml, /src="js\/main\.js\?v=3\.11"/);
});
