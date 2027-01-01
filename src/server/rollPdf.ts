// A bill on a thermal roll (80 mm or 58 mm) saved as a PDF: one page exactly as wide as the roll and as long as the bill.
// CSS cannot say "as long as the content" (Chromium has no @page length "auto"), so the bill's height is measured
// through the DevTools protocol. Its DOM calls work with the page's JavaScript turned off, as the desktop app's bill
// window has it.

/** Sends one DevTools protocol command (Electron: webContents.debugger.sendCommand; Playwright: CDPSession.send). */
export type Cdp = (method: string, params?: Record<string, unknown>) => Promise<any>;

/** The roll width a printed bill asks for (its <meta name="stockwell-roll">), or null for a sheet bill. */
export async function rollWidth(cdp: Cdp): Promise<number | null> {
  const { root } = await cdp('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: 'meta[name="stockwell-roll"]' });
  if (!nodeId) return null;
  const { attributes } = await cdp('DOM.getAttributes', { nodeId }) as { attributes: string[] };
  const mm = Number(attributes[attributes.indexOf('content') + 1]);
  return mm === 80 || mm === 58 ? mm : null;
}

/** The bill's height in CSS pixels (96 to an inch). */
export async function contentHeight(cdp: Cdp): Promise<number> {
  const { root } = await cdp('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: 'body' });
  const { model } = await cdp('DOM.getBoxModel', { nodeId });
  // margin quad: x1,y1 (top left) … x3,y3 (bottom right)
  return model.margin[5] - model.margin[1];
}

/** printToPDF settings for a roll bill (Electron takes inches): 2 mm margins, as the bill's @page gives a printer. */
export function rollPdfOptions(rollMm: number, heightPx: number) {
  const margin = 2 / 25.4;
  const height = Math.max(heightPx / 96 + 2 * margin + 0.05, 2);
  return { pageSize: { width: rollMm / 25.4, height: Math.min(height, 200) }, margins: { top: margin, bottom: margin, left: 0, right: 0 }, printBackground: true, preferCSSPageSize: false };
}
