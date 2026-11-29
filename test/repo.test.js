import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createNotesRepo } from '../src/notes/repo.js';
import { createConversationsRepo } from '../src/conversations/repo.js';

const buffer = (text) => Buffer.from(text, 'utf8');

function setup() {
  const db = openDatabase(':memory:');
  return { db, notes: createNotesRepo(db), conversations: createConversationsRepo(db) };
}

test('notes are created, listed and deleted', async () => {
  const { notes } = setup();
  const note = await notes.create({
    title: 'Cell Biology',
    filename: 'cell.txt',
    mimetype: 'text/plain',
    buffer: buffer('The nucleus stores DNA.'),
    content: 'The nucleus stores DNA.',
  });

  assert.equal(note.title, 'Cell Biology');
  assert.equal(note.charCount, 'The nucleus stores DNA.'.length);
  assert.equal((await notes.list()).length, 1);
  assert.equal((await notes.get(note.id)).content, 'The nucleus stores DNA.');

  assert.equal(await notes.remove(note.id), true);
  assert.equal((await notes.list()).length, 0);
  assert.equal(await notes.get(note.id), null);
});

test('full-text search finds the note holding the term', async () => {
  const { notes } = setup();
  const bio = await notes.create({
    title: 'Biology',
    filename: 'bio.txt',
    mimetype: 'text/plain',
    buffer: buffer('Glycolysis splits glucose into pyruvate.'),
    content: 'Glycolysis splits glucose into pyruvate.',
  });
  await notes.create({
    title: 'History',
    filename: 'hist.txt',
    mimetype: 'text/plain',
    buffer: buffer('The treaty was signed in 1648.'),
    content: 'The treaty was signed in 1648.',
  });

  const results = await notes.search('glucose');
  assert.equal(results.length, 1);
  assert.equal(results[0].noteId, bio.id);
  assert.match(results[0].text, /Glycolysis/);
});

test('re-indexing replaces old chunks when content changes', async () => {
  const { notes, db } = setup();
  const note = await notes.create({
    title: 'Physics',
    filename: 'phys.txt',
    mimetype: 'text/plain',
    buffer: buffer('Newton described gravity.'),
    content: 'Newton described gravity.',
  });

  await notes.updateContent(note.id, 'Einstein described spacetime curvature.');
  assert.equal((await notes.search('gravity')).length, 0);
  assert.equal((await notes.search('spacetime')).length, 1);

  const chunkCount = (await db.prepare('SELECT COUNT(*) AS n FROM note_chunks').get()).n;
  assert.equal(chunkCount, 1);
});

test('deleting a note removes its chunks and search index rows', async () => {
  const { notes, db } = setup();
  const note = await notes.create({
    title: 'Chem',
    filename: 'chem.txt',
    mimetype: 'text/plain',
    buffer: buffer('Covalent bonds share electrons.'),
    content: 'Covalent bonds share electrons.',
  });
  await notes.remove(note.id);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM note_chunks').get()).n, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM note_chunks_fts').get()).n, 0);
});

test('conversations keep their messages in order', async () => {
  const { conversations } = setup();
  const conversation = await conversations.create({ title: 'First session', model: 'test/model' });
  await conversations.addMessage(conversation.id, 'user', 'What is entropy?');
  await conversations.addMessage(conversation.id, 'assistant', 'A measure of disorder.');

  const loaded = await conversations.get(conversation.id);
  assert.deepEqual(
    loaded.messages.map((m) => [m.role, m.content]),
    [
      ['user', 'What is entropy?'],
      ['assistant', 'A measure of disorder.'],
    ],
  );
  assert.equal((await conversations.list())[0].messageCount, 2);
  assert.deepEqual(
    (await conversations.recentMessages(conversation.id, 1)).map((m) => m.content),
    ['A measure of disorder.'],
  );
});

test('deleting a conversation cascades to its messages', async () => {
  const { conversations, db } = setup();
  const conversation = await conversations.create({});
  await conversations.addMessage(conversation.id, 'user', 'hi');
  await conversations.remove(conversation.id);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM messages').get()).n, 0);
});
