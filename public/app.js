import { renderMarkdown } from './markdown.js';

const state = {
  conversationId: null,
  model: null,
  models: [],
  notes: [],
  sending: false,
  abortController: null,
  attachments: [],
  currentNote: null,
  lightboxIndex: 0,
};

const el = {
  shell: document.getElementById('app-shell'),
  scrim: document.getElementById('sidebar-scrim'),
  sidebar: document.getElementById('sidebar'),
  toggleSidebar: document.getElementById('toggle-sidebar'),
  closeSidebar: document.getElementById('close-sidebar'),
  themeToggle: document.getElementById('theme-toggle'),
  newChat: document.getElementById('new-chat'),
  fileInput: document.getElementById('file-input'),
  noteList: document.getElementById('note-list'),
  conversationList: document.getElementById('conversation-list'),
  modelInput: document.getElementById('model-input'),
  modelToggle: document.getElementById('model-toggle'),
  modelDropdown: document.getElementById('model-dropdown'),
  modelCombobox: document.getElementById('model-combobox'),
  topbarModelPill: document.getElementById('topbar-model-pill'),
  topbarModelName: document.getElementById('topbar-model-name'),
  keyDot: document.getElementById('key-dot'),
  keyStatus: document.getElementById('key-status'),
  title: document.getElementById('conversation-title'),
  dropOverlay: document.getElementById('drop-overlay'),
  messages: document.getElementById('messages'),
  empty: document.getElementById('empty-state'),
  librarySummary: document.getElementById('library-summary'),
  chatAttachments: document.getElementById('chat-attachments'),
  composer: document.getElementById('composer'),
  chatImageInput: document.getElementById('chat-image-input'),
  attachImageBtn: document.getElementById('attach-image-btn'),
  input: document.getElementById('input'),
  send: document.getElementById('send'),
  stopStream: document.getElementById('stop-stream'),
  toast: document.getElementById('toast'),
  noteDialog: document.getElementById('note-dialog'),
  noteTitle: document.getElementById('note-title'),
  noteRerunVision: document.getElementById('note-rerun-vision'),
  noteMeta: document.getElementById('note-meta'),
  noteTabPreview: document.getElementById('note-tab-preview'),
  noteTabRaw: document.getElementById('note-tab-raw'),
  notePages: document.getElementById('note-pages'),
  notePreview: document.getElementById('note-preview'),
  noteContent: document.getElementById('note-content'),
  noteSave: document.getElementById('note-save'),
  noteDelete: document.getElementById('note-delete'),
  lightboxDialog: document.getElementById('lightbox-dialog'),
  lightboxPrev: document.getElementById('lightbox-prev'),
  lightboxNext: document.getElementById('lightbox-next'),
  lightboxTitle: document.getElementById('lightbox-title'),
  lightboxOpenRaw: document.getElementById('lightbox-open-raw'),
  lightboxClose: document.getElementById('lightbox-close'),
  lightboxImg: document.getElementById('lightbox-img'),
  lightboxDesc: document.getElementById('lightbox-desc'),
};

async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    ...options,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(message, isError = false) {
  el.toast.textContent = message;
  el.toast.classList.toggle('error', isError);
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), 4200);
}

/* ---------- theme & sidebar ---------- */

function initTheme() {
  const saved = localStorage.getItem('study-ai-theme');
  const preferred = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = saved || preferred;
}

el.themeToggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('study-ai-theme', next);
});

function setMobileSidebar(open) {
  el.sidebar.classList.toggle('open', open);
  el.scrim.hidden = !open;
}

el.toggleSidebar.addEventListener('click', () => {
  if (window.innerWidth <= 880) {
    setMobileSidebar(!el.sidebar.classList.contains('open'));
  } else {
    el.shell.classList.toggle('sidebar-collapsed');
  }
});

el.closeSidebar.addEventListener('click', () => setMobileSidebar(false));
el.scrim.addEventListener('click', () => setMobileSidebar(false));

/* ---------- notes ---------- */

function fileBadge(filename) {
  const ext = (filename.split('.').pop() || 'txt').toLowerCase();
  if (ext === 'pdf') return { label: 'PDF', cls: 'pdf' };
  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return { label: 'IMG', cls: 'img' };
  if (ext === 'docx') return { label: 'DOC', cls: 'doc' };
  if (['csv', 'json'].includes(ext)) return { label: ext.toUpperCase(), cls: 'data' };
  return { label: ext.slice(0, 4).toUpperCase(), cls: '' };
}

function updateLibrarySummary(notes) {
  if (!notes.length) {
    el.librarySummary.textContent = 'No study materials uploaded yet';
    return;
  }
  const totalPages = notes.reduce((sum, n) => sum + (n.pageCount || 0), 0);
  const described = notes.filter((n) => n.visionStatus === 'done').length;
  const parts = [`${notes.length} material${notes.length === 1 ? '' : 's'} indexed`];
  if (totalPages) parts.push(`${totalPages} visual page${totalPages === 1 ? '' : 's'}`);
  if (described) parts.push(`${described} diagram-ready`);
  el.librarySummary.textContent = parts.join(' · ');
}

