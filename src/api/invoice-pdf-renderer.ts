import { AnnotationMode, getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";

export async function loadInvoicePdf(blob: Blob) {
  GlobalWorkerOptions.workerSrc = import.meta.env.MODE
    ? new URL("../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href
    : new URL("/pdf.worker.min.mjs", location.origin).href;
  return await getDocument({
    data: await blob.arrayBuffer(), disableFontFace: true, useSystemFonts: true, useWasm: false, enableXfa: false,
    stopAtErrors: true, maxImageSize: 32_000_000,
  }).promise;
}

export async function renderInvoicePage(pdf: PDFDocumentProxy, number: number, canvas: HTMLCanvasElement, zoom: number) {
  const page = await pdf.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(zoom, 2600 / Math.max(base.width, base.height)) });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const task = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE, background: "#ffffff" });
  await task.promise;
  page.cleanup();
}
