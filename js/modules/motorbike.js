/**
 * DuoSpace Modules - Motorbike Maintenance Tab Logic
 * v3.0: Thêm tính năng Parts Status (Trạng thái phụ tùng) cho NMAX & Grande
 */
class MotorbikeModule {
  constructor(app) {
    this.app = app;
    this.currentPartsBike = 'NMAX';
    this.maintenanceFilter = 'all';
  }

  render() {
    this.loadBikeInfoToForm();
    this.renderMaintenanceList();
    this.renderTodoList();
  }

  _parseIntegerInput(value) {
    const digits = String(value ?? '').replace(/\D/g, '');
    return digits ? parseInt(digits, 10) : NaN;
  }

  loadBikeInfoToForm() {
    const s = this.app.data.settings || {};
    const fields = {
      bikeNmaxPlate: s.nmaxPlate || '',
      bikeNmaxChassis: s.nmaxChassis || '',
      bikeNmaxOdo: s.nmaxOdo ? Number(s.nmaxOdo).toLocaleString('vi-VN') : '',
      bikeGrandePlate: s.grandePlate || '',
      bikeGrandeChassis: s.grandeChassis || '',
      bikeGrandeOdo: s.grandeOdo ? Number(s.grandeOdo).toLocaleString('vi-VN') : '',
    };
    Object.entries(fields).forEach(([id, value]) => {
      const input = document.getElementById(id);
      if (input) input.value = value;
    });
  }

  saveBikeInfo() {
    const s = this.app.data.settings || (this.app.data.settings = {});
    const nmaxPlateEl = document.getElementById('bikeNmaxPlate');
    const nmaxChassisEl = document.getElementById('bikeNmaxChassis');
    const grandePlateEl = document.getElementById('bikeGrandePlate');
    const grandeChassisEl = document.getElementById('bikeGrandeChassis');

    if (nmaxPlateEl) s.nmaxPlate = nmaxPlateEl.value.trim();
    if (nmaxChassisEl) s.nmaxChassis = nmaxChassisEl.value.trim();
    if (grandePlateEl) s.grandePlate = grandePlateEl.value.trim();
    if (grandeChassisEl) s.grandeChassis = grandeChassisEl.value.trim();

    s.nmaxOdo = this._parseIntegerInput(document.getElementById('bikeNmaxOdo')?.value) || 0;
    s.grandeOdo = this._parseIntegerInput(document.getElementById('bikeGrandeOdo')?.value) || 0;
    this.syncWearTodos(['NMAX', 'Grande'], { saveAndRender: false });
    this.app.save();
    this.app.render();
    Utils.notify('Đã cập nhật thông tin xe.', 'success');
  }

  toggleForm() {
    const form = document.getElementById('bikeMaintenanceForm');
    if (form) form.classList.toggle('hidden');
  }

  onMaintTitleChange() {
    const sel = document.getElementById('maintTitleSelect');
    const customRow = document.getElementById('maintCustomTitleRow');
    if (sel && customRow) {
      if (sel.value === 'Khác') {
        customRow.classList.remove('hidden');
      } else {
        customRow.classList.add('hidden');
      }
    }
  }

  saveBikeMaintenance() {
    const bike = document.getElementById('maintBikeName').value;
    const titleSelect = document.getElementById('maintTitleSelect');
    const customTitleInput = document.getElementById('maintCustomTitle');
    const checkedBoxes = typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll('.maint-item-checkbox:checked'))
      : [];

    const selectedItems = checkedBoxes.map(cb => cb.value).filter(Boolean);
    const customTitle = customTitleInput ? customTitleInput.value.trim() : '';

    let title = '';
    if (selectedItems.length > 0 || customTitle) {
      if (customTitle) selectedItems.push(customTitle);
      title = selectedItems.join(', ');
    } else if (titleSelect) {
      title = titleSelect.value === 'Khác' ? customTitle : titleSelect.value;
    }