async function loadNotes() {
  const { notes } = await api('/notes');
  state.notes = notes;
  updateLibrarySummary(notes);
  el.noteList.innerHTML = '';

  if (!notes.length) {
    el.noteList.innerHTML = '<li class="empty-list-hint">Drop files anywhere to upload.</li>';
    return;
  }

  for (const note of notes) {
    const badge = fileBadge(note.filename);
    const li = document.createElement('li');
    li.className = 'note-item';
    li.innerHTML = `
      <span class="file-badge ${badge.cls}">${badge.label}</span>
      <div class="item-text">
        <span class="item-title"></span>
        <span class="item-meta"></span>
      </div>
      <button type="button" class="delete" title="Delete note" aria-label="Delete note">✕</button>`;
    li.querySelector('.item-title').textContent = note.title;

    const meta = li.querySelector('.item-meta');
    const metaParts = [formatBytes(note.sizeBytes)];
    if (note.pageCount) metaParts.push(`${note.pageCount}p`);
    if (note.visionStatus === 'failed') {
      metaParts.push('vision failed');
      meta.classList.add('warn');
    }
    meta.textContent = metaParts.join(' · ');

    li.addEventListener('click', () => openNote(note.id));
    li.querySelector('.delete').addEventListener('click', async (event) => {
      event.stopPropagation();
      if (!confirm(`Delete "${note.title}"?`)) return;
      await api(`/notes/${note.id}`, { method: 'DELETE' });
      toast('Note deleted.');
      loadNotes();
    });
    el.noteList.append(li);
  }
}

function setNoteTab(mode) {
  const isPreview = mode === 'preview';
  el.noteTabPreview.classList.toggle('active', isPreview);
  el.noteTabRaw.classList.toggle('active', !isPreview);
  el.noteTabPreview.setAttribute('aria-selected', String(isPreview));
  el.noteTabRaw.setAttribute('aria-selected', String(!isPreview));
  if (isPreview) {
    el.notePreview.innerHTML = renderMarkdown(el.noteContent.value || '*No extracted text yet.*');
    enhanceRichContent(el.notePreview);
  }
  el.notePreview.hidden = !isPreview;
  el.noteContent.hidden = isPreview;
}

el.noteTabPreview.addEventListener('click', () => setNoteTab('preview'));
el.noteTabRaw.addEventListener('click', () => setNoteTab('raw'));

async function openNote(id) {
  const { note } = await api(`/notes/${id}`);
  populateNoteDialog(note);
  setNoteTab('preview');
  el.noteDialog.showModal();
}

function populateNoteDialog(note) {
  state.currentNote = note;
  el.noteTitle.value = note.title;
  el.noteContent.value = note.content;
  el.noteMeta.textContent = [
    note.filename,
    formatBytes(note.sizeBytes),
    `${note.charCount.toLocaleString()} chars`,
    note.pageCount ? `${note.pageCount} page${note.pageCount === 1 ? '' : 's'}` : null,
    visionText(note),
  ]
    .filter(Boolean)
    .join(' · ');

  el.noteRerunVision.hidden = !note.pageCount;
  renderPageStrip(note);
  el.noteDialog.dataset.id = note.id;
  if (!el.notePreview.hidden) {
    el.notePreview.innerHTML = renderMarkdown(note.content || '*No extracted text yet.*');
    enhanceRichContent(el.notePreview);
  }
}

function renderPageStrip(note) {
  el.notePages.innerHTML = '';
  if (!note.pageCount) {
    el.notePages.hidden = true;
    return;
  }
  for (const page of note.pages ?? []) {
    const figure = document.createElement('figure');
    figure.className = 'page-thumb';
    const img = document.createElement('img');
    img.src = `/api/notes/${note.id}/pages/${page.idx}`;
    img.alt = `Page ${page.idx + 1}`;
    img.loading = 'lazy';
    img.addEventListener('click', () => openLightbox(page.idx));
    figure.append(img);
    const caption = document.createElement('figcaption');
    caption.textContent = `Page ${page.idx + 1}`;
    figure.append(caption);
    el.notePages.append(figure);
  }
  el.notePages.hidden = false;
}

function openLightbox(idx) {
  const note = state.currentNote;
  if (!note?.pages?.length) return;
  const clamped = Math.max(0, Math.min(idx, note.pages.length - 1));
  state.lightboxIndex = clamped;
  const page = note.pages[clamped];
  const src = `/api/notes/${note.id}/pages/${page.idx}`;
  el.lightboxImg.src = src;
  el.lightboxImg.alt = `${note.title} — Page ${page.idx + 1}`;
  el.lightboxOpenRaw.href = src;
  el.lightboxTitle.textContent = `${note.title} — Page ${page.idx + 1} of ${note.pages.length}`;
  el.lightboxPrev.disabled = clamped === 0;
  el.lightboxNext.disabled = clamped === note.pages.length - 1;
  el.lightboxDesc.innerHTML = renderMarkdown(
    page.description || '*No visual description recorded for this page yet. Click "Re-read diagrams" to analyze it.*',
  );
  enhanceRichContent(el.lightboxDesc);
  if (!el.lightboxDialog.open) el.lightboxDialog.showModal();
}

el.lightboxPrev.addEventListener('click', () => openLightbox(state.lightboxIndex - 1));
el.lightboxNext.addEventListener('click', () => openLightbox(state.lightboxIndex + 1));
el.lightboxClose.addEventListener('click', () => el.lightboxDialog.close());

