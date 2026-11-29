/**
 * Small, dependency-free Markdown + LaTeX math renderer for chat bubbles and
 * note previews. Input is escaped first, so model output cannot inject HTML.
 * When KaTeX is loaded in the browser, `.math-inline` / `.math-display` nodes
 * are upgraded with full KaTeX typesetting; otherwise a readable Unicode/HTML
 * fallback renders automatically.
 */
export function renderMarkdown(source) {
  let text = escapeHtml(String(source ?? ''));

  const fencedBlocks = [];
  text = text.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_, lang, body) => {
    const idx = fencedBlocks.length;
    fencedBlocks.push({ lang: String(lang ?? '').replace(/[^\w-]/g, ''), body });
    return `\u0000FENCE${idx}\u0000`;
  });

  const inlineCodes = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(code);
    return `\u0000CODE${idx}\u0000`;
  });

  const followUps = [];
  text = text.replace(/&lt;FollowUp\b([\s\S]*?)\/&gt;/gi, (match, attrs) => {
    const labelMatch = attrs.match(/\blabel="([^"]*)"/i);
    const queryMatch = attrs.match(/\bquery="([^"]*)"/i);
    if (!labelMatch && !queryMatch) return match;
    const label = (labelMatch?.[1] ?? queryMatch?.[1] ?? '').replace(/\s+/g, ' ').trim();
    const query = (queryMatch?.[1] ?? labelMatch?.[1] ?? '').replace(/\s+/g, ' ').trim();
    if (!label || !query) return '';
    const idx = followUps.length;
    followUps.push({ label, query });
    return `\n\n\u0000FOLLOWUP${idx}\u0000\n\n`;
  });

  const displayMaths = [];
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    const idx = displayMaths.length;
    displayMaths.push(unescapeHtml(tex).trim());
    return `\n\n\u0000DMATH${idx}\u0000\n\n`;
  });
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => {
    const idx = displayMaths.length;
    displayMaths.push(unescapeHtml(tex).trim());
    return `\n\n\u0000DMATH${idx}\u0000\n\n`;
  });

  const inlineMaths = [];
  text = text.replace(/\\\((.+?)\\\)/g, (_, tex) => {
    const idx = inlineMaths.length;
    inlineMaths.push(unescapeHtml(tex).trim());
    return `\u0000IMATH${idx}\u0000`;
  });
  text = text.replace(/(^|[^\\])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (match, prefix, tex) => {
    if (/^\d{2,}(?:,\d{3})*(?:\.\d+)?$/.test(tex.trim())) {
      return `${prefix}$${tex}`;
    }
    const idx = inlineMaths.length;
    inlineMaths.push(unescapeHtml(tex).trim());
    return `${prefix}\u0000IMATH${idx}\u0000`;
  });

  // Restore fenced code blocks before line parsing so open/close fences stay intact
  text = text.replace(/\u0000FENCE(\d+)\u0000/g, (_, idx) => {
    const { lang, body } = fencedBlocks[Number(idx)];
    return `\`\`\`${lang}\n${body}\`\`\``;
  });

  const lines = text.split('\n');
  const out = [];
  let listType = null;
  let inCode = false;
  let codeLang = '';
  let codeLines = [];
  let paragraph = [];
  let tableRows = [];

  const restoreInlineTokens = (html) =>
    html
      .replace(/\u0000IMATH(\d+)\u0000/g, (_, idx) => renderMathTag(inlineMaths[Number(idx)], false))
      .replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => `<code>${inlineCodes[Number(idx)]}</code>`);

  const formatInline = (raw) => restoreInlineTokens(inline(raw));

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };
  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.join(' ')}</p>`);
      paragraph = [];
    }
  };
  const flushTable = () => {
    if (tableRows.length >= 2 && isSeparatorRow(tableRows[1])) {
      const [head, , ...body] = tableRows;
      const cells = (row, tag) =>
        `<tr>${splitTableRow(row).map((c) => `<${tag}>${formatInline(c)}</${tag}>`).join('')}</tr>`;
      out.push(
        `<table><thead>${cells(head, 'th')}</thead><tbody>${body.map((r) => cells(r, 'td')).join('')}</tbody></table>`,
      );
    } else if (tableRows.length) {
      out.push(`<p>${tableRows.map((r) => formatInline(r)).join('<br>')}</p>`);
    }
    tableRows = [];
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCode) {
        const restoredCode = codeLines
          .join('\n')
          .replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => `\`${inlineCodes[Number(idx)]}\``);
        out.push(`<pre><code class="language-${codeLang}">${restoredCode}</code></pre>`);
        inCode = false;
        codeLines = [];
        codeLang = '';
      } else {
        flushParagraph();
        closeList();
        flushTable();
        inCode = true;
        codeLang = line.trim().slice(3).trim().replace(/[^\w-]/g, '');
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const fup = line.trim().match(/^\u0000FOLLOWUP(\d+)\u0000$/);
    if (fup) {
      flushParagraph();
      closeList();
      flushTable();
      const { label, query } = followUps[Number(fup[1])];
      out.push(
        `<div class="followup-row"><button type="button" class="followup-chip" data-query="${escapeAttr(unescapeHtml(query))}"><span>${formatInline(label)}</span></button></div>`,
      );
      continue;
    }

    const dmath = line.trim().match(/^\u0000DMATH(\d+)\u0000$/);
    if (dmath) {
      flushParagraph();
      closeList();
      flushTable();
      out.push(renderMathTag(displayMaths[Number(dmath[1])], true));
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushParagraph();
      closeList();
      tableRows.push(line.trim());
      continue;
    }
    if (tableRows.length) flushTable();

    if (!line.trim()) {
      flushParagraph();
      closeList();
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      closeList();
      const level = Math.min(heading[1].length + 1, 6);
      out.push(`<h${level}>${formatInline(heading[2])}</h${level}>`);
      continue;
    }

    const quote = line.match(/^(?:&gt;|>)\s?(.*)$/);
    if (quote) {
      flushParagraph();
      closeList();
      out.push(`<blockquote>${formatInline(quote[1])}</blockquote>`);
      continue;
    }

    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (ordered || bullet) {
      flushParagraph();
      const wanted = ordered ? 'ol' : 'ul';
      if (listType !== wanted) {
        closeList();
        out.push(`<${wanted}>`);
        listType = wanted;
      }
      out.push(`<li>${formatInline((ordered || bullet)[1])}</li>`);
      continue;
    }

    closeList();
    const hr = /^\s*(---|\*\*\*|___)\s*$/.test(line);
    if (hr) {
      flushParagraph();
      out.push('<hr>');
      continue;
    }
    paragraph.push(formatInline(line.trim()));
  }

  if (inCode) {
    const restoredOpen = codeLines
      .join('\n')
      .replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => `\`${inlineCodes[Number(idx)]}\``);
    const cls = codeLang ? ` class="language-${codeLang}"` : '';
    out.push(`<pre><code${cls} data-open="1">${restoredOpen}</code></pre>`);
  }
  flushTable();
  flushParagraph();
  closeList();
  return out.join('\n');
}