    const odo = this._parseIntegerInput(document.getElementById('maintOdo').value);
    const rawCost = String(document.getElementById('maintCost')?.value ?? '').trim();
    const cost = rawCost === '' ? 0 : this._parseIntegerInput(rawCost);
    const date = document.getElementById('maintDate').value;

    if (!title || isNaN(odo) || !date || (rawCost !== '' && (isNaN(cost) || cost < 0))) {
      return Utils.notify('Vui lòng chọn ít nhất 1 hạng mục bảo dưỡng, nhập Số ODO và Ngày làm!', 'error');
    }

    if (!this.app.data.bikeMaintenances) this.app.data.bikeMaintenances = [];
    const maintenanceId = Utils.createId('maintenance');
    const isoDate = new Date(`${date}T12:00:00`).toISOString();
    this.app.data.bikeMaintenances.push({ id: maintenanceId, bike, title, odo, cost, date: isoDate });

    if (!this.app.data.settings) this.app.data.settings = {};
    if (bike === 'NMAX') this.app.data.settings.nmaxOdo = Math.max(this.app.data.settings.nmaxOdo || 0, odo);
    if (bike === 'Grande') this.app.data.settings.grandeOdo = Math.max(this.app.data.settings.grandeOdo || 0, odo);

    const costLog = cost > 0 ? ` · ${cost.toLocaleString('vi-VN')} VNĐ` : '';
    this.app.log?.system('Thêm lịch sử bảo dưỡng', `${bike} · ${title} · ODO ${odo.toLocaleString('vi-VN')} km${costLog}`);

    this.syncWearTodos([bike], { saveAndRender: false });
    this.app.save();
    this.app.render();

