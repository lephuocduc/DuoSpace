/**
 * DuoSpace - Shared Notes Module
 */
class NotesModule {
  constructor(app) {
    this.app = app;
    this.container = document.getElementById('notesContainer');
    this.revealedNotes = new Set();
    this.searchQuery = '';
    this._draggedNoteId = null;
  }

  getSortedNotes(notes = this.app.data.notes || []) {
    return notes.toSorted((a, b) => {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinDiff !== 0) return pinDiff;
      const hasOrderA = typeof a.sortOrder === 'number' && !isNaN(a.sortOrder);
      const hasOrderB = typeof b.sortOrder === 'number' && !isNaN(b.sortOrder);
      if (hasOrderA && hasOrderB && a.sortOrder !== b.sortOrder) {
        return a.sortOrder - b.sortOrder;
      }
      if (hasOrderA !== hasOrderB) return hasOrderA ? -1 : 1;
      return new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt);
    });
  }

  _normalizeGroupOrders(isPinned) {
    const group = this.getSortedNotes().filter(n => Boolean(n.pinned) === Boolean(isPinned));
    group.forEach((n, idx) => { n.sortOrder = idx; });
    return group;
  }

  reorderNote(draggedId, targetId) {
    if (!draggedId || !targetId || draggedId === targetId) return false;
    const notes = this.app.data.notes || [];
    const dragged = notes.find(n => n.id === draggedId);
    const target = notes.find(n => n.id === targetId);
    if (!dragged || !target) return false;

    // Chỉ cho phép di chuyển giữa các thẻ cùng nhóm (pin với pin, không pin với không pin)
    if (Boolean(dragged.pinned) !== Boolean(target.pinned)) return false;

    const group = this.getSortedNotes(notes).filter(n => Boolean(n.pinned) === Boolean(dragged.pinned));
    const fromIdx = group.findIndex(n => n.id === draggedId);
    const toIdx = group.findIndex(n => n.id === targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return false;

    group.splice(fromIdx, 1);
    group.splice(toIdx, 0, dragged);
    group.forEach((n, idx) => { n.sortOrder = idx; });

    this.app.save();
    this.render();
    return true;
  }

  onDragStart(event, id) {
    this._draggedNoteId = id;
    if (event?.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
    }
    event?.currentTarget?.classList?.add('opacity-50', 'scale-[0.98]');
  }

  onDragOver(event, targetId) {
    if (!this._draggedNoteId || this._draggedNoteId === targetId) return;
    const notes = this.app.data.notes || [];
    const dragged = notes.find(n => n.id === this._draggedNoteId);
    const target = notes.find(n => n.id === targetId);
    if (!dragged || !target || Boolean(dragged.pinned) !== Boolean(target.pinned)) return;

    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    event.currentTarget?.classList?.add('ring-2', 'ring-indigo-400', 'border-indigo-400');
  }

  onDragLeave(event) {
    event.currentTarget?.classList?.remove('ring-2', 'ring-indigo-400', 'border-indigo-400');
  }

  onDrop(event, targetId) {
    event.preventDefault();
    event.currentTarget?.classList?.remove('ring-2', 'ring-indigo-400', 'border-indigo-400');
    const draggedId = this._draggedNoteId || event.dataTransfer?.getData('text/plain');
    this._draggedNoteId = null;
    if (draggedId && targetId && draggedId !== targetId) {
      this.reorderNote(draggedId, targetId);
    }
  }

  onDragEnd(event) {
    this._draggedNoteId = null;
    event?.currentTarget?.classList?.remove('opacity-50', 'scale-[0.98]');
  }

  onTouchDragStart(event, id) {
    if (!event?.touches?.length) return;
    event.stopPropagation();
    this._draggedNoteId = id;
    this._touchHoverTargetId = null;
    const card = event.currentTarget?.closest?.('[data-note-id]');
    card?.classList?.add('opacity-60', 'ring-2', 'ring-amber-400');
  }

  onTouchDragMove(event) {
    if (!this._draggedNoteId || !event?.touches?.length) return;
    event.preventDefault();
    const touch = event.touches[0];
    const el = document.elementFromPoint?.(touch.clientX, touch.clientY);
    const targetCard = el?.closest?.('[data-note-id]');
    const targetId = targetCard?.getAttribute?.('data-note-id');

    document.querySelectorAll?.('[data-note-id].ring-indigo-400')?.forEach(c => {
      c.classList.remove('ring-2', 'ring-indigo-400');
    });

    if (targetId && targetId !== this._draggedNoteId) {
      const notes = this.app.data.notes || [];
      const dragged = notes.find(n => n.id === this._draggedNoteId);
      const target = notes.find(n => n.id === targetId);
      if (dragged && target && Boolean(dragged.pinned) === Boolean(target.pinned)) {
        this._touchHoverTargetId = targetId;
        targetCard.classList.add('ring-2', 'ring-indigo-400');
        return;
      }
    }
    this._touchHoverTargetId = null;
  }

  onTouchDragEnd() {
    const draggedId = this._draggedNoteId;
    const targetId = this._touchHoverTargetId;
    this._draggedNoteId = null;
    this._touchHoverTargetId = null;
    document.querySelectorAll?.('[data-note-id]')?.forEach(c => {
      c.classList.remove('opacity-60', 'ring-2', 'ring-amber-400', 'ring-indigo-400');
    });
    if (draggedId && targetId && draggedId !== targetId) {
      this.reorderNote(draggedId, targetId);
    }
  }

  search(query) {
    this.searchQuery = (query || '').toLowerCase().trim();
    this.render();
  }

  toggleReveal(id) {
    if (this.revealedNotes.has(id)) {
      this.revealedNotes.delete(id);
    } else {
      this.revealedNotes.add(id);
    }
    this.render();
  }

  togglePin(id) {
    const note = (this.app.data.notes || []).find(n => n.id === id);
    if (!note) return;
    note.pinned = !note.pinned;
    if (note.pinned) {
      const pinnedOthers = this.getSortedNotes().filter(n => n.id !== id && n.pinned);
      note.sortOrder = 0;
      pinnedOthers.forEach((n, idx) => { n.sortOrder = idx + 1; });
      this._normalizeGroupOrders(false);
    } else {
      note.sortOrder = null;
      this._normalizeGroupOrders(true);
    }
    this.app.save();
    this.render();
    if (typeof Utils !== 'undefined' && Utils.notify) {
      Utils.notify(note.pinned ? 'Đã ghim sổ tay lên đầu!' : 'Đã bỏ ghim sổ tay', 'success');
    }
  }

  render() {
    this.container = document.getElementById('notesContainer');
    if (!this.container) return;
    
    const notes = this.app.data.notes || [];
    
    if (notes.length === 0) {
      this.container.innerHTML = `
        <div class="text-center py-10 text-gray-400 dark:text-slate-500">
          <i class="fa-regular fa-note-sticky text-5xl mb-3 opacity-30"></i>
          <p class="text-sm">Chưa có ghi chú nào.</p>
        </div>
      `;
      return;
    }
    
    // Sort: ưu tiên ghi chú đã ghim (pinned) lên đầu, sau đó theo thứ tự kéo thả (sortOrder) hoặc mới nhất trước
    let sorted = this.getSortedNotes(notes);
    if (this.searchQuery) {
      sorted = sorted.filter(n => {
        const titleMatch = (n.title || '').toLowerCase().includes(this.searchQuery);
        const contentMatch = !n.sensitive && (n.content || '').toLowerCase().includes(this.searchQuery);
        return titleMatch || contentMatch;
      });
    }
    if (sorted.length === 0) {
      this.container.innerHTML = `
        <div class="text-center py-8 text-gray-400 dark:text-slate-500">
          <i class="fa-solid fa-magnifying-glass text-2xl mb-2 opacity-40"></i>
          <p class="text-xs">Không tìm thấy ghi chú phù hợp.</p>
        </div>
      `;
      return;
    }
    
    let html = '<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">';
    sorted.forEach(note => {
      const isSensitive = Boolean(note.sensitive);
      const isPinned = Boolean(note.pinned);
      const isRevealed = this.revealedNotes.has(note.id);
      const safeTitle = Utils.escapeHtml(note.title || '');
      const rawContent = note.content || '';
      const contentSnippet = rawContent.length > 160 ? rawContent.substring(0, 160) + '...' : rawContent;
      const safeContent = Utils.escapeHtml(contentSnippet);
      const contentHtml = (isSensitive && !isRevealed)
        ? `<p class="text-xs text-amber-600/80 dark:text-amber-400/80 tracking-widest select-none flex-1 flex items-center gap-1.5 py-1"><i class="fa-solid fa-lock text-[10px]"></i>••••••••••••</p>`
        : `<p class="text-xs text-gray-600 dark:text-gray-400 whitespace-pre-wrap flex-1 line-clamp-3 leading-relaxed">${safeContent}</p>`;
      const eyeBtnHtml = isSensitive
        ? `<button onclick="event.stopPropagation(); window.app.notes.toggleReveal('${note.id}')" title="${isRevealed ? 'Ẩn nội dung' : 'Hiện nội dung'}" class="text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 font-medium px-1.5 py-0.5 rounded hover:bg-amber-100/70 dark:hover:bg-amber-900/40 transition-colors">
             <i class="fa-regular ${isRevealed ? 'fa-eye-slash' : 'fa-eye'}"></i> ${isRevealed ? 'Ẩn' : 'Hiện'}
           </button>`
        : '';
      const cardBorder = isPinned
        ? 'bg-amber-50/90 dark:bg-amber-900/20 border-amber-300 dark:border-amber-600/60 ring-1 ring-amber-200/80 dark:ring-amber-700/40'
        : 'bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-800/30';
      const pinBtnClass = isPinned
        ? 'bg-amber-500 text-white shadow-sm hover:bg-amber-600'
        : 'bg-white/80 dark:bg-slate-800/80 text-gray-400 hover:text-amber-600 dark:hover:text-amber-400 opacity-70 hover:opacity-100';

      const dragAttrs = this.searchQuery
        ? ''
        : `draggable="true" ondragstart="window.app.notes.onDragStart(event, '${note.id}')" ondragover="window.app.notes.onDragOver(event, '${note.id}')" ondragleave="window.app.notes.onDragLeave(event)" ondrop="window.app.notes.onDrop(event, '${note.id}')" ondragend="window.app.notes.onDragEnd(event)"`;
      const dragHandleHtml = this.searchQuery
        ? ''
        : `<button type="button" onclick="event.stopPropagation()" ontouchstart="window.app.notes.onTouchDragStart(event, '${note.id}')" ontouchmove="window.app.notes.onTouchDragMove(event)" ontouchend="window.app.notes.onTouchDragEnd()" title="Kéo để đổi vị trí" class="w-6 h-6 rounded-full flex items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 cursor-grab active:cursor-grabbing touch-none opacity-60 hover:opacity-100">
              <i class="fa-solid fa-grip-vertical text-[10px]"></i>
            </button>`;

      html += `
        <div data-note-id="${note.id}" data-pinned="${isPinned ? '1' : '0'}" ${dragAttrs} class="${cardBorder} border p-3 rounded-xl cursor-pointer hover:shadow-md transition-all flex flex-col h-full relative group" onclick="window.app.notes.openModal('${note.id}')">
          <div class="absolute top-2 right-2 flex items-center gap-1">
            ${dragHandleHtml}
            <button onclick="event.stopPropagation(); window.app.notes.togglePin('${note.id}')" title="${isPinned ? 'Bỏ ghim' : 'Ghim lên đầu'}" class="w-6 h-6 rounded-full flex items-center justify-center transition-colors ${pinBtnClass}">
              <i class="fa-solid fa-thumbtack text-[10px] ${isPinned ? '' : 'rotate-45'}"></i>
            </button>
          </div>
          <h4 class="text-sm font-bold text-gray-800 dark:text-gray-200 mb-1 truncate pr-14">${safeTitle}</h4>
          ${contentHtml}
          <div class="mt-2.5 pt-2 border-t border-amber-200/50 dark:border-amber-800/50 flex justify-between items-center text-[11px] text-gray-400 dark:text-slate-500 gap-1">
            <span class="truncate"><i class="fa-regular fa-clock mr-1"></i>${Utils.formatDate(note.updatedAt || note.createdAt)}</span>
            <div class="flex items-center gap-1 shrink-0">
              ${eyeBtnHtml}
              <button onclick="event.stopPropagation(); window.app.notes.copyNote('${note.id}')" class="text-indigo-500 hover:text-indigo-700 dark:hover:text-indigo-300 font-medium px-1.5 py-0.5 rounded hover:bg-indigo-50 dark:hover:bg-indigo-900/30 transition-colors">
                <i class="fa-regular fa-copy"></i> Copy
              </button>
            </div>
          </div>
        </div>
      `;
    });
    html += '</div>';
    
    this.container.innerHTML = html;
  }
  
  openModal(id = null) {
    let note = null;
    if (id) {
      note = (this.app.data.notes || []).find(n => n.id === id);
    }
    
    const initialTitle = note ? (note.title || '') : '';
    const initialContent = note ? (note.content || '') : '';
    const initialSensitive = Boolean(note && note.sensitive);

    document.getElementById('noteId').value = id || '';
    document.getElementById('noteTitle').value = initialTitle;
    document.getElementById('noteContent').value = initialContent;
    const sensitiveEl = document.getElementById('noteSensitive');
    if (sensitiveEl) sensitiveEl.checked = initialSensitive;

    this._initialModalState = {
      id: id || '',
      title: initialTitle,
      content: initialContent,
      sensitive: initialSensitive
    };
    
    const delBtn = document.getElementById('deleteNoteBtn');
    if (delBtn) {
      if (id) {
        delBtn.classList.remove('hidden');
        delBtn.onclick = () => this.deleteNote(id);
      } else {
        delBtn.classList.add('hidden');
      }
    }
    
    const modal = document.getElementById('noteModal');
    if (modal) {
      modal.classList.remove('hidden');
      setTimeout(() => {
        modal.querySelector('div').classList.add('scale-100', 'opacity-100');
        modal.querySelector('div').classList.remove('scale-95', 'opacity-0');
        if (!id) document.getElementById('noteTitle').focus();
      }, 10);
    }
  }

  hasUnsavedChanges() {
    const initial = this._initialModalState || { title: '', content: '', sensitive: false };
    const title = (document.getElementById('noteTitle')?.value || '').trim();
    const content = (document.getElementById('noteContent')?.value || '').trim();
    const sensitive = Boolean(document.getElementById('noteSensitive')?.checked);
    return (
      title !== (initial.title || '').trim() ||
      content !== (initial.content || '').trim() ||
      sensitive !== Boolean(initial.sensitive)
    );
  }
  
  showUnsavedDialog() {
    const dialog = document.getElementById('noteUnsavedModal');
    if (dialog) {
      dialog.classList.remove('hidden');
      return true;
    }
    return false;
  }

  dismissUnsavedDialog() {
    const dialog = document.getElementById('noteUnsavedModal');
    if (dialog) dialog.classList.add('hidden');
  }

  confirmSaveAndClose() {
    this.dismissUnsavedDialog();
    this.saveNote();
  }

  confirmDiscardAndClose() {
    this.dismissUnsavedDialog();
    this.closeModal(true);
  }

  closeModal(force = false) {
    const unsavedDialog = document.getElementById('noteUnsavedModal');
    // Nếu hộp thoại xác nhận đang mở và người dùng bấm Esc -> chỉ đóng hộp thoại xác nhận, giữ nguyên sổ tay
    if (!force && unsavedDialog && !unsavedDialog.classList.contains('hidden')) {
      this.dismissUnsavedDialog();
      return;
    }

    const modal = document.getElementById('noteModal');
    if (!modal || modal.classList.contains('hidden')) return;

    if (!force && this.hasUnsavedChanges()) {
      if (this.showUnsavedDialog()) return;
      Utils.confirm('Sổ tay chưa được lưu. Bạn có muốn lưu lại không?', { title: 'Sổ tay chưa lưu', okText: 'Lưu lại', cancelText: 'Bỏ qua' })
        .then((shouldSave) => {
          if (shouldSave) this.saveNote();
          else this.closeModal(true);
        });
      return;
    }

    this.dismissUnsavedDialog();
    this._initialModalState = null;
    modal.querySelector('div').classList.remove('scale-100', 'opacity-100');
    modal.querySelector('div').classList.add('scale-95', 'opacity-0');
    setTimeout(() => modal.classList.add('hidden'), 300);
  }
  
  saveNote() {
    const id = document.getElementById('noteId').value;
    const title = document.getElementById('noteTitle').value.trim();
    const content = document.getElementById('noteContent').value.trim();
    const sensitive = Boolean(document.getElementById('noteSensitive')?.checked);
    
    if (!title) {
      Utils.notify('Vui lòng nhập tiêu đề ghi chú', 'error');
      return;
    }
    
    if (!this.app.data.notes) this.app.data.notes = [];
    
    if (id) {
      const idx = this.app.data.notes.findIndex(n => n.id === id);
      if (idx !== -1) {
        this.app.data.notes[idx] = {
          ...this.app.data.notes[idx],
          title, content, sensitive, updatedAt: new Date().toISOString()
        };
      }
    } else {
      const unpinned = this.getSortedNotes().filter(n => !n.pinned);
      const newNote = {
        id: 'note-' + Date.now(),
        title, content, sensitive,
        pinned: false,
        sortOrder: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      unpinned.forEach((n, idx) => { n.sortOrder = idx + 1; });
      this.app.data.notes.push(newNote);
    }
    
    this.app.save();
    this.render();
    this.closeModal(true);
    Utils.notify('Đã lưu ghi chú!');
  }
  
  async deleteNote(id) {
    if (!(await Utils.confirm('Xóa ghi chú này?', { title: 'Xóa ghi chú', okText: 'Xóa', danger: true }))) return;
    this.app.data.notes = (this.app.data.notes || []).filter(n => n.id !== id);
    this.app.save();
    this.render();
    this.closeModal(true);
    Utils.notify('Đã xóa ghi chú!');
  }
  
  async copyNote(id) {
    const note = (this.app.data.notes || []).find(n => n.id === id);
    if (!note) return;
    try {
      await navigator.clipboard.writeText(note.content);
      Utils.notify('Đã copy nội dung!');
    } catch (e) {
      Utils.notify('Không thể copy', 'error');
    }
  }
}
