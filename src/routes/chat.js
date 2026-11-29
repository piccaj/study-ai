import express from 'express';
import { buildMessages, titleFromQuestion } from '../ai/prompt.js';
import { DEFAULT_MODEL, isLikelyVisionModel, isModelId } from '../ai/client.js';
import { DEFAULT_VISION_MODEL } from '../notes/vision.js';

const BROAD_INTENT =
  /\b(summarize|summary|overview|study\s*guide|quiz|test\s*me|flashcard|explain\s*(everything|all|the\s*hard|my\s*notes)|review|key\s*(points|takeaways|concepts)|diagram|chart|graph|table|figure|image|plot|slide|page)\b/i;
const VISUAL_INTENT =
  /\b(diagram|chart|graph|table|figure|image|picture|photo|plot|slide|page|axis|axes|curve|slope|label|legend|flowchart|circuit|equation|formula|peek|show)\b/i;
const DATA_URL_IMAGE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export function chatRouter({ ai, conversations, notes, settings }) {
  const router = express.Router();

  let modelVisionCache = { at: 0, map: null };
  async function supportsVision(model) {
    if (!modelVisionCache.map || Date.now() - modelVisionCache.at > 10 * 60_000) {
      try {
        const list = await ai.listChatModels();
        modelVisionCache = {
          at: Date.now(),
          map: new Map(list.map((m) => [m.id, Boolean(m.vision)])),
        };
      } catch {
        modelVisionCache = { at: Date.now(), map: null };
      }
    }
    if (modelVisionCache.map?.has(model)) return modelVisionCache.map.get(model);
    return isLikelyVisionModel(model);
  }

  router.post('/', async (req, res, next) => {
    const { conversationId, message, images } = req.body ?? {};
    const attachedImages = parseAttachedImages(images);
    const rawQuestion = String(message ?? '').trim();
    const question = rawQuestion || (attachedImages.length ? 'Please examine and explain the attached image(s).' : '');

    if (!question) return res.status(400).json({ error: 'Message cannot be empty.' });
    if (question.length > 8000) return res.status(413).json({ error: 'Message is too long (max 8000 characters).' });
    if (!ai.configured) {
      return res.status(503).json({
        error: 'NAGA_API_KEY is not set. Add it to your .env file (see .env.example) and restart the server.',
      });
    }

    let conversation = conversationId ? await conversations.get(conversationId) : null;
    if (conversationId && !conversation) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }

    const model = await resolveModel(req.body?.model, conversation, settings);
    const history = conversation ? await conversations.recentMessages(conversation.id) : [];
    const noteList = await notes.list();

    let excerpts = await notes.search(question, 6);
    if (noteList.length && (excerpts.length === 0 || (excerpts.length < 4 && BROAD_INTENT.test(question)))) {
      excerpts = mergeExcerpts(excerpts, await notes.sampleChunks(8), 8);
    }

    const modelCanSee = await supportsVision(model);
    let finalQuestion = question;
    let directImages = attachedImages;
    let pageImages = [];

    if (attachedImages.length && !modelCanSee && typeof ai.describeImage === 'function') {
      const fallbackModel = (await settings.get('visionModel')) || process.env.NAGA_VISION_MODEL || DEFAULT_VISION_MODEL;
      const transcriptions = [];
      for (let i = 0; i < attachedImages.length; i += 1) {
        try {
          const desc = await ai.describeImage({
            model: fallbackModel,
            prompt:
              'Transcribe all text, tables (as Markdown tables), graphs/charts (axes, units, values, trends), diagrams, and equations in this image accurately.',
            image: attachedImages[i].dataUrl,
          });
          if (desc) transcriptions.push(`[Attached image ${i + 1}]\n${desc}`);
        } catch {
          // Proceed with text question if fallback description fails.
        }
      }
      if (transcriptions.length) {
        finalQuestion = `${transcriptions.join('\n\n')}\n\nStudent question: ${question}`;
      }
      directImages = [];
    }

    if (modelCanSee && !attachedImages.length && noteList.some((n) => n.pageCount > 0)) {
      const needsVisual =
        VISUAL_INTENT.test(question) ||
        excerpts.some((e) => /\[Page \d+ — visual description\]/.test(e.text));
      if (needsVisual && typeof notes.getPage === 'function') {
        pageImages = await collectRelevantPages({ notes, noteList, excerpts, question, limit: 3 });
      }
    }

    const messages = buildMessages({
      question: finalQuestion,
      notes: noteList,
      excerpts,
      history,
      pageImages,
      attachedImages: directImages,
    });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    try {
      if (!conversation) {
        conversation = await conversations.create({ title: titleFromQuestion(question), model });
      } else if (conversation.model !== model) {
        await conversations.setModel(conversation.id, model);
      }

      const storedUserText = attachedImages.length
        ? `[Attached ${attachedImages.length} image${attachedImages.length === 1 ? '' : 's'}]\n${question}`
        : question;
      const userMessage = await conversations.addMessage(conversation.id, 'user', storedUserText);
      send('meta', {
        conversationId: conversation.id,
        title: conversation.title,
        model,
        userMessage,
        sources: uniqueSources(excerpts, noteList),
      });

      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });

      let answer = '';
      for await (const delta of ai.streamChat({ model, messages, signal: controller.signal })) {
        answer += delta;
        send('delta', { text: delta });
      }

      if (!answer.trim()) answer = 'I could not produce an answer for that. Try rephrasing the question.';
      const assistantMessage = await conversations.addMessage(conversation.id, 'assistant', answer);
      send('done', { message: assistantMessage });
      res.end();
    } catch (error) {
      if (res.headersSent) {
        send('error', { error: friendlyError(error) });
        res.end();
        return;
      }
      next(error);
    }
  });

  return router;
}