el.noteRerunVision.addEventListener('click', async () => {
  const id = el.noteDialog.dataset.id;
  if (!id) return;
  el.noteRerunVision.disabled = true;
  const label = el.noteRerunVision.querySelector('span');
  const prevText = label.textContent;
  label.textContent = 'Reading diagrams…';
  try {
    const { note, error } = await api(`/notes/${id}/vision`, { method: 'POST' });
    populateNoteDialog(note);
    loadNotes();
    if (error) {
      toast(`Vision finished with warning: ${error}`, true);
    } else {
      toast(`Updated visual reading for "${note.title}".`);
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    label.textContent = prevText;
    el.noteRerunVision.disabled = false;
  }
});

function visionText(note) {
  if (note.visionStatus === 'done') return 'diagrams indexed';
  if (note.visionStatus === 'partial') return 'some pages indexed';
  if (note.visionStatus === 'failed') return 'diagram reading failed';
  return null;
}

el.noteSave.addEventListener('click', async () => {
  const id = el.noteDialog.dataset.id;
  try {
    const { note } = await api(`/notes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: el.noteTitle.value, content: el.noteContent.value }),
    });
    toast(`Saved "${note.title}".`);
    el.noteDialog.close();
    loadNotes();
  } catch (error) {
    toast(error.message, true);
  }
});

el.noteDelete.addEventListener('click', async () => {
  const id = el.noteDialog.dataset.id;
  if (!confirm('Delete this note?')) return;
  await api(`/notes/${id}`, { method: 'DELETE' });
  el.noteDialog.close();
  toast('Note deleted.');
  loadNotes();
});

async function uploadFiles(files) {
  for (const file of files) {
    const body = new FormData();
    body.append('file', file);
    body.append('vision', 'auto');
    toast(`Indexing ${file.name} and reading diagrams…`);
    try {
      const { note, vision, truncated, totalPages } = await api('/notes', { method: 'POST', body });
      const longNote = truncated ? ` First ${note.pageCount} of ${totalPages} pages were read.` : '';
      if (vision?.error) {
        toast(`Added "${note.title}", but diagram reading failed: ${vision.error}${longNote}`, true);
      } else if (note.visionStatus === 'done') {
        toast(`Indexed "${note.title}" — ${note.pageCount} visual page${note.pageCount === 1 ? '' : 's'} read.${longNote}`);
      } else {
        toast(`Added "${note.title}" (${note.charCount.toLocaleString()} chars).${longNote}`);
      }
    } catch (error) {
      toast(error.message, true);
    }
  }
  loadNotes();
}

el.fileInput.addEventListener('change', (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  if (files.length) uploadFiles(files);
});

let dragDepth = 0;
document.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  dragDepth += 1;
  el.dropOverlay.hidden = false;
});

document.addEventListener('dragover', (event) => {
  if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
});

document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) el.dropOverlay.hidden = true;
});

document.addEventListener('drop', (event) => {
  dragDepth = 0;
  el.dropOverlay.hidden = true;
  if (!event.dataTransfer?.files?.length) return;
  event.preventDefault();
  uploadFiles([...event.dataTransfer.files]);
});

/* ---------- conversations ---------- */

async function loadConversations() {
  const { conversations } = await api('/conversations');
  el.conversationList.innerHTML = '';

  if (!conversations.length) {
    el.conversationList.innerHTML = '<li class="empty-list-hint">No sessions yet.</li>';
    return;
  }

  for (const conversation of conversations) {
    const li = document.createElement('li');
    li.className = 'conversation-item';
    if (conversation.id === state.conversationId) li.classList.add('active');
    li.innerHTML = `
      <div class="item-text">
        <span class="item-title"></span>
        <span class="item-meta"></span>
      </div>
      <button type="button" class="delete" title="Delete session" aria-label="Delete session">✕</button>`;
    li.querySelector('.item-title').textContent = conversation.title;
    li.querySelector('.item-meta').textContent = `${conversation.messageCount} msgs · ${formatDate(conversation.updatedAt)}`;
    li.addEventListener('click', () => openConversation(conversation.id));
    li.querySelector('.delete').addEventListener('click', async (event) => {
      event.stopPropagation();
      if (!confirm(`Delete "${conversation.title}"?`)) return;
      await api(`/conversations/${conversation.id}`, { method: 'DELETE' });
      if (state.conversationId === conversation.id) newConversation();
      loadConversations();
    });
    el.conversationList.append(li);
  }
}

async function openConversation(id) {
  if (state.sending) return;
  const { conversation } = await api(`/conversations/${id}`);
  state.conversationId = conversation.id;
  if (conversation.model) setDisplayedModel(conversation.model);
  el.title.textContent = conversation.title;
  el.messages.innerHTML = '';
  for (const message of conversation.messages) {
    appendMessage(message.role, message.content);
  }
  el.messages.scrollTop = el.messages.scrollHeight;
  setMobileSidebar(false);
  loadConversations();
}

function newConversation() {
  if (state.sending) return;
  state.conversationId = null;
  el.messages.innerHTML = '';
  el.messages.append(el.empty);
  el.title.textContent = 'New study session';
  el.input.focus();
  setMobileSidebar(false);
  loadConversations();
}

el.newChat.addEventListener('click', newConversation);

/* ---------- chat & image attachments ---------- */

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function addChatImages(files) {
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    if (state.attachments.length >= 4) {
      toast('Maximum 4 images per message.', true);
      break;
    }
    if (file.size > 4 * 1024 * 1024) {
      toast(`${file.name} is larger than 4 MB.`, true);
      continue;
    }
    const dataUrl = await readFileAsDataUrl(file);
    state.attachments.push({ name: file.name || 'screenshot.png', dataUrl });
  }
  renderAttachments();
}

function renderAttachments() {
  el.chatAttachments.innerHTML = '';
  el.chatAttachments.hidden = state.attachments.length === 0;
  state.attachments.forEach((att, idx) => {
    const chip = document.createElement('div');
    chip.className = 'att-chip';
    const img = document.createElement('img');
    img.src = att.dataUrl;
    img.alt = att.name;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'att-remove';
    btn.textContent = '×';
    btn.title = 'Remove image';
    btn.addEventListener('click', () => {
      state.attachments.splice(idx, 1);
      renderAttachments();
    });
    chip.append(img, btn);
    el.chatAttachments.append(chip);
  });
}

el.attachImageBtn.addEventListener('click', () => el.chatImageInput.click());
el.chatImageInput.addEventListener('change', (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  if (files.length) addChatImages(files);
});

el.input.addEventListener('paste', (event) => {
  const items = [...(event.clipboardData?.items ?? [])];
  const images = items.filter((item) => item.type.startsWith('image/')).map((item) => item.getAsFile()).filter(Boolean);
  if (images.length) {
    event.preventDefault();
    addChatImages(images);
  }
});

function appendMessage(role, content, { sources = [], attachments = [] } = {}) {
  el.empty?.remove();
  const wrapper = document.createElement('div');
  wrapper.className = `msg ${role}`;
  wrapper.innerHTML = `
    <div class="avatar" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H11v17H4.5A2.5 2.5 0 0 0 2 22V5.5Z" />
        <path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H13v17h6.5A2.5 2.5 0 0 1 22 22V5.5Z" />
      </svg>
    </div>
    <div class="bubble">
      <div class="msg-attachments-preview" hidden></div>
      <div class="body"></div>
      <div class="msg-meta-actions" hidden>
        <div class="sources"></div>
        <button type="button" class="copy-msg-btn">Copy</button>
      </div>
    </div>`;

  const preview = wrapper.querySelector('.msg-attachments-preview');
  if (attachments.length) {
    for (const att of attachments) {
      const img = document.createElement('img');
      img.src = att.dataUrl;
      img.alt = att.name;
      preview.append(img);
    }
    preview.hidden = false;
  }

  const body = wrapper.querySelector('.body');
  const metaActions = wrapper.querySelector('.msg-meta-actions');
  const chips = wrapper.querySelector('.sources');
  const copyBtn = wrapper.querySelector('.copy-msg-btn');

  let rawText = content;
  if (role === 'assistant') {
    body.innerHTML = renderMarkdown(content);
    enhanceRichContent(body);
    metaActions.hidden = !content;
  } else {
    body.textContent = content;
  }

  copyBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(rawText).catch(() => {});
    copyBtn.textContent = 'Copied';
    setTimeout(() => {
      copyBtn.textContent = 'Copy';
    }, 1500);
  });

  for (const source of sources) chips.append(sourceChip(source));
  el.messages.append(wrapper);
  el.messages.scrollTop = el.messages.scrollHeight;

  return {
    wrapper,
    body,
    chips,
    metaActions,
    setRaw(text) {
      rawText = text;
    },
  };
}

function sourceChip(source) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'source-chip';
  chip.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
    </svg>
    <span></span>`;
  chip.querySelector('span').textContent = source.title;
  chip.addEventListener('click', () => openNote(source.noteId));
  return chip;
}

/* ---------- interactive quiz widget ---------- */

function restoreLatexControlChars(value) {
  return String(value ?? '')
    .replace(/\f/g, '\\f')
    .replace(/\u0008/g, '\\b')
    .replace(/\t(?=[a-zA-Z])/g, '\\t')
    .replace(/\r(?=[a-zA-Z])/g, '\\r');
}

function tryParseQuiz(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/,\s*([\]}])/g, '$1');
  if (!cleaned.startsWith('{')) return null;

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    try {
      const escaped = cleaned.replace(/\\([^"\\/bfnrtu])/g, '\\\\$1');
      parsed = JSON.parse(escaped);
    } catch {
      return null;
    }
  }

  if (!parsed || !Array.isArray(parsed.questions) || !parsed.questions.length) return null;

  const questions = parsed.questions
    .filter((q) => q && typeof q.question === 'string' && q.question.trim())
    .map((q) => {
      const options = Array.isArray(q.options)
        ? q.options.map((o) => restoreLatexControlChars(String(o)))
        : null;
      let answer = q.answer;
      if (options && options.length) {
        if (typeof answer === 'string') {
          const letter = answer.trim().match(/^([A-Za-z])$/);
          if (letter) {
            const idx = letter[1].toUpperCase().charCodeAt(0) - 65;
            if (idx >= 0 && idx < options.length) answer = idx;
          } else {
            const idx = options.findIndex((o) => o.trim() === answer.trim());
            answer = idx >= 0 ? idx : 0;
          }
        }
        answer = Number.isInteger(answer) && answer >= 0 && answer < options.length ? answer : 0;
      } else {
        answer = restoreLatexControlChars(String(answer ?? ''));
      }
      return {
        question: restoreLatexControlChars(q.question),
        options,
        answer,
        explanation: restoreLatexControlChars(q.explanation ?? ''),
      };
    });

  if (!questions.length) return null;
  return {
    title: restoreLatexControlChars(parsed.title || 'Practice Quiz'),
    questions,
  };
}

function buildQuizBuildingCard(rawText) {
  const count = (String(rawText ?? '').match(/"question"\s*:/g) || []).length;
  const card = document.createElement('div');
  card.className = 'quiz-building';
  card.innerHTML = `
    <div class="quiz-building-left">
      <div class="thinking-dots"><span></span><span></span><span></span></div>
      <span>Building interactive quiz…</span>
    </div>
    <span class="quiz-building-count">${count ? `${count} question${count === 1 ? '' : 's'} drafted` : 'Preparing questions'}</span>`;
  return card;
}

function buildQuizCard(quiz) {
  const total = quiz.questions.length;
  const quizState = {
    index: 0,
    showSummary: false,
    // answers[i] = { selected: number | string, correct: boolean }
    answers: new Array(total).fill(null),
  };

  const card = document.createElement('div');
  card.className = 'quiz-card';

  const renderInlineMd = (text) => {
    const span = document.createElement('span');
    span.innerHTML = renderMarkdown(text);
    if (span.children.length === 1 && span.firstElementChild.tagName === 'P') {
      span.innerHTML = span.firstElementChild.innerHTML;
    }
    renderMathIn(span);
    return span;
  };

  function scoreCount() {
    let right = 0;
    let answered = 0;
    for (const a of quizState.answers) {
      if (a) {
        answered += 1;
        if (a.correct) right += 1;
      }
    }
    return { right, answered };
  }

  function render() {
    const { right, answered } = scoreCount();
    const pct = total ? Math.round((answered / total) * 100) : 0;

    card.innerHTML = `
      <header class="quiz-head">
        <div class="quiz-title-group">
          <span class="quiz-badge-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 11l3 3L22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
          </span>
          <h4 class="quiz-title"></h4>
        </div>
        <div class="quiz-head-right">
          <span class="quiz-score-pill">${right} / ${answered || total}</span>
          <button type="button" class="quiz-reset-btn">Reset</button>
        </div>
      </header>
      <div class="quiz-progress-track"><div class="quiz-progress-fill" style="width:${pct}%"></div></div>
      <div class="quiz-content-slot"></div>
      <footer class="quiz-foot">
        <div class="quiz-dots"></div>
        <div class="quiz-nav-btns">
          <button type="button" class="secondary-btn quiz-prev">Prev</button>
          <button type="button" class="primary-btn quiz-next"></button>
        </div>
      </footer>`;

    card.querySelector('.quiz-title').textContent = quiz.title;
    card.querySelector('.quiz-reset-btn').addEventListener('click', () => {
      quizState.index = 0;
      quizState.showSummary = false;
      quizState.answers = new Array(total).fill(null);
      render();
    });

    const dotsWrap = card.querySelector('.quiz-dots');
    quiz.questions.forEach((_, idx) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'quiz-dot-btn';
      dot.textContent = String(idx + 1);
      if (!quizState.showSummary && idx === quizState.index) dot.classList.add('active');
      const ans = quizState.answers[idx];
      if (ans) dot.classList.add(ans.correct ? 'correct' : 'wrong');
      dot.addEventListener('click', () => {
        quizState.showSummary = false;
        quizState.index = idx;
        render();
      });
      dotsWrap.append(dot);
    });

    const slot = card.querySelector('.quiz-content-slot');
    const prevBtn = card.querySelector('.quiz-prev');
    const nextBtn = card.querySelector('.quiz-next');

    if (quizState.showSummary) {
      const finalPct = total ? Math.round((right / total) * 100) : 0;
      const missed = quiz.questions
        .map((q, i) => ({ q, i, a: quizState.answers[i] }))
        .filter((x) => !x.a || !x.a.correct);

      slot.innerHTML = `
        <div class="quiz-summary">
          <div class="quiz-summary-score">${right} / ${total} (${finalPct}%)</div>
          <p class="quiz-summary-sub">${
            finalPct === 100
              ? 'Perfect score — you nailed every question.'
              : missed.length === 1
                ? '1 question to review.'
                : `${missed.length} questions to review.`
          }</p>
          <div class="quiz-summary-actions">
            ${missed.length ? '<button type="button" class="secondary-btn quiz-review-missed">Review missed</button>' : ''}
            ${missed.length ? '<button type="button" class="primary-btn quiz-ask-tutor">Explain missed questions</button>' : ''}
            <button type="button" class="secondary-btn quiz-retake">Retake quiz</button>
          </div>
        </div>`;

      prevBtn.disabled = false;
      prevBtn.addEventListener('click', () => {
        quizState.showSummary = false;
        quizState.index = total - 1;
        render();
      });
      nextBtn.hidden = true;

      slot.querySelector('.quiz-review-missed')?.addEventListener('click', () => {
        quizState.showSummary = false;
        quizState.index = missed[0].i;
        render();
      });
      slot.querySelector('.quiz-retake')?.addEventListener('click', () => {
        quizState.index = 0;
        quizState.showSummary = false;
        quizState.answers = new Array(total).fill(null);
        render();
      });
      slot.querySelector('.quiz-ask-tutor')?.addEventListener('click', () => {
        const list = missed.map((m) => `${m.i + 1}. ${m.q.question}`).join('\n');
        sendMessage(`Please walk me through why I missed these quiz questions step by step:\n${list}`);
      });
      return;
    }

    const q = quiz.questions[quizState.index];
    const currentAns = quizState.answers[quizState.index];
    const body = document.createElement('div');
    body.className = 'quiz-body';

    const meta = document.createElement('div');
    meta.className = 'quiz-q-meta';
    meta.textContent = `Question ${quizState.index + 1} of ${total}`;
    body.append(meta);

    const qEl = document.createElement('div');
    qEl.className = 'quiz-question';
    qEl.append(renderInlineMd(q.question));
    body.append(qEl);

    if (q.options && q.options.length) {
      const optsWrap = document.createElement('div');
      optsWrap.className = 'quiz-options';
      q.options.forEach((optText, optIdx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quiz-opt';
        const key = String.fromCharCode(65 + optIdx);

        const keySpan = document.createElement('span');
        keySpan.className = 'quiz-opt-key';
        keySpan.textContent = key;

        const textSpan = document.createElement('span');
        textSpan.className = 'quiz-opt-text';
        textSpan.append(renderInlineMd(optText));

        if (currentAns) {
          btn.disabled = true;
          if (optIdx === q.answer) {
            btn.classList.add('correct');
            keySpan.textContent = '✓';
          } else if (optIdx === currentAns.selected) {
            btn.classList.add('wrong');
            keySpan.textContent = '✕';
          }
        } else {
          btn.addEventListener('click', () => {
            quizState.answers[quizState.index] = {
              selected: optIdx,
              correct: optIdx === q.answer,
            };
            render();
          });
        }

        btn.append(keySpan, textSpan);
        optsWrap.append(btn);
      });
      body.append(optsWrap);
    } else {
      const freeBox = document.createElement('div');
      freeBox.className = 'quiz-free-box';
      const row = document.createElement('div');
      row.className = 'quiz-free-row';
      const input = document.createElement('input');
      input.className = 'quiz-free-input';
      input.placeholder = 'Type your answer…';
      input.value = currentAns?.selected ?? '';
      input.disabled = Boolean(currentAns);
      const checkBtn = document.createElement('button');
      checkBtn.type = 'button';
      checkBtn.className = 'secondary-btn';
      checkBtn.textContent = currentAns ? 'Checked' : 'Check answer';
      checkBtn.disabled = Boolean(currentAns);
      checkBtn.addEventListener('click', () => {
        quizState.answers[quizState.index] = {
          selected: input.value.trim(),
          correct: true,
          revealed: true,
        };
        render();
      });
      row.append(input, checkBtn);
      freeBox.append(row);

      if (currentAns) {
        const selfRow = document.createElement('div');
        selfRow.className = 'quiz-self-grade';
        const rightBtn = document.createElement('button');
        rightBtn.type = 'button';
        rightBtn.className = 'secondary-btn';
        rightBtn.textContent = 'Got it right';
        rightBtn.addEventListener('click', () => {
          quizState.answers[quizState.index] = { ...currentAns, correct: true };
          render();
        });
        const wrongBtn = document.createElement('button');
        wrongBtn.type = 'button';
        wrongBtn.className = 'secondary-btn';
        wrongBtn.textContent = 'Need review';
        wrongBtn.addEventListener('click', () => {
          quizState.answers[quizState.index] = { ...currentAns, correct: false };
          render();
        });
        selfRow.append(rightBtn, wrongBtn);
        freeBox.append(selfRow);
      }
      body.append(freeBox);
    }

    if (currentAns) {
      const exp = document.createElement('div');
      exp.className = `quiz-explanation ${currentAns.correct ? 'is-correct' : 'is-wrong'}`;
      const label = document.createElement('span');
      label.className = 'quiz-exp-label';
      if (q.options?.length) {
        label.textContent = currentAns.correct
          ? 'Correct!'
          : `Not quite — correct answer is ${String.fromCharCode(65 + q.answer)}`;
      } else {
        label.textContent = `Expected answer: ${q.answer}`;
      }
      exp.append(label);
      if (q.explanation) {
        const expText = document.createElement('div');
        expText.innerHTML = renderMarkdown(q.explanation);
        renderMathIn(expText);
        exp.append(expText);
      }
      body.append(exp);
    }

    slot.append(body);

    prevBtn.disabled = quizState.index === 0;
    prevBtn.addEventListener('click', () => {
      quizState.index -= 1;
      render();
    });

    const isLast = quizState.index === total - 1;
    nextBtn.textContent = isLast ? 'See results' : 'Next';
    nextBtn.addEventListener('click', () => {
      if (isLast) {
        quizState.showSummary = true;
      } else {
        quizState.index += 1;
      }
      render();
    });
  }

  render();
  return card;
}

function renderMathIn(container) {
  if (!window.katex) return;
  for (const node of container.querySelectorAll('.math-inline:not([data-rendered]), .math-display:not([data-rendered])')) {
    const tex = node.dataset.tex ?? '';
    const displayMode = node.classList.contains('math-display');
    try {
      window.katex.render(tex, node, { displayMode, throwOnError: false });
      node.dataset.rendered = '1';
    } catch {
      /* keep readable fallback */
    }
  }
}

function enhanceRichContent(container) {
  for (const table of container.querySelectorAll('table')) {
    if (table.parentElement?.classList.contains('table-scroll')) continue;
    const wrap = document.createElement('div');
    wrap.className = 'table-scroll';
    table.replaceWith(wrap);
    wrap.append(table);
  }
  for (const pre of container.querySelectorAll('pre')) {
    if (pre.parentElement?.classList.contains('code-block-wrap')) continue;
    const code = pre.querySelector('code');
    if (code?.classList.contains('language-quiz')) {
      if (code.dataset.open === '1') {
        pre.replaceWith(buildQuizBuildingCard(code.textContent));
        continue;
      }
      const quiz = tryParseQuiz(code.textContent);
      if (quiz) {
        pre.replaceWith(buildQuizCard(quiz));
        continue;
      }
    }
    const langMatch = code?.className.match(/language-([\w-]+)/);
    const wrap = document.createElement('div');
    wrap.className = 'code-block-wrap';
    const head = document.createElement('div');
    head.className = 'code-block-head';
    head.innerHTML = `<span>${langMatch ? langMatch[1] : 'code'}</span><button type="button" class="code-copy-btn">Copy</button>`;
    head.querySelector('.code-copy-btn').addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      await navigator.clipboard.writeText(code?.textContent ?? '').catch(() => {});
      btn.textContent = 'Copied';
      setTimeout(() => {
        btn.textContent = 'Copy';
      }, 1500);
    });
    pre.replaceWith(wrap);
    wrap.append(head, pre);
  }
  for (const chip of container.querySelectorAll('.followup-chip:not([data-bound])')) {
    chip.dataset.bound = '1';
    chip.insertAdjacentHTML(
      'afterbegin',
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>',
    );
    chip.addEventListener('click', () => {
      const query = (chip.dataset.query || chip.textContent || '').trim();
      if (!query || state.sending) return;
      sendMessage(query);
    });
  }
  renderMathIn(container);
}

