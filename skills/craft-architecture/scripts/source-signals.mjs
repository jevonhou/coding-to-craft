const mask = (value) => value.replace(/[^\r\n]/g, ' ');
const quoted = /"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'/.source;
const templateStart = /`(?:\\[\s\S]|[^`\\])*/.source;
const templates = templateStart + '`';
const strings = `${quoted}|${templates}`;
const comments = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*/.source;
const tokens = new RegExp(`${comments}|${strings}`, 'g');

export function countLines(source) {
  return source ? source.split('\n').length - Number(source.endsWith('\n')) : 0;
}

export function scriptSource(source, type) {
  return type === '.vue' || type === '.svelte'
    ? source.replace(/<!--[\s\S]*?(?:-->|$)|(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)|[^<]+|</gi,
      (match, open, body, close) => open ? mask(open) + body + mask(close) : mask(match))
    : source;
}

export function* relativeImports(source) {
  const stripped = source.replace(tokens, (token) => token.startsWith('/') ? mask(token) : token);
  const bindings = String.raw`(?:\{[^{}]*\}|\*\s+as\s+[\w$]+)`;
  const importClause = String.raw`import\b\s*(?:(?:type\s+)?(?:[\w$]+\s*,\s*${bindings}|${bindings}|[\w$]+)\s*\bfrom\s*)?`;
  const exportClause = String.raw`export\s*(?:type\s+)?(?:\{[^{}]*\}|\*(?:\s+as\s+[\w$]+)?)\s*from\s*`;
  const statement = String.raw`(?:${importClause}|${exportClause})(?<statement>${quoted})`;
  const call = String.raw`(?:import|require)\s*\(\s*(?<call>${quoted})(?=\s*[,\)])`;
  const imports = new RegExp(String.raw`(?<![\w$.])(?:${statement}|${call})|${strings}`, 'g');

  let line = 1;
  const breaks = source.matchAll(/\n/g);
  let nextBreak = breaks.next().value;
  for (const match of stripped.matchAll(imports)) {
    const literal = match.groups.statement ?? match.groups.call;
    if (!literal) continue;
    const specifier = literal.slice(1, -1);
    if (!/^\.{1,2}(?:\/|$)/.test(specifier)) continue;
    while (nextBreak && nextBreak.index < match.index) {
      line += 1;
      nextBreak = breaks.next().value;
    }
    yield { line, specifier };
  }
}

const tripleQuoted = /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)/.source;
const generatedHeader = /^[^\S\r\n]*(?:\/{2,}|\/\*+|\*+|#+|<!--)[^\S\r\n]*@generated\b/m;
const cohesiveExemptLine = /^[ \t]*craft-exempt:[ \t]*large-file[ \t]*\((.+)\)[ \t]*$/;
// The five-line window can end inside a multiline literal. Keep comments intact.
const headerTokens = new RegExp([comments, /#[^\r\n]*|<!--[\s\S]*?(?:-->|$)/.source,
  tripleQuoted, quoted, templateStart + '(?:`|$)'].join('|'), 'g');

export function hasGeneratedHeader(source) {
  const head = source.split('\n', 5).join('\n');
  if (!generatedHeader.test(head)) return false;
  return generatedHeader.test(head.replace(headerTokens, (token) => /^["'`]/.test(token) ? 'literal' : token));
}

function parseExemptDirective(lineText) {
  const match = lineText.match(cohesiveExemptLine);
  if (!match) return null;
  const inner = match[1];
  // Outer parens are already stripped; ensure any nested parens stay balanced without closing early.
  let depth = 1;
  for (const ch of inner) {
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth <= 0) return null;
    }
  }
  if (depth !== 1) return null;
  const reason = inner.trim();
  return reason || null;
}

const lineBreakGlobal = /\r\n|[\r\n\u2028\u2029]/g;
const lineBreakSplit = /\r\n|[\r\n\u2028\u2029]/;
const cssLineBreakGlobal = /\r\n|[\r\n\f\u2028\u2029]/g;
const cssLineBreakSplit = /\r\n|[\r\n\f\u2028\u2029]/;
const htmlCommentClose = /--!?>/g;

function findLineBreak(source, from, formFeed) {
  const re = formFeed ? cssLineBreakGlobal : lineBreakGlobal;
  re.lastIndex = from;
  const match = re.exec(source);
  return match ? { index: match.index, length: match[0].length } : null;
}

function findBlockCommentEnd(source, from, nested) {
  if (!nested) return source.indexOf('*/', from);
  let depth = 1;
  let pos = from;
  while (pos < source.length) {
    const nextOpen = source.indexOf('/*', pos);
    const nextClose = source.indexOf('*/', pos);
    if (nextClose === -1) return -1;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1;
      pos = nextOpen + 2;
    } else {
      depth -= 1;
      if (depth === 0) return nextClose;
      pos = nextClose + 2;
    }
  }
  return -1;
}

function leadingCommentStyle(type) {
  const ext = type.toLowerCase();
  if (ext === '.py') return { hash: true, shebang: true };
  if (ext === '.css') return { block: true, formFeed: true };
  if (ext === '.scss' || ext === '.less') return { slash: true, block: true, formFeed: true };
  if (ext === '.vue' || ext === '.svelte') return { html: true };
  if (ext === '.rs') return { slash: true, block: true, nestedBlock: true };
  if (ext === '.go') return { slash: true, block: true };
  if (ext === '.swift') return { slash: true, block: true, nestedBlock: true, shebang: true };
  return { slash: true, block: true, shebang: true };
}

export function largeFileExemptionReason(source, type = '') {
  const style = leadingCommentStyle(type);
  const splitRe = style.formFeed ? cssLineBreakSplit : lineBreakSplit;
  const len = source.length;
  let i = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 1;

  if (i === 0 && style.shebang && source.startsWith('#!')) {
    const br = findLineBreak(source, 2, false);
    if (!br) return null;
    i = br.index + br.length;
    line = 2;
  }

  while (i < len && line <= 5) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n' || ch === '\u2028' || ch === '\u2029' || (style.formFeed && ch === '\f')) {
      i += ch === '\r' && source[i + 1] === '\n' ? 2 : 1;
      line += 1;
      continue;
    }
    if (style.slash && source.startsWith('//', i)) {
      const br = findLineBreak(source, i + 2, style.formFeed);
      const raw = br ? source.slice(i, br.index) : source.slice(i);
      const body = raw.replace(/^\/+/, '');
      const reason = parseExemptDirective(body);
      if (reason) return reason;
      if (!br) break;
      i = br.index + br.length;
      line += 1;
      continue;
    }
    if (style.hash && ch === '#') {
      const br = findLineBreak(source, i + 1, false);
      const raw = br ? source.slice(i, br.index) : source.slice(i);
      const body = raw.replace(/^#+/, '');
      const reason = parseExemptDirective(body);
      if (reason) return reason;
      if (!br) break;
      i = br.index + br.length;
      line += 1;
      continue;
    }
    if (style.block && source.startsWith('/*', i)) {
      const close = findBlockCommentEnd(source, i + 2, style.nestedBlock);
      if (close === -1) return null;
      const body = source.slice(i + 2, close);
      const bodyLines = body.split(splitRe);
      for (let offset = 0; offset < bodyLines.length && line + offset <= 5; offset += 1) {
        const cleaned = bodyLines[offset].replace(/^[ \t]*\*+[ \t]?/, '');
        const reason = parseExemptDirective(cleaned);
        if (reason) return reason;
      }
      line += bodyLines.length - 1;
      i = close + 2;
      continue;
    }
    if (style.html && source.startsWith('<!--', i)) {
      if (source.startsWith('<!-->', i)) {
        i += 5;
        continue;
      }
      if (source.startsWith('<!--->', i)) {
        i += 6;
        continue;
      }
      htmlCommentClose.lastIndex = i + 4;
      const closeMatch = htmlCommentClose.exec(source);
      if (!closeMatch) return null;
      const body = source.slice(i + 4, closeMatch.index);
      const bodyLines = body.split(lineBreakSplit);
      for (let offset = 0; offset < bodyLines.length && line + offset <= 5; offset += 1) {
        const reason = parseExemptDirective(bodyLines[offset]);
        if (reason) return reason;
      }
      line += bodyLines.length - 1;
      i = closeMatch.index + closeMatch[0].length;
      continue;
    }
    // Stop immediately on the first non-comment code/markup token so literals or expressions never trigger exemption.
    return null;
  }
  return null;
}

