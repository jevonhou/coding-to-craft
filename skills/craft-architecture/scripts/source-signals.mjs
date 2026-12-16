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
// The five-line window can end inside a multiline literal. Keep comments intact.
const headerTokens = new RegExp([comments, /#[^\r\n]*|<!--[\s\S]*?(?:-->|$)/.source,
  tripleQuoted, quoted, templateStart + '(?:`|$)'].join('|'), 'g');

export function hasGeneratedHeader(source) {
  const head = source.split('\n', 5).join('\n');
  if (!generatedHeader.test(head)) return false;
  return generatedHeader.test(head.replace(headerTokens, (token) => /^["'`]/.test(token) ? 'literal' : token));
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
