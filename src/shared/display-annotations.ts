const boldTags = /<\/?(?:b|strong)\s*>|&lt;\/?(?:b|strong)\s*&gt;/gi;
const fileCitation = /:codex-file-citation[ \t]*\{((?:[^{}"']|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*')*)\}/gi;
const citationAttribute = /([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|([^\s{}"']+))/g;

function fileCitationLabel(attributes: string) {
  const fields = new Map([...attributes.matchAll(citationAttribute)].map(([, name, double, single, bare]) => [
    name.toLowerCase(), (double ?? single ?? bare).replace(/\\([\\"'])/g, '$1').trim(),
  ]));
  const file = fields.get('path')?.split(/[/\\]/).filter(Boolean).at(-1);
  const sheet = fields.get('sheet');
  const range = fields.get('range');
  const location = sheet && range && !range.includes('!') ? sheet + '!' + range : range || sheet;
  return [file, location].filter(Boolean).join(' · ') || '文件引用';
}

/** Normalize display annotations while keeping the input text available to exports and evidence. */
export function displayAnnotationText(value: string): string {
  return value.replace(boldTags, '').replace(fileCitation, (_, attributes: string) => fileCitationLabel(attributes));
}
