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
