/**
 * Same model as chat: page descriptions become searchable text, so a weak
 * describer degrades every answer about diagrams. Override with
 * `NAGA_VISION_MODEL` or `PUT /api/settings` to trade cost for fidelity.
 */
export const DEFAULT_VISION_MODEL = 'google/gemini-3.8-flash';

const PROMPT = `You are analyzing one page of a student's study material or uploaded figure. Produce a high-precision, structured transcription so both search and a tutor model can answer exact questions about every diagram, chart, graph, table, and formula on this page.

Extract and structure the content as follows (omit sections that do not appear on the page):
1. **Overview**: One concise sentence naming the page topic, layout, and visual elements present.
2. **Graphs, Charts & Plots**: For each graph/plot, state:
   - Chart type and title
   - Exact x-axis and y-axis labels, units, and tick/scale ranges
   - All legend entries, series/curves, and colors or line styles
   - Key data points, coordinates, intercepts, peaks/minima, slopes, asymptotes, and trends you can read directly from the image
3. **Tables**: Reproduce every table completely as a Markdown table (\`| col | col |\`), keeping exact column headers, units, row labels, and cell values.
4. **Diagrams, Flowcharts & Figures**: Name every node/part, arrow direction, label, reaction/condition, and the step-by-step relationship or mechanism shown.
5. **Formulas & Equations**: Transcribe all equations, chemical reactions, limits, subscripts, superscripts, and symbol definitions accurately.
6. **Printed & Handwritten Text**: Capture titles, captions, callouts, sidebars, margin notes, and annotations visible in the image.

Rules: Be concrete and exact. Quote real numbers, labels, and units you actually see. If a value or label is genuinely blurry or illegible, mark it as "[unclear]" rather than guessing. Return only the structured transcription without study advice.`;

/**
 * Ask a vision model to describe page images. Failures are collected per page
 * instead of thrown, so a partial description still improves the note.
 */
export async function describePages({ ai, model, pages, signal, concurrency = 4 }) {
  const results = new Array(pages.length);
  let cursor = 0;

  async function worker() {
    while (cursor < pages.length) {
      const page = pages[cursor];
      cursor += 1;
      try {
        const description = await ai.describeImage({
          model,
          prompt: PROMPT,
          image: page.data,
          mime: page.mime,
          signal,
        });
        results[page.idx] = { idx: page.idx, description, error: null };
      } catch (error) {
        results[page.idx] = { idx: page.idx, description: '', error: error?.message || 'Vision request failed.' };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, pages.length) }, worker));
  return results.filter(Boolean).sort((a, b) => a.idx - b.idx);
}

/**
 * Fold page descriptions into the note's text so full-text search and the
 * chat prompt both see them. Each block is tagged with its page number.
 */
export function appendPageDescriptions(content, described) {
  const blocks = described
    .filter((page) => page.description?.trim())
    .map((page) => `[Page ${page.idx + 1} — visual description]\n${page.description.trim()}`);
  if (!blocks.length) return content;
  const base = stripPageDescriptions(content).trim();
  const separator = base ? '\n\n' : '';
  return `${base}${separator}${blocks.join('\n\n')}`;
}

const DESCRIPTION_BLOCK = /\n*\[Page \d+ — visual description\]\n[\s\S]*?(?=\n\n\[Page \d+ — visual description\]|$)/g;

/** Remove previously generated description blocks so vision can be re-run safely. */
export function stripPageDescriptions(content) {
  return String(content ?? '')
    .replace(DESCRIPTION_BLOCK, '')
    .trim();
}