window.addEventListener('load', () => renderMathIn(document));

/**
 * Incrementally patch rendered Markdown blocks so completed paragraphs, math,
 * quizzes, and tables never flash/reflow while streaming, and new blocks animate in.
 */
function patchMarkdownDom(container, html, isStreaming) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const incoming = [...tpl.content.children];

  while (container.children.length > incoming.length) {
    container.lastElementChild.remove();
  }

  for (let i = 0; i < incoming.length; i += 1) {
    const nextEl = incoming[i];
    const sig = nextEl.outerHTML;
    const existing = container.children[i];

    if (existing && existing.dataset.blockSig === sig) {
      existing.classList.toggle('stream-active', isStreaming && i === incoming.length - 1);
      continue;
    }

    const holder = document.createElement('div');
    holder.append(nextEl);
    enhanceRichContent(holder);
    const renderedEl = holder.firstElementChild;
    renderedEl.dataset.blockSig = sig;
    if (!existing) renderedEl.classList.add('stream-block-in');
    if (isStreaming && i === incoming.length - 1 && !renderedEl.classList.contains('quiz-card')) {
      renderedEl.classList.add('stream-active');
    }

    if (existing) {
      existing.replaceWith(renderedEl);
    } else {
      container.append(renderedEl);
    }
    renderMathIn(renderedEl);
  }
}

