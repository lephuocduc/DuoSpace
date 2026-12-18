const test = require('node:test');
const assert = require('node:assert/strict');
const { createMockElement, createSandbox, loadScripts } = require('./helpers/loadScript');

function setupNotes() {
  const elements = {
    notesContainer: createMockElement('notesContainer'),
    noteModal: createMockElement('noteModal', { classes: ['hidden'] }),
    noteUnsavedModal: createMockElement('noteUnsavedModal', { classes: ['hidden'] }),
    noteId: createMockElement('noteId'),
    noteTitle: { ...createMockElement('noteTitle'), focus() {} },
    noteContent: createMockElement('noteContent'),
    noteSensitive: createMockElement('noteSensitive', { checked: false }),
    deleteNoteBtn: createMockElement('deleteNoteBtn', { classes: ['hidden'] }),
    appToast: createMockElement('appToast', { classes: ['hidden'] })
  };

  const ctx = createSandbox({ elements });
  loadScripts(ctx, ['js/utils.js', 'js/modules/notes.js']);

  const app = {
    data: { notes: [] },
    saveCalls: 0,
    save() { this.saveCalls++; }
  };
  ctx.app = app;
  const notes = new ctx.NotesModule(app);
  app.notes = notes;
  return { ctx, app, notes, elements };
}

test('NotesModule.closeModal closes directly without showing unsaved dialog when untouched', () => {
  const { notes, elements } = setupNotes();
  notes.openModal();
  assert.equal(elements.noteModal.classList.contains('hidden'), false);
  assert.equal(notes.hasUnsavedChanges(), false);

  notes.closeModal();
  assert.equal(elements.noteUnsavedModal.classList.contains('hidden'), true);
});

test('NotesModule.closeModal opens in-app unsaved dialog when note has unsaved changes', () => {
  const { notes, elements } = setupNotes();
  notes.openModal();
  elements.noteTitle.value = 'Ghi chú mới';
  elements.noteContent.value = 'Nội dung chưa lưu';

  notes.closeModal();
  assert.equal(elements.noteUnsavedModal.classList.contains('hidden'), false);
  assert.equal(elements.noteModal.classList.contains('hidden'), false);
});

test('confirmSaveAndClose ("Lưu và thoát") saves note and hides unsaved dialog', () => {
  const { app, notes, elements } = setupNotes();
  notes.openModal();
  elements.noteTitle.value = 'Mật khẩu';
  elements.noteContent.value = '123456';

  notes.closeModal();
  assert.equal(elements.noteUnsavedModal.classList.contains('hidden'), false);

  notes.confirmSaveAndClose();
  assert.equal(elements.noteUnsavedModal.classList.contains('hidden'), true);
  assert.equal(app.saveCalls, 1);
  assert.equal(app.data.notes.length, 1);
  assert.equal(app.data.notes[0].title, 'Mật khẩu');
});

test('confirmDiscardAndClose ("Không Lưu") discards changes without saving', () => {
  const { app, notes, elements } = setupNotes();
  notes.openModal();
  elements.noteTitle.value = 'Nháp';
  elements.noteContent.value = 'Không lưu';

  notes.closeModal();
  notes.confirmDiscardAndClose();
  assert.equal(elements.noteUnsavedModal.classList.contains('hidden'), true);
  assert.equal(app.saveCalls, 0);
  assert.equal(app.data.notes.length, 0);
});

test('dismissUnsavedDialog ("Exit") closes warning dialog and keeps editing note modal open', () => {
  const { app, notes, elements } = setupNotes();
  notes.openModal();
  elements.noteTitle.value = 'Đang viết dở';

  notes.closeModal();
  assert.equal(elements.noteUnsavedModal.classList.contains('hidden'), false);

  notes.dismissUnsavedDialog();
  assert.equal(elements.noteUnsavedModal.classList.contains('hidden'), true);
  assert.equal(elements.noteModal.classList.contains('hidden'), false);
  assert.equal(app.saveCalls, 0);
});

test('togglePin prioritizes pinned notes at the top even if older than unpinned notes', () => {
  const { app, notes, elements } = setupNotes();
  app.data.notes = [
    { id: 'n1', title: 'Ghi chú cũ được ghim', content: 'A', pinned: false, updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'n2', title: 'Ghi chú mới hơn', content: 'B', pinned: false, updatedAt: '2026-12-18T00:00:00Z' }
  ];

  notes.render();
  assert.ok(elements.notesContainer.innerHTML.indexOf('Ghi chú mới hơn') < elements.notesContainer.innerHTML.indexOf('Ghi chú cũ được ghim'));

  notes.togglePin('n1');
  assert.equal(app.data.notes[0].pinned, true);
  assert.equal(app.saveCalls, 1);
  assert.ok(elements.notesContainer.innerHTML.indexOf('Ghi chú cũ được ghim') < elements.notesContainer.innerHTML.indexOf('Ghi chú mới hơn'));

  notes.togglePin('n1');
  assert.equal(app.data.notes[0].pinned, false);
  assert.ok(elements.notesContainer.innerHTML.indexOf('Ghi chú mới hơn') < elements.notesContainer.innerHTML.indexOf('Ghi chú cũ được ghim'));
});

test('reorderNote allows moving within pinned group and within unpinned group, but blocks cross-group moves', () => {
  const { app, notes } = setupNotes();
  app.data.notes = [
    { id: 'p1', title: 'Pin 1', content: '', pinned: true, sortOrder: 0, updatedAt: '2026-12-18T00:00:00Z' },
    { id: 'p2', title: 'Pin 2', content: '', pinned: true, sortOrder: 1, updatedAt: '2026-12-17T00:00:00Z' },
    { id: 'u1', title: 'Normal 1', content: '', pinned: false, sortOrder: 0, updatedAt: '2026-12-18T00:00:00Z' },
    { id: 'u2', title: 'Normal 2', content: '', pinned: false, sortOrder: 1, updatedAt: '2026-12-17T00:00:00Z' }
  ];

  // Reorder pinned with pinned -> allowed
  assert.equal(notes.reorderNote('p2', 'p1'), true);
  assert.deepEqual(Array.from(notes.getSortedNotes(), n => n.id), ['p2', 'p1', 'u1', 'u2']);

  // Reorder unpinned with unpinned -> allowed
  assert.equal(notes.reorderNote('u2', 'u1'), true);
  assert.deepEqual(Array.from(notes.getSortedNotes(), n => n.id), ['p2', 'p1', 'u2', 'u1']);

  // Reorder pinned with unpinned -> blocked!
  const savesBefore = app.saveCalls;
  assert.equal(notes.reorderNote('p2', 'u2'), false);
  assert.equal(notes.reorderNote('u1', 'p1'), false);
  assert.equal(app.saveCalls, savesBefore);
  assert.deepEqual(Array.from(notes.getSortedNotes(), n => n.id), ['p2', 'p1', 'u2', 'u1']);
});
