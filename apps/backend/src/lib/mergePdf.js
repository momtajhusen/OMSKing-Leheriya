const { PDFDocument } = require('pdf-lib');

/** Join portal PDFs page-for-page. Does not redraw labels or invoices. */
async function mergePdfBuffers(buffers) {
  const merged = await PDFDocument.create();
  for (const buffer of buffers) {
    const src = await PDFDocument.load(buffer);
    const pages = await merged.copyPages(src, src.getPageIndices());
    for (const page of pages) merged.addPage(page);
  }
  return Buffer.from(await merged.save());
}

module.exports = { mergePdfBuffers };