/**
 * Hold back revealing incomplete inline/display LaTeX or <FollowUp .../> tags
 * mid-token so raw syntax does not flash on screen while streaming.
 */
function safeRevealLength(target, candidateLen, streamEnded) {
  if (streamEnded || candidateLen >= target.length) return target.length;
  const slice = target.slice(0, candidateLen);
  const partialFollowUp = slice.match(/<F(?:o(?:l(?:l(?:o(?:w(?:U(?:p)?)?)?)?)?)?)?$/);
  if (partialFollowUp && target.length - partialFollowUp.index < 500) {
    return partialFollowUp.index;
  }
  const lastFollowUp = slice.lastIndexOf('<FollowUp');
  if (lastFollowUp !== -1 && slice.indexOf('/>', lastFollowUp) === -1) {
    const closeIdx = target.indexOf('/>', lastFollowUp);
    if (closeIdx !== -1) return closeIdx + 2;
    if (target.length - lastFollowUp < 500) return lastFollowUp;
  }
  const lastDouble = slice.lastIndexOf('$$');
  const openDouble = (slice.match(/\$\$/g) || []).length % 2 === 1;
  if (openDouble && target.length - lastDouble < 180) {
    return lastDouble;
  }
  const tail = slice.slice(Math.max(0, lastDouble + 2));
  const lineStart = tail.lastIndexOf('\n') + 1;
  const currentLine = tail.slice(lineStart);
  const unescapedDollars = currentLine.match(/(^|[^\\])\$/g) || [];
  if (unescapedDollars.length % 2 === 1) {
    const idx = slice.lastIndexOf('$');
    if (idx !== -1 && target.length - idx < 120) return idx;
  }
  return candidateLen;
}

