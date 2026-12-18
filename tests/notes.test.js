const test = require('node:test');
const assert = require('node:assert/strict');
const { createMockElement, createSandbox, loadScripts } = require('./helpers/loadScript');

function setupNotes({ confirmResult = true } = {}) {
  const confirmCalls = [];
  const elements = {
    notesContainer: createMockElement('notesContainer'),
    noteModal: createMockElement('noteModal', { classes: ['hidden'] }),
    noteId: createMockElement('noteId'),
    noteTitle: { ...createMockElement('noteTitle'), focus() {} },
    noteContent: createMockElement('noteContent'),
    noteSensitive: createMockElement('noteSensitive', { checked: false }),
    deleteNoteBtn: createMockElement('deleteNoteBtn', { classes: ['hidden'] }),
    appToast: createMockElement('appToast', { classes: ['hidden'] })
  };

  const ctx = createSandbox({
    elements,
    confirm: (msg) => {
      confirmCalls.push(msg);
      return confirmResult;
    }
  });
  loadScripts(ctx, ['js/utils.js', 'js/modules/notes.js']);

  const app = {
    data: { notes: [] },
    saveCalls: 0,
    save() { this.saveCalls++; }
  };
  ctx.app = app;
  const notes = new ctx.NotesModule(app);
  app.notes = notes;
  return { ctx, app, notes, elements, confirmCalls };
}

test('NotesModule.closeModal closes without confirm when there are no unsaved changes', () => {
  const { notes, elements, confirmCalls } = setupNotes();
  notes.openModal();
  assert.equal(elements.noteModal.classList.contains('hidden'), false);
  assert.equal(notes.hasUnsavedChanges(), false);

  notes.closeModal();
  assert.equal(confirmCalls.length, 0);
});

test('NotesModule.closeModal asks and saves when user clicks OK on unsaved note', () => {
  const { app, notes, elements, confirmCalls } = setupNotes({ confirmResult: true });
  notes.openModal();
  elements.noteTitle.value = 'Ghi chú mới';
  elements.noteContent.value = 'Nội dung chưa lưu';
  assert.equal(notes.hasUnsavedChanges(), true);

  notes.closeModal();
  assert.equal(confirmCalls.length, 1);
  assert.equal(app.saveCalls, 1);
  assert.equal(app.data.notes.length, 1);
  assert.equal(app.data.notes[0].title, 'Ghi chú mới');
});

test('NotesModule.closeModal asks and discards when user clicks Cancel on unsaved note', () => {
  const { app, notes, elements, confirmCalls } = setupNotes({ confirmResult: false });
  notes.openModal();
  elements.noteTitle.value = 'Ghi chú nháp';
  elements.noteContent.value = 'Bỏ qua';

  notes.closeModal();
  assert.equal(confirmCalls.length, 1);
  assert.equal(app.saveCalls, 0);
  assert.equal(app.data.notes.length, 0);
});

test('NotesModule.closeModal does nothing when modal is already hidden', () => {
  const { notes, confirmCalls } = setupNotes();
  notes.closeModal();
  assert.equal(confirmCalls.length, 0);
});