function renderMathTag(tex, display) {
  const safeAttr = escapeAttr(tex);
  const fallback = renderMathFallback(tex);
  return display
    ? `<div class="math-display" data-tex="${safeAttr}">${fallback}</div>`
    : `<span class="math-inline" data-tex="${safeAttr}">${fallback}</span>`;
}

/** Readable Unicode/HTML fallback when KaTeX has not loaded or during unit tests. */
export function renderMathFallback(tex) {
  let s = escapeHtml(String(tex ?? ''));
  const replacements = [
    [/\\times\b/g, '×'],
    [/\\cdot\b/g, '·'],
    [/\\div\b/g, '÷'],
    [/\\pm\b/g, '±'],
    [/\\approx\b/g, '≈'],
    [/\\neq\b|\\ne\b/g, '≠'],
    [/\\leq\b|\\le\b/g, '≤'],
    [/\\geq\b|\\ge\b/g, '≥'],
    [/\\infty\b/g, '∞'],
    [/\\rightarrow\b|\\to\b/g, '→'],
    [/\\leftarrow\b/g, '←'],
    [/\\leftrightarrow\b/g, '↔'],
    [/\\Rightarrow\b/g, '⇒'],
    [/\\alpha\b/g, 'α'],
    [/\\beta\b/g, 'β'],
    [/\\gamma\b/g, 'γ'],
    [/\\delta\b/g, 'δ'],
    [/\\Delta\b/g, 'Δ'],
    [/\\epsilon\b/g, 'ε'],
    [/\\theta\b/g, 'θ'],
    [/\\lambda\b/g, 'λ'],
    [/\\mu\b/g, 'μ'],
    [/\\sigma\b/g, 'σ'],
    [/\\Sigma\b|\\sum\b/g, 'Σ'],
    [/\\pi\b/g, 'π'],
    [/\\chi\b/g, 'χ'],
    [/\\omega\b/g, 'ω'],
    [/\\Omega\b/g, 'Ω'],
    [/\\degree\b|\\circ\b/g, '°'],
    [/\\text\{([^{}]*)\}/g, '$1'],
    [/\\mathrm\{([^{}]*)\}/g, '$1'],
    [/\\mathbf\{([^{}]*)\}/g, '<strong>$1</strong>'],
    [/\\sqrt\{([^{}]*)\}/g, '√($1)'],
  ];
  for (const [pattern, target] of replacements) {
    s = s.replace(pattern, target);
  }
  for (let i = 0; i < 3; i += 1) {
    s = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '($1)/($2)');
  }
  s = s
    .replace(/\^\{([^{}]*)\}/g, '<sup>$1</sup>')
    .replace(/\^([A-Za-z0-9]+)/g, '<sup>$1</sup>')
    .replace(/_\{([^{}]*)\}/g, '<sub>$1</sub>')
    .replace(/_([A-Za-z0-9]+)/g, '<sub>$1</sub>')
    .replace(/[{}]/g, '');
  return s;
}

function splitTableRow(row) {
  return row
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isSeparatorRow(row) {
  const cells = splitTableRow(row);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function inline(text) {
  return text
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function unescapeHtml(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function escapeAttr(text) {
  return escapeHtml(String(text)).replace(/"/g, '&quot;');
}