function isNearBottom() {
  return el.messages.scrollHeight - el.messages.scrollTop - el.messages.clientHeight < 140;
}

function createStreamAnimator(reply) {
  let target = '';
  let shown = 0;
  let ended = false;
  let aborted = false;
  let rafId = null;
  let onComplete = null;

  function renderSlice(len, streaming) {
    const text = target.slice(0, len);
    if (!text) return;
    patchMarkdownDom(reply.body, renderMarkdown(text), streaming);
    reply.setRaw(text);
    if (isNearBottom()) {
      el.messages.scrollTop = el.messages.scrollHeight;
    }
  }

  function step() {
    rafId = null;
    if (aborted) return;

    const remaining = target.length - shown;
    if (remaining > 0) {
      const rate = remaining > 140 ? Math.ceil(remaining / 7) : remaining > 35 ? Math.ceil(remaining / 11) : 2;
      let next = Math.min(target.length, shown + rate);
      if (next < target.length && rate <= 6) {
        const boundary = target.slice(next, next + 5).search(/[\s.,!?;:\n]/);
        if (boundary > 0) next += boundary;
      }
      const safe = safeRevealLength(target, next, ended);
      if (safe > shown) {
        shown = safe;
        renderSlice(shown, true);
      } else if (ended) {
        shown = target.length;
        renderSlice(shown, true);
      }
    }

    if (shown < target.length || !ended) {
      rafId = requestAnimationFrame(step);
    } else {
      reply.wrapper.classList.remove('streaming');
      for (const node of reply.body.querySelectorAll('.stream-active')) {
        node.classList.remove('stream-active');
      }
      onComplete?.();
    }
  }

  return {
    push(chunk) {
      target += chunk;
      if (!rafId && !aborted) rafId = requestAnimationFrame(step);
    },
    finish(finalFallback) {
      if (!target && finalFallback) target = finalFallback;
      ended = true;
      return new Promise((resolve) => {
        if (aborted) {
          resolve();
          return;
        }
        onComplete = resolve;
        if (!rafId) rafId = requestAnimationFrame(step);
      });
    },
    abort() {
      aborted = true;
      if (rafId) cancelAnimationFrame(rafId);
      reply.wrapper.classList.remove('streaming');
      for (const node of reply.body.querySelectorAll('.stream-active')) {
        node.classList.remove('stream-active');
      }
    },
  };
}

