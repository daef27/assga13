import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';

const projectDir = path.dirname(fileURLToPath(import.meta.url));
const viewsDir = path.join(projectDir, 'views');
const generatedDir = path.join(projectDir, 'generated');
const globalNames = new Set([
  'Array',
  'Boolean',
  'Date',
  'Error',
  'JSON',
  'Math',
  'Number',
  'Object',
  'RegExp',
  'String',
  'decodeURIComponent',
  'encodeURIComponent',
  'parseFloat',
  'parseInt',
  'undefined',
]);
const keywords = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'false',
  'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new',
  'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof',
  'var', 'void', 'while', 'with', 'yield',
]);

async function findTemplates(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(async entry => {
    const filePath = path.join(directory, entry.name);
    return entry.isDirectory() ? findTemplates(filePath) : [filePath];
  }));
  return files.flat().filter(filePath => filePath.endsWith('.ejs'));
}

function findTemplateLocals(source) {
  const locals = new Set();
  const tags = source.match(/<%(?!#)[=-]?[\s\S]*?%>/g) ?? [];
  const codeSegments = tags.map(tag => tag
    .replace(/^<%[=-]?/, '')
    .replace(/%>$/, '')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, ' ')
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, ' '));
  const declaredLocals = new Set(
    codeSegments.flatMap(code =>
      [...code.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)]
        .map(match => match[1]),
    ),
  );

  for (const code of codeSegments) {
    for (const match of code.matchAll(/[A-Za-z_$][\w$]*/g)) {
      const name = match[0];
      const prefix = code.slice(0, match.index).trimEnd();
      if (
        prefix.endsWith('.') ||
        declaredLocals.has(name) ||
        keywords.has(name) ||
        globalNames.has(name) ||
        ['__append', '__locals', '__output', 'escapeFn', 'include', 'locals', 'rethrow'].includes(name)
      ) {
        continue;
      }
      locals.add(name);
    }
  }

  return [...locals];
}

const templates = await Promise.all((await findTemplates(viewsDir)).map(async filePath => {
  const key = path.relative(viewsDir, filePath).replace(/\\/g, '/').replace(/\.ejs$/, '');
  const source = await readFile(filePath, 'utf8');
  const destructuredLocals = findTemplateLocals(source);
  const template = new ejs.Template(source, {
    filename: filePath,
    compileDebug: false,
    localsName: 'locals',
    _with: false,
    destructuredLocals,
  });
  template.generateSource();

  const localDeclarations = destructuredLocals
    .map(name => `${name} = __locals.${name}`)
    .join(',\n');
  const render = new Function(
    'locals',
    'escapeFn',
    'include',
    'rethrow',
    `let __output = "";
function __append(s) { if (s !== undefined && s !== null) __output += s; }
let __locals = (locals || {})${localDeclarations ? `,\n${localDeclarations}` : ''};
${template.source}
return __output;`,
  );

  return [key, render.toString()];
}));

await mkdir(generatedDir, { recursive: true });
const entries = templates
  .map(([key, render]) => `  ${JSON.stringify(key)}: (${render}),`)
  .join('\n');
await writeFile(
  path.join(generatedDir, 'ejs-templates.js'),
  `export const templates = {\n${entries}\n};\n`,
);