const pythonTokens = new RegExp([tripleQuoted, quoted, /#[^\r\n]*/.source].join('|'), 'g');
const swiftTokens = new RegExp([tripleQuoted, tokens.source].join('|'), 'g');
// Match regex literals in expression positions, including escaped slashes and character classes.
const regexLiteral = /(?<=(?:^|\breturn|[=(,:!?&|>{\[])\s*)\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[a-z]*/.source;
const scriptTokens = new RegExp([tokens.source, regexLiteral].join('|'), 'gm');
const languageTokens = new Map([['.py', pythonTokens], ['.swift', swiftTokens], ['.go', tokens], ['.rs', tokens]]);

function withoutForHeaders(code) {
  // Balance nested calls across lines so a loop's separators never count as statements.
  let depth = 0;
  let start = 0;
  const parts = [];
  for (const { index, 0: token } of code.matchAll(/\bfor\s*\(|[()]/g)) {
    if (!depth && token.startsWith('for')) {
      parts.push(code.slice(start, index));
      start = index;
      depth = 1;
    } else if (depth) {
      depth += token === ')' ? -1 : 1;
      if (!depth) {
        parts.push(mask(code.slice(start, index + 1)));
        start = index + 1;
      }
    }
  }
  return parts.join('') + code.slice(start);
}

export function compressionSignal(source, type) {
  const literals = languageTokens.get(type) ?? scriptTokens;
  const code = withoutForHeaders(source.replace(literals, mask));
  const sampleLines = [];
  let codeLines = 0;
  let multiStatementLines = 0;
  let longLines = 0;
  for (const [index, line] of code.split('\n').entries()) {
    const compact = line.replace(/\s/g, '');
    if (!compact) continue;
    codeLines += 1;
    // Type fields, closing braces and a guard's final transfer aren't independent statements.
    const declaration = /^\s*(?:export\s+)?(?:declare\s+)?(?:type|interface)\s+/.test(line);
    const statements = compact.replace(/;(?:break|continue|return);\}$/, ';}');
    const multi = !declaration && /;[^;{}]+;/.test(statements);
    const long = compact.length > 200;
    if (multi) multiStatementLines += 1;
    if (long) longLines += 1;
    if ((multi || long) && sampleLines.length < 3) sampleLines.push(index + 1);
  }
  // Require repeated evidence. A single long expression is not a density signal.
  if (multiStatementLines >= 2 || (longLines >= 2 && longLines >= codeLines * 0.05)) {
    return { multiStatementLines, longLines, codeLines, sampleLines };
  }
}
