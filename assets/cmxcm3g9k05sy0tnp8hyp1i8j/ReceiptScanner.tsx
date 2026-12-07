import React, { useEffect, useRef, useState } from "react";
import { createWorker } from "tesseract.js";

export interface ParsedReceiptLine {
  id: string;
  rawText: string;
  itemName: string;
  priceCents: number | null;
}

interface ReceiptScannerProps {
  onParsedLines?: (lines: ParsedReceiptLine[], rawOcrText: string, croppedDataUrl: string) => void;
}

const MAX_CANVAS_WIDTH = 1200;

function parseReceiptLines(text: string): ParsedReceiptLine[] {
  const priceRegex = /(-?\$?\d{1,4}[.,]\d{2})\s*$/;
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 3)
    .map((line, index) => {
      const match = line.match(priceRegex);
      if (!match) {
        return {
          id: `line-${index}-${Date.now()}`,
          rawText: line,
          itemName: line,
          priceCents: null,
        };
      }
      const numeric = parseFloat(match[1].replace(/[^0-9.-]/g, ""));
      const itemName = line.slice(0, match.index).replace(/\s+$/, "").trim() || line;
      return {
        id: `line-${index}-${Date.now()}`,
        rawText: line,
        itemName,
        priceCents: Number.isFinite(numeric) ? Math.round(numeric * 100) : null,
      };
    });
}