function parseAttachedImages(images) {
  if (!Array.isArray(images)) return [];
  const valid = [];
  for (const item of images.slice(0, 4)) {
    const dataUrl = typeof item === 'string' ? item : item?.dataUrl;
    if (typeof dataUrl === 'string' && DATA_URL_IMAGE.test(dataUrl) && dataUrl.length <= 6 * 1024 * 1024) {
      valid.push({ dataUrl, name: typeof item?.name === 'string' ? item.name.slice(0, 120) : 'image' });
    }
  }
  return valid;
}

function mergeExcerpts(primary, secondary, limit) {
  const seen = new Set(primary.map((e) => e.chunkId));
  const merged = [...primary];
  for (const item of secondary) {
    if (merged.length >= limit) break;
    if (seen.has(item.chunkId)) continue;
    seen.add(item.chunkId);
    merged.push(item);
  }
  return merged;
}

async function collectRelevantPages({ notes, noteList, excerpts, question, limit = 3 }) {
  const targets = [];
  const seenKeys = new Set();

  const pushTarget = (noteId, title, idx) => {
    const key = `${noteId}:${idx}`;
    if (seenKeys.has(key) || targets.length >= limit) return;
    seenKeys.add(key);
    targets.push({ noteId, title, idx });
  };

  // Prioritize specific page numbers referenced in retrieved chunks or the question.
  const pageMentions = new Set(
    [...question.matchAll(/\bpage\s+(\d+)\b/gi)].map((m) => Number(m[1]) - 1).filter((n) => n >= 0),
  );
  for (const excerpt of excerpts) {
    const matches = [...excerpt.text.matchAll(/\[Page (\d+) — visual description\]/g)];
    if (matches.length) {
      for (const m of matches) pushTarget(excerpt.noteId, excerpt.title, Number(m[1]) - 1);
    } else {
      const note = noteList.find((n) => n.id === excerpt.noteId);
      if (note?.pageCount > 0) {
        if (pageMentions.size) {
          for (const idx of pageMentions) {
            if (idx < note.pageCount) pushTarget(note.id, note.title, idx);
          }
        } else {
          pushTarget(note.id, note.title, 0);
        }
      }
    }
  }

  if (!targets.length) {
    for (const note of noteList) {
      if (note.pageCount > 0) pushTarget(note.id, note.title, 0);
    }
  }

  const loaded = [];
  for (const t of targets) {
    const page = await notes.getPage(t.noteId, t.idx);
    if (page?.image) {
      loaded.push({
        label: `${t.title} — Page ${t.idx + 1}`,
        mimeType: page.mimeType,
        image: page.image,
      });
    }
  }
  return loaded;
}

async function resolveModel(requested, conversation, settings) {
  if (isModelId(requested)) return requested.trim();
  if (conversation?.model) return conversation.model;
  return settings.get('model', process.env.NAGA_MODEL || DEFAULT_MODEL);
}

function uniqueSources(excerpts, noteList) {
  const titles = new Map(noteList.map((n) => [n.id, n.title]));
  const seen = new Set();
  const sources = [];
  for (const excerpt of excerpts) {
    if (seen.has(excerpt.noteId)) continue;
    seen.add(excerpt.noteId);
    sources.push({ noteId: excerpt.noteId, title: titles.get(excerpt.noteId) ?? excerpt.title });
  }
  return sources;
}

function friendlyError(error) {
  const status = error?.status;
  if (status === 401) return 'NagaAI rejected the API key (401). Check NAGA_API_KEY.';
  if (status === 402) return 'NagaAI reports insufficient credits for that model (402). Try a :free model or top up.';
  if (status === 404) return 'That model id was not found on NagaAI (404). Pick another model.';
  if (status === 429) return 'NagaAI rate limit hit (429). Wait a moment and try again.';
  return error?.message || 'The AI request failed.';
}
