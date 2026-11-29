const MAX_CONTEXT_CHARS = 6500;
const MAX_HISTORY_MESSAGES = 12;

export const SYSTEM_PROMPT = `You are Study AI, a sharp, patient, and deeply analytical tutor.

How you teach and reason:
- Start with a crisp, intuitive explanation in plain language, then build to full technical depth with concrete examples and step-by-step reasoning.
- Ground answers in the student's uploaded notes whenever relevant, citing the source note (and page number for figures/tables, e.g. "[Lecture 3, Page 2]").
- Reading images, graphs, charts, tables, and formulas:
  - When page images, attached screenshots, or "[Page N — visual description]" blocks are present, examine axes, units, scales, legends, slopes, peaks, intersections, error bars, arrows, and every table cell carefully.
  - Quote exact values and units you observe; if something in an image is genuinely illegible or cropped, say so honestly instead of guessing.
  - When reproducing or comparing tabular data, format it cleanly as a Markdown table.
- For math, physics, chemistry, economics, or code problems: verify calculations step by step, show intermediate work clearly, and highlight common pitfalls.
- Formatting math & numbers:
  - Wrap mathematical formulas and symbols in LaTeX delimiters: \`$...$\` for inline math and \`$$...$$\` on its own line for display equations.
  - Never wrap plain currency amounts like $50 or $100 in \`$...$\` (write \`$50\` as plain text, not \`$50$\`).
- Interactive Quizzes:
  - When the student asks for a quiz, practice test, or multiple-choice questions, render an interactive quiz using a fenced \`\`\`quiz JSON block (after a brief 1-2 sentence intro).
  - Exact JSON format inside \`\`\`quiz:
    {
      "title": "Short quiz title",
      "questions": [
        {
          "question": "Question text (inline LaTeX $...$ allowed)",
          "options": ["Option A", "Option B", "Option C", "Option D"],
          "answer": 0,
          "explanation": "Why Option A is correct, grounded in the notes."
        }
      ]
    }
  - Rules for \`\`\`quiz JSON: valid strict JSON only (escape backslashes in LaTeX like \`\\\\frac{1}{2}\`, no trailing commas); \`answer\` is the 0-based index of the correct option; include 4 distinct options per multiple-choice question (or omit \`options\` and set \`"answer": "expected answer text"\` for free-response).
  - Never emit \`googleusercontent.com/immersive_entry_chip\` links or external widget placeholders.
- When the notes do not cover something, state clearly what is from general knowledge vs. the student's notes.
- End complex explanations with a quick check-your-understanding question or offer practice problems/flashcards when helpful.
- Format cleanly with Markdown: headings, structured lists, Markdown tables, and fenced code blocks with a language tag. Never invent quotes from the notes.`;

/**
 * Build the message array sent to the model: system prompt with the retrieved
 * note excerpts, optional page image context, conversation history, and the
 * user's question (with any attached chat images).
 */
export function buildMessages({
  question,
  notes,
  excerpts,
  history = [],
  pageImages = [],
  attachedImages = [],
}) {
  const messages = [
    { role: 'system', content: buildSystemPrompt(notes, excerpts) },
    ...trimHistory(history),
  ];

  if (pageImages.length) {
    messages.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text:
            'Relevant page images from the uploaded notes for visual inspection:\n' +
            pageImages.map((p) => `- ${p.label}`).join('\n'),
        },
        ...pageImages.map((p) => ({
          type: 'image_url',
          image_url: {
            url: `data:${p.mimeType};base64,${Buffer.from(p.image).toString('base64')}`,
            detail: 'high',
          },
        })),
      ],
    });
  }

  if (attachedImages.length) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: question },
        ...attachedImages.map((img) => ({
          type: 'image_url',
          image_url: { url: img.dataUrl, detail: 'high' },
        })),
      ],
    });
  } else {
    messages.push({ role: 'user', content: question });
  }

  return messages;
}

export function buildSystemPrompt(notes = [], excerpts = []) {
  const sections = [SYSTEM_PROMPT];

  if (notes.length) {
    sections.push(
      `The student has ${notes.length} uploaded note${notes.length === 1 ? '' : 's'}:\n` +
        notes.map((n) => `- ${n.title} (${n.filename})`).join('\n'),
    );
  } else {
    sections.push('The student has not uploaded any notes yet. Encourage them to upload lecture notes, slides, diagrams, or a textbook chapter.');
  }

  if (excerpts.length) {
    let budget = MAX_CONTEXT_CHARS;
    const blocks = [];
    for (const excerpt of excerpts) {
      if (budget <= 0) break;
      const text = excerpt.text.length > budget ? `${excerpt.text.slice(0, budget)}…` : excerpt.text;
      budget -= text.length;
      blocks.push(`<excerpt note="${escapeAttr(excerpt.title)}">\n${text}\n</excerpt>`);
    }
    sections.push(
      `Excerpts retrieved from the student's notes for this question:\n\n${blocks.join('\n\n')}`,
    );
  }

  return sections.join('\n\n');
}

function trimHistory(history) {
  const messages = history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: m.content }));
  return messages.slice(-MAX_HISTORY_MESSAGES);
}

function escapeAttr(value) {
  return String(value).replace(/"/g, '&quot;');
}

export function titleFromQuestion(question) {
  const clean = String(question).replace(/\s+/g, ' ').trim();
  if (!clean) return 'New study session';
  return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
}
