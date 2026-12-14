import { createRequire } from "node:module";
import path from "node:path";

interface PdfTextItem {
  str?: string;
}

interface PdfPage {
  getTextContent(): Promise<{ items: PdfTextItem[] }>;
}

interface PdfDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  destroy(): Promise<void>;
}

interface PdfDocumentTask {
  promise: Promise<PdfDocument>;
}

interface PdfjsModule {
  getDocument(options: Record<string, unknown>): PdfDocumentTask;
}

const require = createRequire(import.meta.url);
let pdfjs: PdfjsModule | undefined;
let pdfRoot: string | undefined;

function loadPdfjs(): { pdfjs: PdfjsModule; root: string } {
  if (!pdfjs) {
    pdfjs = require("pdfjs-dist/legacy/build/pdf.js") as PdfjsModule;
    pdfRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
  }
  return { pdfjs, root: pdfRoot as string };
}

/** 用文件头判断 PDF，避免只看 Content-Type。 */
export function isPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  return (
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d //   -
  );
}

export interface PdfTextResult {
  text: string;
  pages: number;
  /** 因为 maxPages 限制没有读取的页数 */
  skippedPages: number;
}

/**
 * 提取 PDF 文本。
 *
 * 使用 pdfjs-dist 的 legacy build，并显式提供 CMap/standard fonts，
 * 否则中文等 CID 字体会整段丢失。只做文本提取，不需要 canvas。
 */
export async function extractPdfText(bytes: Uint8Array, maxPages = 300): Promise<PdfTextResult> {
  const { pdfjs: library, root } = loadPdfjs();
  let document: PdfDocument;
  try {
    document = await library.getDocument({
      data: bytes,
      isEvalSupported: false,
      useSystemFonts: true,
      disableFontFace: true,
      cMapUrl: path.join(root, "cmaps") + path.sep,
      cMapPacked: true,
      standardFontDataUrl: path.join(root, "standard_fonts") + path.sep,
      verbosity: 0,
    }).promise;
  } catch (error) {
    throw new Error(`PDF 解析失败：${(error as Error).message}`);
  }

  const total = document.numPages;
  const pages = Math.min(total, Math.max(1, maxPages));
  const chunks: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => (typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .replace(/[ \t]+/g, " ")
        .trim();
      if (text) chunks.push(text);
    }
  } catch (error) {
    throw new Error(`PDF 文本提取失败：${(error as Error).message}`);
  } finally {
    await document.destroy().catch(() => undefined);
  }

  return {
    text: chunks.join("\n\n"),
    pages,
    skippedPages: Math.max(0, total - pages),
  };
}
