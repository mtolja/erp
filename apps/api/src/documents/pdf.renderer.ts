import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type * as PdfMake from 'pdfmake';
import type { TDocumentDefinitions, TFontDictionary } from 'pdfmake/interfaces.js';

const require = createRequire(import.meta.url);

/**
 * pdfmake, loaded once, with the Roboto font that ships with it (covers Croatian letters).
 * Documents may not read local files or URLs except the font folder: images arrive as data URLs,
 * so text that ends up in a document can never make the renderer open a file.
 */
const pdfmake = require('pdfmake') as typeof PdfMake;
const fontFile = require.resolve('pdfmake/fonts/Roboto.js');
const fontDir = dirname(fontFile);
pdfmake.addFonts(require(fontFile) as TFontDictionary);
pdfmake.setLocalAccessPolicy((path) => path.startsWith(fontDir));
pdfmake.setUrlAccessPolicy(() => false);

export async function renderPdf(definition: TDocumentDefinitions): Promise<Buffer> {
  return pdfmake.createPdf(definition).getBuffer();
}
