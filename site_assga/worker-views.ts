import path from 'node:path';
import ejs from 'ejs';
import type { Application } from 'express';
import { templates } from './generated/ejs-templates.js';

type RenderFunction = (
  locals: Record<string, unknown>,
  escape: typeof ejs.escapeXML,
  include: (name: string, locals?: Record<string, unknown>) => string,
  rethrow: (error: Error) => never,
) => string;

const compiledTemplates = templates as Record<string, RenderFunction>;

function renderTemplate(name: string, locals: Record<string, unknown>): string {
  const render = compiledTemplates[name];
  if (!render) throw new Error(`Unknown EJS template: ${name}`);

  return render(
    locals,
    ejs.escapeXML,
    (includeName, includeLocals) => {
      const resolvedName = path.posix
        .normalize(path.posix.join(path.posix.dirname(name), includeName))
        .replace(/\.ejs$/, '');
      if (resolvedName === '..' || resolvedName.startsWith('../')) {
        throw new Error(`EJS include is outside the views directory: ${includeName}`);
      }
      return renderTemplate(resolvedName, { ...locals, ...includeLocals });
    },
    error => {
      throw error;
    },
  );
}

export function registerWorkerViewEngine(app: Application, viewsDir: string): void {
  app.engine('ejs', (filename, locals, callback) => {
    try {
      const relativePath = path.relative(viewsDir, filename);
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        throw new Error(`EJS template is outside the views directory: ${filename}`);
      }
      const name = relativePath.replace(/\\/g, '/').replace(/\.ejs$/, '');
      callback(null, renderTemplate(name, locals));
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
