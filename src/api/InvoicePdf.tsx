import { Download, Expand, FileText, Printer, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { ApiError, type SecuredApiClient } from "./client";
import type { Invoice } from "../projects/invoices";

type Props = { client: SecuredApiClient; tenant: string; invoice: Invoice; onReview?: (proof: string) => void };

function pdfError(error: unknown) {
  if (error instanceof ApiError) {
    if ([401, 403].includes(error.status)) return "Access to the original invoice is no longer available. Refresh the register or ask Morris to review access.";
    if (error.status === 409) return "The invoice changed or another QuickBooks operation is running. Refresh the register and retry.";
  }
  return "The original QuickBooks invoice could not be opened. Retry or ask Morris to verify it.";
}

function downloadPdf(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: "quickbooks-invoice.pdf" });
  document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function InvoicePdfActions(props: Props) {
  const [open, setOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  async function download() {
    const controller = new AbortController();
    pending.current = controller; setDownloading(true); setError("");
    try {
      const { blob } = await props.client.invoicePdf(props.tenant, props.invoice.id, "download", controller.signal);
      if (!controller.signal.aborted) downloadPdf(blob);
    } catch (problem) { if (!controller.signal.aborted) setError(pdfError(problem)); }
    finally { if (!controller.signal.aborted) setDownloading(false); }
  }
  return <div className="mi-invoice-document">
    {props.invoice.pdfAvailable
      ? <><button type="button" className="secure-secondary" onClick={() => setOpen(true)}><FileText size={15} aria-hidden="true" /> View invoice</button>
        <button type="button" className="secure-secondary" disabled={downloading} onClick={() => void download()}>
          <Download size={15} aria-hidden="true" /> {downloading ? "Downloading…" : "Download PDF"}</button></>
      : <small>{props.invoice.classification === "verification" ? "Original PDF unavailable while the project is verified" :
        "Original PDF available after Morris reviews it"}</small>}
    {error && <small role="alert">{error}</small>}
    {open && <InvoicePdfDialog {...props} close={() => setOpen(false)} />}
  </div>;
}

function InvoicePdfDialog({ client, tenant, invoice, close, onReview }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [proof, setProof] = useState<string>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState("");
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [full, setFull] = useState(false);
  const [epoch, retry] = useState(0);
  const operation = useRef<AbortController>(undefined);
  const label = invoice.number ? "Invoice " + invoice.number : "Original invoice";
  useEffect(() => { dialog.current?.showModal(); return () => operation.current?.abort(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let document: PDFDocumentProxy | undefined;
    setLoading(true); setPdf(undefined); setProof(undefined); setError("");
    void (async () => {
      try {
        const [{ blob, proof }, renderer] = await Promise.all([client.invoicePdf(tenant, invoice.id, "view", controller.signal), import("./invoice-pdf-renderer")]);
        if (controller.signal.aborted) return;
        document = await renderer.loadInvoicePdf(blob);
        if (controller.signal.aborted) { await document.loadingTask.destroy(); return; }
        setPage(1); setPdf(document); setProof(proof);
      } catch (problem) { if (!controller.signal.aborted) setError(pdfError(problem)); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => { controller.abort(); void document?.loadingTask.destroy().catch(() => undefined); };
  }, [client, tenant, invoice.id, epoch]);
  const [rendering, setRendering] = useState(false);
  useEffect(() => {
    if (!pdf || !canvas.current) return;
    let canceled = false;
    const target = canvas.current;
    setRendering(true);
    void import("./invoice-pdf-renderer").then(renderer => renderer.renderInvoicePage(pdf, page, target, zoom / 100))
      .catch(() => { if (!canceled) setError("QuickBooks returned a document this browser could not display."); })
      .finally(() => { if (!canceled) setRendering(false); });
    return () => { canceled = true; };
  }, [pdf, page, zoom]);

  async function output(intent: "download" | "print") {
    const controller = new AbortController();
    operation.current = controller;
    setAction(intent); setError("");
    try {
      const { blob } = await client.invoicePdf(tenant, invoice.id, intent, controller.signal);
      if (controller.signal.aborted) return;
      if (intent === "download") {
        downloadPdf(blob);
        return;
      }
      const renderer = await import("./invoice-pdf-renderer");
      const original = await renderer.loadInvoicePdf(blob);
      const print = document.createElement("div");
      print.className = "mi-invoice-print-pages";
      try {
        if (original.numPages > 50) { setError("Download the original PDF to print documents over 50 pages."); return; }
        for (let n = 1; n <= original.numPages; n++) {
          if (controller.signal.aborted) return;
          const sheet = document.createElement("canvas");
          await renderer.renderInvoicePage(original, n, sheet, 1.7);
          print.append(sheet);
        }
        if (controller.signal.aborted) return;
        document.body.append(print);
        document.body.classList.add("mi-print-invoice");
        window.print();
      } finally {
        print.remove(); document.body.classList.remove("mi-print-invoice");
        await original.loadingTask.destroy();
      }
    } catch (problem) { if (!controller.signal.aborted) setError(pdfError(problem)); }
    finally { if (!controller.signal.aborted) setAction(""); }
  }

  return <dialog ref={dialog} className="mi-invoice-pdf" data-full={full} onClose={close} aria-label={label + " · original QuickBooks PDF"}>
    <header><div><h3>{label}</h3><p>Original QuickBooks Online document</p></div>
      <button type="button" className="secure-secondary" aria-label={full ? "Exit full-screen preview" : "Full-screen preview"} onClick={() => setFull(!full)}><Expand size={17} /></button>
      <button type="button" className="secure-secondary" aria-label="Close invoice" onClick={() => dialog.current?.close()}><X size={18} /></button>
    </header>
    <div className="mi-invoice-pdf-sheet" aria-busy={loading || rendering}>
      {loading && <p role="status">Loading original invoice…</p>}
      {error && <div role="alert"><p>{error}</p><button type="button" onClick={() => retry(old => old + 1)}>Retry preview</button></div>}
      {pdf && <canvas key={page + "-" + zoom} ref={canvas} role="img" aria-label={"Invoice page " + page + " of " + pdf.numPages} />}
    </div>
    <footer>
      {pdf && <>
        <div className="mi-invoice-pdf-controls">
          <button type="button" className="secure-secondary" aria-label="Previous PDF page" disabled={page <= 1 || rendering} onClick={() => setPage(page - 1)}>‹</button>
          <span>Page {page} of {pdf.numPages}</span>
          <button type="button" className="secure-secondary" aria-label="Next PDF page" disabled={page >= pdf.numPages || rendering} onClick={() => setPage(page + 1)}>›</button>
          <button type="button" className="secure-secondary" aria-label="Zoom out" disabled={zoom <= 75 || rendering} onClick={() => setZoom(zoom - 25)}>−</button>
          <span>{zoom}%</span>
          <button type="button" className="secure-secondary" aria-label="Zoom in" disabled={zoom >= 200 || rendering} onClick={() => setZoom(zoom + 25)}>+</button>
        </div>
        <button type="button" className="secure-secondary" disabled={!!action} onClick={() => void output("download")}><Download size={16} /> Download PDF</button>
        <button type="button" className="secure-secondary" disabled={!!action} onClick={() => void output("print")}><Printer size={16} /> Print invoice</button>
        {onReview && proof && <button type="button" disabled={rendering || !!error} onClick={() => { onReview(proof); dialog.current?.close(); }}>Mark original PDF reviewed</button>}
      </>}
      {action && <span role="status">{action === "print" ? "Preparing print…" : "Preparing download…"}</span>}
    </footer>
  </dialog>;
}