export const ReceiptScanner: React.FC<ReceiptScannerProps> = ({ onParsedLines }) => {
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [imageLoaded, setImageLoaded] = useState(false);
  const [threshold, setThreshold] = useState(165);
  const [keepBottomPercent, setKeepBottomPercent] = useState(82); // Keeps top 82%, crops bottom 18% PII
  const [isRunningOcr, setIsRunningOcr] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState("Upload a receipt photo to begin.");
  const [rawText, setRawText] = useState("");
  const [lines, setLines] = useState<ParsedReceiptLine[]>([]);

  const renderProcessedPreview = () => {
    const srcCanvas = sourceCanvasRef.current;
    const outCanvas = previewCanvasRef.current;
    if (!srcCanvas || !outCanvas || !imageLoaded) return;

    const fullW = srcCanvas.width;
    const fullH = srcCanvas.height;
    const cropHeight = Math.max(40, Math.round((fullH * keepBottomPercent) / 100));

    outCanvas.width = fullW;
    outCanvas.height = cropHeight;

    const srcCtx = srcCanvas.getContext("2d");
    const outCtx = outCanvas.getContext("2d");
    if (!srcCtx || !outCtx) return;

    const imageData = srcCtx.getImageData(0, 0, fullW, cropHeight);
    const data = imageData.data;

    // Grayscale + threshold pass for thermal receipt legibility
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const val = lum >= threshold ? 255 : 0;
      data[i] = val;
      data[i + 1] = val;
      data[i + 2] = val;
      data[i + 3] = 255;
    }

    outCtx.putImageData(imageData, 0, 0);
  };

  useEffect(() => {
    renderProcessedPreview();
  }, [imageLoaded, threshold, keepBottomPercent]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = img.width > MAX_CANVAS_WIDTH ? MAX_CANVAS_WIDTH / img.width : 1;
        const targetW = Math.round(img.width * scale);
        const targetH = Math.round(img.height * scale);

        const canvas = sourceCanvasRef.current ?? document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        ctx.drawImage(img, 0, 0, targetW, targetH);
        sourceCanvasRef.current = canvas;
        setImageLoaded(true);
        setKeepBottomPercent(82);
        setStatusText("Adjust threshold or bottom PII crop, then run OCR.");
      };
      if (typeof reader.result === "string") {
        img.src = reader.result;
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRunOcr = async () => {
    const outCanvas = previewCanvasRef.current;
    if (!outCanvas || !imageLoaded) return;

    setIsRunningOcr(true);
    setProgress(0);
    setStatusText("Initializing Tesseract OCR worker...");

    const dataUrl = outCanvas.toDataURL("image/png");

    try {
      const worker = await createWorker("eng", 1, {
        logger: (m) => {
          if (m.status === "recognizing text" && typeof m.progress === "number") {
            setProgress(Math.round(m.progress * 100));
            setStatusText(`Recognizing receipt text... ${Math.round(m.progress * 100)}%`);
          } else if (m.status) {
            setStatusText(m.status);
          }
        },
      });

      const { data } = await worker.recognize(dataUrl);
      await worker.terminate();

      const extracted = data.text ?? "";
      const parsed = parseReceiptLines(extracted);
      setRawText(extracted);
      setLines(parsed);
      setProgress(100);
      setStatusText(`Extracted ${parsed.length} lines. Review and edit before saving.`);
      onParsedLines?.(parsed, extracted, dataUrl);
    } catch (err) {
      setStatusText(err instanceof Error ? err.message : "OCR failed.");
    } finally {
      setIsRunningOcr(false);
    }
  };

  const updateLine = (id: string, patch: Partial<ParsedReceiptLine>) => {
    setLines((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-[#FAF9F6] p-5 text-[#0F172A] shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-4">
        <div>
          <span className="inline-block rounded bg-[#EFF6FF] px-2.5 py-0.5 text-xs font-bold tracking-wide text-[#1D4ED8]">
            CLIENT-SIDE OCR + PII CROP
          </span>
          <h2 className="mt-1 text-xl font-bold">Receipt Threshold &amp; Line Parser</h2>
          <p className="text-sm text-[#475569]">{statusText}</p>
        </div>

        <label className="cursor-pointer rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1E40AF]">
          Choose Receipt Photo
          <input
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleFileChange}
            className="hidden"
          />
        </label>
      </div>

      {imageLoaded && (
        <div className="mt-5 grid gap-5 md:grid-cols-2">
          <div className="space-y-4 rounded-lg border border-[#E2E8F0] bg-white p-4">
            <div>
              <div className="flex justify-between text-xs font-semibold text-[#475569]">
                <span>THRESHOLD CUTOFF</span>
                <span className="font-mono text-[#0F172A]">{threshold}</span>
              </div>
              <input
                type="range"
                min={60}
                max={230}
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value))}
                className="mt-1 w-full accent-[#1D4ED8]"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs font-semibold text-[#475569]">
                <span>BOTTOM PII CROP (KEEP TOP %)</span>
                <span className="font-mono text-[#0F172A]">{keepBottomPercent}%</span>
              </div>
              <input
                type="range"
                min={35}
                max={100}
                value={keepBottomPercent}
                onChange={(e) => setKeepBottomPercent(Number(e.target.value))}
                className="mt-1 w-full accent-[#DC2626]"
              />
              <p className="mt-1 text-xs text-[#475569]">
                Slide left to cut off card numbers, loyalty IDs, and cashier details at the bottom.
              </p>
            </div>

            <button
              type="button"
              disabled={isRunningOcr}
              onClick={handleRunOcr}
              className="w-full rounded-lg bg-[#059669] px-4 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
            >
              {isRunningOcr ? `Scanning (${progress}%)...` : "Run Tesseract OCR"}
            </button>

            {isRunningOcr && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#E2E8F0]">
                <div
                  className="h-full bg-[#1D4ED8] transition-all"
                  style={{ width: `${progress}%` }}
                />
              </div>
            )}
          </div>

          <div className="rounded-lg border border-[#E2E8F0] bg-white p-3">
            <canvas
              ref={previewCanvasRef}
              className="max-h-96 w-full rounded border border-[#E2E8F0] object-contain"
            />
          </div>
        </div>
      )}

      {!imageLoaded && (
        <div className="hidden">
          <canvas ref={previewCanvasRef} />
        </div>
      )}

      {lines.length > 0 && (
        <div className="mt-6 space-y-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-[#475569]">
            Parsed Lines ({lines.length})
          </h3>
          <div className="divide-y divide-[#E2E8F0] rounded-lg border border-[#E2E8F0] bg-white">
            {lines.map((line) => (
              <div
                key={line.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
              >
                <input
                  type="text"
                  value={line.itemName}
                  onChange={(e) => updateLine(line.id, { itemName: e.target.value })}
                  className="min-w-[200px] flex-1 rounded border border-transparent px-2 py-1 text-[#0F172A] hover:border-[#E2E8F0] focus:border-[#1D4ED8] focus:outline-none"
                />
                <span className="font-mono text-sm font-semibold tabular-nums text-[#0F172A]">
                  {line.priceCents !== null
                    ? `$${(line.priceCents / 100).toFixed(2)}`
                    : "—"}
                </span>
              </div>
            ))}
          </div>

          <details className="rounded-lg border border-[#E2E8F0] bg-white p-3 text-xs text-[#475569]">
            <summary className="cursor-pointer font-semibold text-[#0F172A]">
              View Raw OCR Output
            </summary>
            <pre className="mt-2 whitespace-pre-wrap font-mono">{rawText}</pre>
          </details>
        </div>
      )}
    </section>
  );
};