    checkedBoxes.forEach(cb => { cb.checked = false; });
    if (customTitleInput) customTitleInput.value = '';
    document.getElementById('maintOdo').value = '';
    document.getElementById('maintCost').value = '';
    this.toggleForm();
  }

  async deleteBikeMaintenance(idx) {
    if (this.app.data.bikeMaintenances && this.app.data.bikeMaintenances[idx]) {
      const item = this.app.data.bikeMaintenances[idx];
      if (!(await Utils.confirm(`Xóa lịch sử bảo dưỡng “${item.title}” của ${item.bike}?`, { title: 'Xóa lịch sử bảo dưỡng', okText: 'Xóa', danger: true }))) return;
      this.app.data.bikeMaintenances.splice(idx, 1);
      // Nếu có bản ghi cũ từng liên kết khoản chi, cũng dọn sạch
      if (item.expenseId) {
        this.app.data.expenses = (this.app.data.expenses || []).filter(expense => expense.id !== item.expenseId && expense.linkedMaintenanceId !== item.id);
      }
      this.app.log?.system('Xóa lịch sử bảo dưỡng', `${item.bike} · ${item.title} · ${Number(item.cost).toLocaleString('vi-VN')} VNĐ · ODO ${Number(item.odo).toLocaleString('vi-VN')} km`);
      this.app.save();
      this.app.render();
    }
  }

  filterMaintenanceBike(bike = 'all') {
    this.maintenanceFilter = bike;
    ['all', 'NMAX', 'Grande'].forEach(key => {
      const btn = document.getElementById(`bikeMaintFilter-${key}`);
      if (btn) {
        btn.className = key === bike
          ? 'px-2.5 py-1 rounded-lg bg-sky-600 text-white font-semibold transition-colors'
          : 'px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-slate-300 font-semibold transition-colors';
      }
    });
    this.renderMaintenanceList();
  }

  renderMaintenanceList() {
    const container = document.getElementById('bikeMaintenanceList');
    if (!container) return;

    const list = (this.app.data.bikeMaintenances || [])
      .map((item, realIdx) => ({ item, realIdx }))
      .filter(({ item }) => this.maintenanceFilter === 'all' || item.bike === this.maintenanceFilter)
      .sort((a, b) => {
        const timeA = a.item.date ? new Date(a.item.date).getTime() : 0;
        const timeB = b.item.date ? new Date(b.item.date).getTime() : 0;
        if (timeB !== timeA) return timeB - timeA;
        return b.realIdx - a.realIdx;
      });

    if (list.length === 0) {
      const emptyLabel = this.maintenanceFilter === 'all'
        ? 'Chưa có lịch sử bảo dưỡng nào'
        : `Chưa có lịch sử bảo dưỡng cho ${this.maintenanceFilter}`;
      container.innerHTML = `<p class="text-xs text-gray-400 text-center py-3">${emptyLabel}</p>`;
      return;
    }

    container.innerHTML = list.map(({ item, realIdx }) => {
      const formattedDate = Utils.formatDate(item.date);
      const costHtml = item.cost > 0
        ? `<span class="font-bold text-rose-500">${Utils.formatCurrency(item.cost)}</span>`
        : '';
      return `
        <div class="flex items-center justify-between p-3 bg-gray-50 dark:bg-slate-900/60 rounded-xl border border-gray-100 dark:border-slate-800 text-xs">
          <div>
            <div class="flex items-center space-x-1.5">
              <span class="font-bold text-sky-600 dark:text-sky-400">[${item.bike}]</span>
              <span class="font-semibold text-gray-800 dark:text-slate-200">${Utils.escapeHtml(item.title)}</span>
            </div>
            <p class="text-[10px] text-gray-400 mt-0.5">📅 ${formattedDate} • 📍 ${Number(item.odo).toLocaleString('vi-VN')} km</p>
          </div>
          <div class="flex items-center space-x-2.5">
            ${costHtml}
            <button onclick="window.app.motorbike.deleteBikeMaintenance(${realIdx})" class="w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-500 hover:text-rose-700 flex items-center justify-center transition-colors active:scale-95" title="Xóa lịch sử bảo dưỡng">
              <i class="fa-solid fa-trash-can text-xs"></i>
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  renderTodoList() {
    this.app.renderCategoryList('Xe Máy', 'motorbikeTodoList');
  }

  // ──────────────────────────────────────────────
  // PARTS STATUS MODAL & CALCULATOR
  // ──────────────────────────────────────────────

  getPartsCatalog() {
    return [
      {
        id: 'engine_oil',
        name: 'Nhớt máy (Engine Oil)',
        icon: 'fa-oil-can',
        color: 'text-amber-500',
        intervalKm: 2500,
        intervalMonths: 3,
        recommendation: 'Khuyến nghị thay sau 2.000 - 3.000 km hoặc 3 tháng',
        keywords: ['nhớt máy', 'thay nhớt', 'nhot may', 'thay nhot']
      },
      {
        id: 'gear_oil',
        name: 'Nhớt lap / Hộp số (Gear Oil)',
        icon: 'fa-droplet',
        color: 'text-sky-500',
        intervalKm: 6000,
        intervalMonths: 6,
        recommendation: 'Khuyến nghị thay sau mỗi 2-3 lần thay nhớt máy (~6.000 km)',
        keywords: ['nhớt lap', 'nhớt hộp số', 'nhot lap', 'hop so']
      },
      {
        id: 'air_filter',
        name: 'Lọc gió (Air Filter)',
        icon: 'fa-wind',
        color: 'text-emerald-500',
        intervalKm: 10000,
        intervalMonths: 12,
        recommendation: 'Khuyến nghị thay sau 1 năm hoặc 10.000 km',
        keywords: ['lọc gió', 'loc gio', 'air filter']
      },
      {
        id: 'cvt_dust_filter',
        name: 'Lọc bụi nồi (CVT Dust Filter)',
        icon: 'fa-filter',
        color: 'text-cyan-500',
        intervalKm: 5000,
        intervalMonths: 6,
        recommendation: 'Khuyến nghị vệ sinh / thay sau 5.000 km hoặc 6 tháng',
        keywords: ['lọc bụi nồi', 'loc bui noi', 'bụi nồi', 'bui noi']
      },
      {
        id: 'spark_plug',
        name: 'Bugi (Spark Plug)',
        icon: 'fa-bolt',
        color: 'text-yellow-500',
        intervalKm: 10000,
        intervalMonths: 12,
        recommendation: 'Khuyến nghị thay sau 1 năm hoặc 10.000 km',
        keywords: ['bugi', 'spark plug']
      },
      {
        id: 'coolant',
        name: 'Nước làm mát (Coolant)',
        icon: 'fa-temperature-half',
        color: 'text-teal-500',
        intervalKm: 15000,
        intervalMonths: 18,
        recommendation: 'Khuyến nghị thay sau 1.5 năm hoặc 15.000 km',
        keywords: ['nước mát', 'nước làm mát', 'coolant', 'nuoc mat']
      },
      {
        id: 'belt_roller',
        name: 'Dây Curoa & Bi nồi (V-Belt & Rollers)',
        icon: 'fa-arrows-rotate',
        color: 'text-indigo-500',
        intervalKm: 20000,
        intervalMonths: 24,
        recommendation: 'Khuyến nghị kiểm tra sau 10.000 km, thay sau 20.000 km hoặc 2 năm',
        keywords: ['curoa', 'dây curoa', 'bi nồi', 'vệ sinh nồi', 'làm nồi']
      },
      {
        id: 'brake_pads_front',
        name: 'Má phanh trước (Front Brake Pads)',
        icon: 'fa-compact-disc',
        color: 'text-rose-500',
        intervalKm: 12000,
        intervalMonths: 12,
        recommendation: 'Khuyến nghị kiểm tra định kỳ, thay sau 1 năm hoặc 10.000 - 15.000 km',
        keywords: ['má phanh trước', 'bố thắng trước', 'phanh trước', 'thắng trước', 'ma phanh truoc', 'bo thang truoc', 'front brake'],
        legacyKeywords: ['má phanh', 'bố thắng', 'phanh', 'thắng', 'ma phanh', 'bo thang'],
        includePositionKeywords: ['trước', 'truoc', 'front'],
        excludePositionKeywords: ['sau', 'rear']
      },
      {
        id: 'brake_pads_rear',
        name: 'Má phanh sau (Rear Brake Pads)',
        icon: 'fa-compact-disc',
        color: 'text-rose-500',
        intervalKm: 12000,
        intervalMonths: 12,
        recommendation: 'Khuyến nghị kiểm tra định kỳ, thay sau 1 năm hoặc 10.000 - 15.000 km',
        keywords: ['má phanh sau', 'bố thắng sau', 'phanh sau', 'thắng sau', 'ma phanh sau', 'bo thang sau', 'rear brake'],
        legacyKeywords: ['má phanh', 'bố thắng', 'phanh', 'thắng', 'ma phanh', 'bo thang'],
        includePositionKeywords: ['sau', 'rear'],
        excludePositionKeywords: ['trước', 'truoc', 'front']
      },
      {
        id: 'tires_front',
        name: 'Lốp xe trước (Front Tire)',
        icon: 'fa-circle-notch',
        color: 'text-slate-600',
        intervalKm: 20000,
        intervalMonths: 24,
        recommendation: 'Khuyến nghị thay sau 2 năm hoặc 15.000 - 20.000 km',
        keywords: ['lốp trước', 'lốp xe trước', 'vỏ trước', 'vỏ xe trước', 'lop truoc', 'lop xe truoc', 'vo truoc', 'vo xe truoc', 'front tire'],
        legacyKeywords: ['lốp', 'vỏ xe', 'lop xe', 'vo xe', 'tire'],
        includePositionKeywords: ['trước', 'truoc', 'front'],
        excludePositionKeywords: ['sau', 'rear']
      },
      {
        id: 'tires_rear',
        name: 'Lốp xe sau (Rear Tire)',
        icon: 'fa-circle-notch',
        color: 'text-slate-600',
        intervalKm: 20000,
        intervalMonths: 24,
        recommendation: 'Khuyến nghị thay sau 2 năm hoặc 15.000 - 20.000 km',
        keywords: ['lốp sau', 'lốp xe sau', 'vỏ sau', 'vỏ xe sau', 'lop sau', 'lop xe sau', 'vo sau', 'vo xe sau', 'rear tire'],
        legacyKeywords: ['lốp', 'vỏ xe', 'lop xe', 'vo xe', 'tire'],
        includePositionKeywords: ['sau', 'rear'],
        excludePositionKeywords: ['trước', 'truoc', 'front']
      }
    ];
  }

  _matchesPart(title, part) {
    const titleLower = (title || '').toLowerCase();
    if (!titleLower) return false;

    const segments = titleLower
      .split(/[,;\n]+/)
      .map(s => s.trim())
      .filter(Boolean);

    return segments.some(seg => {
      if (part.keywords.some(k => seg.includes(k))) return true;
      if (!part.legacyKeywords || !part.legacyKeywords.some(k => seg.includes(k))) return false;

      const hasIncludePos = (part.includePositionKeywords || []).some(k => seg.includes(k));
      if (hasIncludePos) return true;

      const hasExcludePos = (part.excludePositionKeywords || []).some(k => seg.includes(k));
      return !hasExcludePos;
    });
  }

  openPartsStatusModal(bikeName) {
    this.currentPartsBike = bikeName || 'NMAX';
    const modal = document.getElementById('bikePartsModal');
    if (!modal) return;

    this.syncWearTodos([this.currentPartsBike]);
    this.renderPartsStatusContent();

    modal.classList.remove('opacity-0', 'pointer-events-none');
    modal.querySelector('.transform').classList.remove('translate-y-full');
    if (typeof Utils !== 'undefined' && Utils.lockScroll) {
      Utils.lockScroll();
    }
  }

  getPartsStatus(bike) {
    const s = this.app.data.settings || {};
    const currentOdo = bike === 'NMAX' ? (s.nmaxOdo || 14850) : (s.grandeOdo || 8200);
    const catalog = this.getPartsCatalog();
    const maintenances = (this.app.data.bikeMaintenances || [])
      .filter(m => m.bike === bike)
      .sort((a, b) => new Date(b.date) - new Date(a.date));

    return catalog.map(part => {
      const lastMaint = maintenances.find(m => this._matchesPart(m.title, part));

      let lastDateStr = 'Chưa ghi nhận';
      let lastOdo = 0;
      let nextOdo = currentOdo + part.intervalKm;
      let nextDateStr = 'Theo mốc ODO';
      let kmUsed = 0;
      let progressPct = 0;

      if (lastMaint) {
        lastDateStr = Utils.formatDate(lastMaint.date);
        lastOdo = lastMaint.odo || 0;
        kmUsed = Math.max(0, currentOdo - lastOdo);
        nextOdo = lastOdo + part.intervalKm;

        const nextDate = new Date(lastMaint.date);
        nextDate.setMonth(nextDate.getMonth() + part.intervalMonths);
        nextDateStr = Utils.formatDate(nextDate.toISOString());

        progressPct = Math.min(100, Math.round((kmUsed / part.intervalKm) * 100));
      } else {
        kmUsed = currentOdo % part.intervalKm;
        progressPct = Math.min(100, Math.round((kmUsed / part.intervalKm) * 100));
        nextOdo = currentOdo + (part.intervalKm - kmUsed);
      }

      return { part, currentOdo, lastMaint, lastDateStr, lastOdo, nextOdo, nextDateStr, kmUsed, progressPct };
    });
  }

  /**
   * Tự động tạo task To-Do ưu tiên cao khi phụ tùng đạt mức hao mòn >= 90%.
   * NMAX -> gán cho Đức ('Đ'), Grande -> gán cho Sương ('S'). Chống tạo trùng task chưa hoàn thành.
   */
  syncWearTodos(bikes = ['NMAX', 'Grande'], { saveAndRender = true } = {}) {
    if (this.app?._isInitializing) return 0;
    if (!Array.isArray(this.app.data.todos)) this.app.data.todos = [];

    const nowIso = new Date().toISOString();
    const todayStr = nowIso.slice(0, 10);
    let addedCount = 0;
    let completedCount = 0;

    for (const bike of bikes) {
      const assignee = bike === 'NMAX' ? 'Đ' : 'S';
      const statuses = this.getPartsStatus(bike);

      for (const st of statuses) {
        const autoPartKey = `${bike}:${st.part.id}`;
        const title = `Thay/kiểm tra ${st.part.name} (${bike})`;
        const matchAutoTodo = (t) => !t.done && (
          t.autoPartKey === autoPartKey ||
          (t.title && t.title.trim().toLowerCase() === title.toLowerCase())
        );

        // Nếu mức hao mòn đã giảm xuống < 90% (vừa thêm lịch sử bảo dưỡng) -> tự động đánh dấu hoàn thành task
        if (st.progressPct < 90) {
          this.app.data.todos.forEach(t => {
            if (matchAutoTodo(t)) {
              t.done = true;
              completedCount++;
            }
          });
          continue;
        }

        const exists = this.app.data.todos.some(matchAutoTodo);
        if (exists) continue;

        this.app.data.todos.push({
          id: Utils.createId('todo'),
          title,
          category: 'Xe Máy',
          user: assignee,
          priority: 'high',
          notes: `Mức hao mòn đạt ${st.progressPct}% (ODO: ${st.currentOdo.toLocaleString('vi-VN')} km · Mốc thay: ${st.nextOdo.toLocaleString('vi-VN')} km). ${st.part.recommendation}`,
          done: false,
          startDate: todayStr,
          dueDate: null,
          date: nowIso,
          createdAt: nowIso,
          autoPartKey
        });
        addedCount++;
      }
    }

    if (addedCount > 0 || completedCount > 0) {
      if (addedCount > 0) {
        this.app.log?.system('Tự động thêm việc bảo dưỡng xe', `Đã tạo ${addedCount} công việc ưu tiên cao cho phụ tùng hao mòn ≥ 90%`);
      }
      if (completedCount > 0) {
        this.app.log?.system('Tự động hoàn thành việc bảo dưỡng xe', `Đã đánh dấu xong ${completedCount} công việc sau khi ghi nhận bảo dưỡng`);
      }
      if (saveAndRender) {
        this.app.save();
        if (typeof this.app.renderParts === 'function') {
          this.app.renderParts(['todo', 'home', 'motorbike']);
        } else {
          this.app.render();
        }
      }
    }

    return addedCount;
  }

  closePartsStatusModal() {
    const modal = document.getElementById('bikePartsModal');
    if (!modal) return;
    if (!modal.classList.contains('opacity-0')) {
      if (typeof Utils !== 'undefined' && Utils.unlockScroll) {
        Utils.unlockScroll();
      }
    }
    modal.classList.add('opacity-0', 'pointer-events-none');
    modal.querySelector('.transform').classList.add('translate-y-full');
  }

  renderPartsStatusContent() {
    const bike = this.currentPartsBike;
    const titleEl = document.getElementById('partsModalTitle');
    const bikeOdoEl = document.getElementById('partsModalOdo');
    const container = document.getElementById('partsModalList');

    const s = this.app.data.settings || {};
    const currentOdo = bike === 'NMAX' ? (s.nmaxOdo || 14850) : (s.grandeOdo || 8200);
    const plate = bike === 'NMAX' ? (s.nmaxPlate || '') : (s.grandePlate || '');
    const chassis = bike === 'NMAX' ? (s.nmaxChassis || '') : (s.grandeChassis || '');

    if (titleEl) titleEl.innerText = `Trạng Thái Phụ Tùng: ${bike}`;
    if (bikeOdoEl) {
      const infoParts = [`ODO Hiện tại: ${currentOdo.toLocaleString('vi-VN')} km`];
      if (plate) infoParts.push(`BS: ${plate}`);
      if (chassis) infoParts.push(`Số khung: ${chassis}`);
      bikeOdoEl.innerText = infoParts.join(' • ');
    }

    if (!container) return;

    const statuses = this.getPartsStatus(bike);

    container.innerHTML = statuses.map(({ part, currentOdo, lastDateStr, lastOdo, nextOdo, nextDateStr, kmUsed, progressPct }) => {
      const isWarning = progressPct >= 85 || currentOdo >= nextOdo;
      const progressColor = isWarning ? 'bg-rose-500' : progressPct >= 60 ? 'bg-amber-500' : 'bg-emerald-500';
      const statusBadge = isWarning 
        ? '<span class="text-[9px] px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-400 font-bold">⚠️ Cần thay sớm</span>'
        : '<span class="text-[9px] px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 font-semibold">Tốt</span>';

      return `
        <div class="p-3 bg-gray-50 dark:bg-slate-800/80 rounded-2xl border border-gray-100 dark:border-slate-700/60 space-y-2">
          <div class="flex justify-between items-start">
            <div class="flex items-center space-x-2.5">
              <div class="w-7 h-7 rounded-lg bg-white dark:bg-slate-700 shadow-sm flex items-center justify-center ${part.color}">
                <i class="fa-solid ${part.icon} text-xs"></i>
              </div>
              <div>
                <h4 class="text-xs font-bold text-gray-900 dark:text-white">${part.name}</h4>
                <p class="text-[10px] text-gray-400 italic">${part.recommendation}</p>
              </div>
            </div>
            ${statusBadge}
          </div>

          <div class="grid grid-cols-2 gap-2 bg-white dark:bg-slate-900/50 p-2 rounded-xl text-[11px] border border-gray-100 dark:border-slate-800">
            <div>
              <p class="text-[10px] text-gray-400 font-medium">Lần thay cuối:</p>
              <p class="font-bold text-gray-800 dark:text-slate-200">${lastDateStr}</p>
              <p class="text-[10px] text-gray-500">${lastOdo > 0 ? `Lúc ODO: ${lastOdo.toLocaleString('vi-VN')} km` : 'Chưa lưu mốc ODO'}</p>
            </div>
            <div>
              <p class="text-[10px] text-gray-400 font-medium">Lần thay tiếp theo:</p>
              <p class="font-bold ${isWarning ? 'text-rose-500' : 'text-sky-600 dark:text-sky-400'}">Mốc ODO: ${nextOdo.toLocaleString('vi-VN')} km</p>
              <p class="text-[10px] text-gray-500">📅 ${nextDateStr}</p>
            </div>
          </div>

          <div>
            <div class="flex justify-between text-[9px] text-gray-400 mb-1">
              <span>Mức hao mòn (${kmUsed.toLocaleString('vi-VN')} / ${part.intervalKm.toLocaleString('vi-VN')} km)</span>
              <span class="font-bold">${progressPct}%</span>
            </div>
            <div class="w-full bg-gray-200 dark:bg-slate-700 h-1.5 rounded-full overflow-hidden">
              <div class="${progressColor} h-full transition-all duration-300" style="width: ${progressPct}%"></div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }
}

// Global aliases for compatibility
function toggleBikeMaintenanceForm() { window.app.motorbike.toggleForm(); }
function onMaintTitleChange() { window.app.motorbike.onMaintTitleChange(); }
function saveBikeMaintenance() { window.app.motorbike.saveBikeMaintenance(); }
function deleteBikeMaintenance(idx) { window.app.motorbike.deleteBikeMaintenance(idx); }
function openPartsStatusModal(bike) { window.app.motorbike.openPartsStatusModal(bike); }
function closePartsStatusModal() { window.app.motorbike.closePartsStatusModal(); }
function saveBikeInfo() { window.app.motorbike.saveBikeInfo(); }
function filterBikeMaintenance(bike) { window.app.motorbike.filterMaintenanceBike(bike); }