async function sendMessage(text) {
  const trimmed = text.trim();
  const images = [...state.attachments];
  if ((!trimmed && !images.length) || state.sending) return;

  state.sending = true;
  state.abortController = new AbortController();
  el.send.hidden = true;
  el.stopStream.hidden = false;

  el.input.value = '';
  resizeInput();
  state.attachments = [];
  renderAttachments();

  const displayQuestion = trimmed || 'Analyze the attached image(s).';
  appendMessage('user', displayQuestion, { attachments: images });
  const reply = appendMessage('assistant', '');
  reply.wrapper.classList.add('streaming');
  reply.body.innerHTML = `
    <div class="thinking-pill" aria-label="Thinking">
      <div class="thinking-dots"><span></span><span></span><span></span></div>
      <span>Analyzing notes…</span>
    </div>`;

  const animator = createStreamAnimator(reply);

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: state.abortController.signal,
      body: JSON.stringify({
        conversationId: state.conversationId,
        message: trimmed,
        model: state.model,
        images: images.map((i) => ({ name: i.name, dataUrl: i.dataUrl })),
      }),
    });

    if (!response.ok || !response.body) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `Request failed (${response.status})`);
    }

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    let gotFirstDelta = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = /^event: (.+)$/m.exec(raw)?.[1];
        const payload = /^data: (.+)$/m.exec(raw)?.[1];
        if (!event || !payload) continue;
        const data = JSON.parse(payload);

        if (event === 'meta') {
          const isNew = state.conversationId !== data.conversationId;
          state.conversationId = data.conversationId;
          el.title.textContent = data.title;
          for (const source of data.sources ?? []) reply.chips.append(sourceChip(source));
          reply.metaActions.hidden = false;
          if (isNew) loadConversations();
        } else if (event === 'delta') {
          if (!gotFirstDelta) {
            gotFirstDelta = true;
            reply.body.innerHTML = '';
          }
          animator.push(data.text);
        } else if (event === 'done') {
          if (!gotFirstDelta && data.message?.content) {
            reply.body.innerHTML = '';
          }
          await animator.finish(data.message?.content || '');
          reply.metaActions.hidden = false;
          if (data.message?.content) loadConversations();
        } else if (event === 'error') {
          throw new Error(data.error);
        }
      }
    }
  } catch (error) {
    animator.abort();
    if (error.name === 'AbortError') {
      toast('Generation stopped.');
    } else {
      reply.body.innerHTML = `<p class="error-text">⚠ ${escapeText(error.message)}</p>`;
      toast(error.message, true);
    }
  } finally {
    reply.wrapper.classList.remove('streaming');
    state.sending = false;
    state.abortController = null;
    el.stopStream.hidden = true;
    el.send.hidden = false;
    el.input.focus();
  }
}

