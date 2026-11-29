/**
 * A small, language-agnostic syntax highlighter. It colors one line at a time with a few regular
 * expressions, which is enough for a replay: comments, strings, numbers, keywords, functions, types.
 */

const KEYWORDS = new Set(`
  abstract and as async await break case catch class const continue def default del delete do elif else enum
  export extends false final finally fn for from func function go if impl import in interface is lambda let
  match mod module mut new nil none None not null of or package pass private protected pub public raise
  return self static struct super switch this throw true True False try type typeof use var void while with yield
`.split(/\s+/).filter(Boolean));

/** Comment markers by file extension; anything else uses // and /* *\/ */
const HASH_COMMENTS = /\.(py|rb|sh|bash|zsh|ya?ml|toml|r|pl|ps1|dockerfile|cfg|ini|conf|mk|makefile|gitignore|env)$|(^|\/)(Dockerfile|Makefile)$/i;
const DASH_COMMENTS = /\.(sql|lua|hs)$/i;

/**
 * @returns {(line: string) => { text: string, type: string }[]} a tokenizer for that file
 */
export function highlighter(path) {
  const comment = HASH_COMMENTS.test(path) ? '#' : DASH_COMMENTS.test(path) ? '--' : '//';
  const markup = /\.(html?|xml|svg|vue|svelte)$/i.test(path);
  const pattern = new RegExp([
    `(${escape(comment)}.*$|/\\*.*?(\\*/|$)|<!--.*?(-->|$))`, // 1 comment
    '("(?:\\\\.|[^"\\\\])*"?|\'(?:\\\\.|[^\'\\\\])*\'?|`(?:\\\\.|[^`\\\\])*`?)', // 4 string
    '(\\b(?:0x[\\da-f]+|\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b)', // 5 number
    '([A-Za-z_$][\\w$]*)', // 6 word
  ].join('|'), 'gi');
  const cache = new Map();

  return (line) => {
    const cached = cache.get(line);
    if (cached) return cached;
    const tokens = [];
    // A line inside a block comment ("* text" or "*/") is a comment as a whole.
    if (/^\s*(\*|\*\/)(\s|$)/.test(line) && comment === '//') tokens.push({ text: line, type: 'comment' });
    else {
      let last = 0;
      for (const match of line.matchAll(pattern)) {
        if (match.index > last) tokens.push({ text: line.slice(last, match.index), type: 'plain' });
        const [text, isComment, , , isString, isNumber, word] = match;
        let type = 'plain';
        if (isComment) type = 'comment';
        else if (isString) type = 'string';
        else if (isNumber) type = 'number';
        else if (word) {
          const next = line[match.index + text.length];
          if (KEYWORDS.has(word)) type = 'keyword';
          else if (next === '(') type = 'function';
          else if (/^[A-Z][a-z]/.test(word)) type = 'type';
          else if (markup && line[match.index - 1] === '<') type = 'keyword';
        }
        tokens.push({ text, type });
        last = match.index + text.length;
      }
      if (last < line.length) tokens.push({ text: line.slice(last), type: 'plain' });
    }
    if (cache.size > 20000) cache.clear();
    cache.set(line, tokens);
    return tokens;
  };
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}