el.stopStream.addEventListener('click', () => state.abortController?.abort());

el.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  sendMessage(el.input.value);
});

el.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage(el.input.value);
  }
});

el.input.addEventListener('input', resizeInput);

function resizeInput() {
  el.input.style.height = 'auto';
  el.input.style.height = `${Math.min(el.input.scrollHeight, 200)}px`;
}

document.querySelectorAll('.suggestions button').forEach((button) => {
  button.addEventListener('click', () => {
    el.input.value = button.dataset.prompt;
    sendMessage(button.dataset.prompt);
  });
});

/* ---------- settings & searchable model picker ---------- */

function setDisplayedModel(modelId) {
  state.model = modelId;
  el.modelInput.value = modelId || '';
  el.topbarModelName.textContent = modelId || 'Default model';
}

function renderModelDropdown(filter = '') {
  const q = filter.trim().toLowerCase();
  const matches = state.models
    .filter((m) => !q || m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q))
    .slice(0, 60);

  el.modelDropdown.innerHTML = '';
  if (!matches.length) {
    el.modelDropdown.innerHTML = '<div class="empty-list-hint">No matching catalog models. Press Enter to use custom ID.</div>';
    return;
  }

  for (const model of matches) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'model-option';
    if (model.id === state.model) btn.classList.add('selected');
    btn.innerHTML = `
      <div class="model-option-main">
        <span class="model-option-label"></span>
        <span class="model-option-id"></span>
      </div>
      ${model.vision ? '<span class="model-option-vision">Vision</span>' : ''}`;
    btn.querySelector('.model-option-label').textContent = model.label;
    btn.querySelector('.model-option-id').textContent = model.id;
    btn.addEventListener('click', () => {
      el.modelDropdown.hidden = true;
      el.modelInput.setAttribute('aria-expanded', 'false');
      applyModel(model.id);
    });
    el.modelDropdown.append(btn);
  }
}

function openModelDropdown(filter = '') {
  if (!state.models.length) return;
  renderModelDropdown(filter);
  el.modelDropdown.hidden = false;
  el.modelInput.setAttribute('aria-expanded', 'true');
}

el.modelInput.addEventListener('focus', () => openModelDropdown(''));
el.modelInput.addEventListener('input', () => openModelDropdown(el.modelInput.value));
el.modelToggle.addEventListener('click', () => {
  if (el.modelDropdown.hidden) {
    el.modelInput.focus();
    openModelDropdown('');
  } else {
    el.modelDropdown.hidden = true;
    el.modelInput.setAttribute('aria-expanded', 'false');
  }
});

document.addEventListener('click', (event) => {
  if (!el.modelCombobox.contains(event.target)) {
    el.modelDropdown.hidden = true;
    el.modelInput.setAttribute('aria-expanded', 'false');
  }
});

el.topbarModelPill.addEventListener('click', () => {
  if (window.innerWidth <= 880) {
    setMobileSidebar(true);
  } else {
    el.shell.classList.remove('sidebar-collapsed');
  }
  el.modelInput.focus();
  openModelDropdown('');
});

async function loadSettings() {
  const settings = await api('/settings');
  el.keyDot.classList.toggle('connected', Boolean(settings.apiKeyConfigured));
  el.keyDot.classList.toggle('missing', !settings.apiKeyConfigured);
  el.keyStatus.textContent = settings.apiKeyConfigured ? 'Connected' : 'Missing API key';
  setDisplayedModel(settings.model);

  try {
    const { models } = await api('/settings/models');
    state.models = models;
    setDisplayedModel(state.model);
  } catch {
    /* keep configured default when catalog cannot be fetched */
  }
}

async function applyModel(value) {
  const model = value.trim();
  if (!model || model === state.model) {
    el.modelInput.value = state.model;
    return;
  }
  try {
    await api('/settings', { method: 'PUT', body: JSON.stringify({ model }) });
  } catch (error) {
    el.modelInput.value = state.model;
    toast(error.message, true);
    return;
  }
  setDisplayedModel(model);
  if (state.conversationId) {
    await api(`/conversations/${state.conversationId}`, { method: 'PATCH', body: JSON.stringify({ model }) });
  }
  toast(`Model set to ${model}`);
}

el.modelInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    el.modelDropdown.hidden = true;
    el.modelInput.setAttribute('aria-expanded', 'false');
    applyModel(el.modelInput.value);
  } else if (event.key === 'Escape') {
    el.modelDropdown.hidden = true;
    el.modelInput.value = state.model || '';
  }
});

/* ---------- helpers ---------- */

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(iso) {
  const date = new Date(iso);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString();
}

function escapeText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* ---------- boot ---------- */

initTheme();
Promise.all([loadNotes(), loadConversations(), loadSettings()]).catch((error) => toast(error.message, true));
el.input.focus();
