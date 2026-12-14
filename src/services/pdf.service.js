import { splitFontRuns, fontsForRuns } from "./fonts.service.js";

export function getPdfLib() {
  if (!window.PDFLib) throw new Error("PDF engine failed to load.");
  return window.PDFLib;
}

export async function loadPdf(file, options = {}) {
  const { PDFDocument } = getPdfLib();
  return PDFDocument.load(await file.arrayBuffer(), options);
}

export async function mergePdfs(files) {
  const { PDFDocument } = getPdfLib();
  const merged = await PDFDocument.create();
  for (const file of files) {
    const source = await loadPdf(file);
    const pages = await merged.copyPages(source, source.getPageIndices());
    pages.forEach((page) => merged.addPage(page));
  }
  return merged.save();
}

export async function extractPdfPages(file, pageIndexes) {
  const { PDFDocument } = getPdfLib();
  const source = await loadPdf(file);
  const output = await PDFDocument.create();
  const pages = await output.copyPages(source, pageIndexes);
  pages.forEach((page) => output.addPage(page));
  return output.save();
}

export async function deletePdfPages(file, pageIndexesToRemove) {
  const source = await loadPdf(file);
  const remove = new Set(pageIndexesToRemove);
  const keep = source.getPageIndices().filter((index) => !remove.has(index));
  if (!keep.length) throw new Error("Cannot remove every page from a PDF.");
  return extractPdfPages(file, keep);
}

export async function rotatePdfPages(file, pageIndexes, degrees) {
  const { PDFDocument, degrees: pdfDegrees } = getPdfLib();
  const source = await loadPdf(file);
  const output = await PDFDocument.create();
  const pages = await output.copyPages(source, source.getPageIndices());
  const selected = new Set(pageIndexes);
  pages.forEach((page, index) => {
    if (selected.has(index)) page.setRotation(pdfDegrees((page.getRotation().angle + Number(degrees)) % 360));
    output.addPage(page);
  });
  return output.save();
}

export async function addTextToPdf(file, text, options = {}) {
  const { StandardFonts, rgb } = getPdfLib();
  const pdf = await loadPdf(file);
  const pages = pdf.getPages();
  const pageIndex = pageNumber(options.page ?? 1, pages.length) - 1;
  const page = pages[pageIndex];
  const label = String(text || "").trim();
  if (!label) throw new Error("Enter text to add.");
  const runs = splitFontRuns(label);
  const fonts = await fontsForRuns(pdf, runs, await pdf.embedFont(StandardFonts.HelveticaBold));
  drawPdfRuns(page, runs, fonts, {
    x: finiteNumber(options.x ?? 72, "X coordinate"),
    y: finiteNumber(options.y ?? 720, "Y coordinate"),
    size: positiveNumber(options.size ?? 18, "Text size"),
    color: rgb(0.05, 0.09, 0.16),
  });
  return pdf.save();
}

export async function addSignatureImageToPdf(pdfFile, imageFile, options = {}) {
  const pdf = await loadPdf(pdfFile);
  const pages = pdf.getPages();
  const pageIndex = pageNumber(options.page ?? 1, pages.length) - 1;
  const page = pages[pageIndex];
  const imageBytes = new Uint8Array(await imageFile.arrayBuffer());
  const image = imageFile.type === "image/png"
    ? await pdf.embedPng(imageBytes)
    : await pdf.embedJpg(await canvasJpegBytes(imageFile));
  const width = positiveNumber(options.width ?? 180, "Signature width");
  const height = Math.max(1, width * (image.height / image.width));
  page.drawImage(image, {
    x: finiteNumber(options.x ?? 72, "X coordinate"),
    y: finiteNumber(options.y ?? 96, "Y coordinate"),
    width,
    height,
  });
  return pdf.save();
}

export async function addPdfPageNumbers(file, options = {}) {
  const { StandardFonts, rgb } = getPdfLib();
  const pdf = await loadPdf(file);
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = pdf.getPages();
  const fontSize = positiveNumber(options.fontSize ?? 10, "Font size");
  const margin = nonNegativeNumber(options.margin ?? 24, "Page margin");
  const prefix = String(options.prefix || "");
  pages.forEach((page, index) => {
    const { width } = page.getSize();
    const text = `${prefix}${index + 1}`;
    drawPdfText(page, text, {
      x: width / 2 - (text.length * fontSize * 0.25),
      y: margin,
      size: fontSize,
      font,
      color: rgb(0.12, 0.16, 0.24),
    });
  });
  return pdf.save();
}

export async function watermarkPdf(file, text, options = {}) {
  const { StandardFonts, rgb, degrees: pdfDegrees } = getPdfLib();
  const pdf = await loadPdf(file);
  const label = String(text || "Watermark").trim();
  if (!label) throw new Error("Enter watermark text.");
  const runs = splitFontRuns(label);
  const fonts = await fontsForRuns(pdf, runs, await pdf.embedFont(StandardFonts.HelveticaBold));
  const size = positiveNumber(options.size ?? 48, "Watermark size");
  const opacity = clamp(finiteNumber(options.opacity ?? 0.18, "Opacity"), 0.05, 0.6);
  const rotation = finiteNumber(options.rotation ?? -32, "Rotation");
  pdf.getPages().forEach((page) => {
    const { width, height } = page.getSize();
    drawPdfRuns(page, runs, fonts, {
      x: width * 0.18,
      y: height * 0.48,
      size,
      color: rgb(0.1, 0.16, 0.28),
      opacity,
      rotate: pdfDegrees(rotation),
    });
  });
  return pdf.save();
}

// A watermark is usually a company logo or a seal, not a sentence, so this is
// the same idea as watermarkPdf with the drawn content swapped from text to an
// image — same defaults (centered, semi-transparent, diagonal), so switching
// modes in the UI does not also mean relearning the controls.
const WATERMARK_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"]);

export async function watermarkImagePdf(file, imageFile, options = {}) {
  const { degrees: pdfDegrees } = getPdfLib();
  if (!imageFile || !WATERMARK_IMAGE_TYPES.has(imageFile.type)) {
    throw new Error("Choose a PNG, JPG, WEBP, GIF, or BMP image to use as the watermark.");
  }
  const pdf = await loadPdf(file);
  const imageBytes = new Uint8Array(await imageFile.arrayBuffer());
  const image = imageFile.type === "image/png"
    ? await pdf.embedPng(imageBytes)
    : await pdf.embedJpg(await canvasJpegBytes(imageFile));
  const opacity = clamp(finiteNumber(options.opacity ?? 0.18, "Opacity"), 0.05, 0.6);
  const rotation = finiteNumber(options.rotation ?? -32, "Rotation");
  // A fraction of page width, not an absolute size, so the same watermark
  // reads the same on an A4 page and on a wide engineering drawing.
  const widthFraction = clamp(finiteNumber(options.widthFraction ?? 0.4, "Width"), 0.05, 1);
  pdf.getPages().forEach((page) => {
    const { width: pageWidth, height: pageHeight } = page.getSize();
    const width = pageWidth * widthFraction;
    const height = width * (image.height / image.width);
    page.drawImage(image, {
      x: pageWidth / 2 - width / 2,
      y: pageHeight / 2 - height / 2,
      width,
      height,
      opacity,
      rotate: pdfDegrees(rotation),
    });
  });
  return pdf.save();
}

export async function cleanPdfMetadata(file) {
  const { PDFName } = getPdfLib();
  const pdf = await loadPdf(file, { updateMetadata: false });
  const infoReference = pdf.context.trailerInfo.Info;
  if (infoReference) {
    pdf.context.delete(infoReference);
    delete pdf.context.trailerInfo.Info;
  }
  // The Info dictionary is only half the story: Word/Acrobat/Chrome also write an
  // XMP packet on the catalog that repeats author/title/CreatorTool, so a file
  // cleaned above would still carry the same identifying data.
  removeEntry(pdf, pdf.catalog, PDFName.of("Metadata"));
  // Private application data (Word, Illustrator, ...) can also name the author.
  removeEntry(pdf, pdf.catalog, PDFName.of("PieceInfo"));
  pdf.getPages().forEach((page) => removeEntry(pdf, page.node, PDFName.of("PieceInfo")));
  return pdf.save();
}

function removeEntry(pdf, dict, key) {
  const value = dict.get(key);
  if (!value) return;
  pdf.context.delete(value);
  dict.delete(key);
}

export async function textToPdf(text) {
  const { PDFDocument, StandardFonts, rgb } = getPdfLib();
  const pdf = await PDFDocument.create();
  const pageWidth = 612;
  const pageHeight = 792;
  const margin = 54;
  const fontSize = 11;
  const lineHeight = 16;
  const maxWidth = pageWidth - margin * 2;
  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const value = String(text || "");
  if (!value.trim()) throw new Error("Enter text to create a PDF.");
  const paragraphs = value.split(/\r?\n/).map((paragraph) => splitFontRuns(paragraph || " "));
  const fonts = await fontsForRuns(pdf, paragraphs.flat(), await pdf.embedFont(StandardFonts.Helvetica));
  paragraphs.forEach((runs) => {
    const lines = wrapRuns(runs, maxWidth, fonts, fontSize);
    lines.forEach((lineRuns) => {
      if (y < margin) {
        page = pdf.addPage([pageWidth, pageHeight]);
        y = pageHeight - margin;
      }
      drawPdfRuns(page, lineRuns, fonts, { x: margin, y, size: fontSize, color: rgb(0.05, 0.05, 0.05) });
      y -= lineHeight;
    });
  });
  return pdf.save();
}

// A4 in PostScript points.
export const A4_PAGE = { width: 595.28, height: 841.89 };
const IMAGE_PAGE_MARGIN = 36;

/**
 * Page box and draw rectangle for one image, in PDF points.
 *
 * An image's width and height are PIXELS. A PDF page is measured in points,
 * one of which is 1/72 inch, so passing pixels straight to addPage made a
 * 3024x4032 phone photo into a 42x56 INCH page: correct-looking on screen,
 * unprintable on any paper anyone owns. Neither mode below can do that — both
 * derive the page from A4, so the pixel count only sets the shape.
 *
 * "a4"    every page the same printable size, image centred inside a margin.
 * "match" borderless page shaped like the image, longest side one A4 length.
 */
export function imagePageLayout(imageWidth, imageHeight, mode = "a4", margin = IMAGE_PAGE_MARGIN) {
  const width = Number(imageWidth) > 0 ? Number(imageWidth) : 1;
  const height = Number(imageHeight) > 0 ? Number(imageHeight) : 1;

  if (mode === "match") {
    const scale = A4_PAGE.height / Math.max(width, height);
    const pageWidth = width * scale;
    const pageHeight = height * scale;
    return { pageWidth, pageHeight, x: 0, y: 0, width: pageWidth, height: pageHeight };
  }

  // Turn the page to the image rather than the image to the page: a landscape
  // photo on a portrait page would sit in a letterbox with half the page empty.
  const landscape = width > height;
  const pageWidth = landscape ? A4_PAGE.height : A4_PAGE.width;
  const pageHeight = landscape ? A4_PAGE.width : A4_PAGE.height;
  const boxWidth = Math.max(1, pageWidth - margin * 2);
  const boxHeight = Math.max(1, pageHeight - margin * 2);
  const scale = Math.min(boxWidth / width, boxHeight / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  return {
    pageWidth,
    pageHeight,
    x: (pageWidth - drawWidth) / 2,
    y: (pageHeight - drawHeight) / 2,
    width: drawWidth,
    height: drawHeight,
  };
}

export async function imagesToPdf(files, options = {}) {
  const mode = options.pageSize === "match" ? "match" : "a4";
  const { PDFDocument } = getPdfLib();
  const pdf = await PDFDocument.create();
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const image = file.type === "image/png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(await canvasJpegBytes(file));
    const layout = imagePageLayout(image.width, image.height, mode);
    const page = pdf.addPage([layout.pageWidth, layout.pageHeight]);
    page.drawImage(image, { x: layout.x, y: layout.y, width: layout.width, height: layout.height });
  }
  return pdf.save();
}

async function canvasJpegBytes(file) {
  if (file.type === "image/jpeg") return new Uint8Array(await file.arrayBuffer());
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot create a 2D image workspace.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob) throw new Error("This browser cannot convert that image to JPEG.");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close?.();
  }
}

// Wraps on measured text width, not character count: 86 wide glyphs ("WWW...")
// are far wider than 86 narrow ones, so counting characters clipped uppercase
// text off the right edge of the page.
function wrapRuns(runs, maxWidth, fonts, size) {
  const measure = (kind, value) => measurePdfText(fonts.get(kind), value, size);
  // Word/space tokens that remember which font they draw with.
  const tokens = [];
  runs.forEach((run) => {
    run.text.split(/(\s+)/).forEach((piece) => {
      if (piece) tokens.push({ kind: run.kind, text: piece, space: /^\s+$/.test(piece) });
    });
  });
  const lines = [];
  let line = [];
  let lineWidth = 0;
  // Adjacent same-font tokens merge back into one run, so a line draws as a
  // few text-showing operations and extracts as normally spaced text — not as
  // one operation per word.
  const mergeLine = (parts) => {
    const merged = [];
    parts.forEach((part) => {
      const last = merged[merged.length - 1];
      if (last && last.kind === part.kind) last.text += part.text;
      else merged.push({ kind: part.kind, text: part.text });
    });
    return merged;
  };
  const pushLine = () => {
    while (line.length && /^\s+$/.test(line[line.length - 1].text)) line.pop();
    if (line.length) lines.push(mergeLine(line));
    line = [];
    lineWidth = 0;
  };
  tokens.forEach((token) => {
    if (token.space) {
      if (!line.length) return; // no leading spaces on a wrapped line
      line.push({ kind: token.kind, text: token.text });
      lineWidth += measure(token.kind, token.text);
      return;
    }
    let text = token.text;
    let width = measure(token.kind, text);
    if (line.length && lineWidth + width > maxWidth) pushLine();
    // An unbroken token wider than the page is split into measured chunks. No
    // character is ever dropped: every chunk is pushed before the tail moves on.
    while (width > maxWidth) {
      const cut = fittingPrefixLength(text, maxWidth, (value) => measure(token.kind, value));
      if (cut >= text.length) break;
      lines.push([{ kind: token.kind, text: text.slice(0, cut) }]);
      text = text.slice(cut);
      width = measure(token.kind, text);
    }
    line.push({ kind: token.kind, text });
    lineWidth += width;
  });
  pushLine();
  if (!lines.length) lines.push([]); // an empty paragraph still takes a blank line
  return lines;
}

/**
 * Draw same-font runs (from splitFontRuns) one after another, advancing along
 * the (possibly rotated) baseline, each run with its own font from `fonts`.
 */
function drawPdfRuns(page, runs, fonts, options) {
  const { x, y, size, color, opacity, rotate } = options;
  const radians = rotate ? (rotate.angle * Math.PI) / 180 : 0;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  let cx = x;
  let cy = y;
  runs.forEach((run) => {
    if (!run.text) return;
    const font = fonts.get(run.kind);
    drawPdfText(page, run.text, { x: cx, y: cy, size, font, color, opacity, rotate });
    const width = measurePdfText(font, run.text, size);
    cx += width * cos;
    cy += width * sin;
  });
}

// Longest prefix (at least one character) that still fits maxWidth. Binary
// search, not a one-character-at-a-time walk back — a linear scan re-measures a
// long token thousands of times and freezes the tab.
function fittingPrefixLength(token, maxWidth, measure) {
  let low = 1;
  let high = token.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(token.slice(0, middle)) <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return low;
}

// Exported so the in-place text editor (pdf-textedit.service) can redraw
// replacement text through the same Latin-1 safe-draw guard.
export function drawPdfText(page, text, options) {
  try {
    page.drawText(text, options);
  } catch (error) {
    throw latin1Error(error);
  }
}

// Measuring throws the same encoding error as drawing, so it needs the same guard.
function measurePdfText(font, text, size) {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch (error) {
    throw latin1Error(error);
  }
}

// pdf-lib's standard fonts only cover WinAnsi (Latin-1). Turn its cryptic
// "WinAnsi cannot encode ..." error into a clear, user-facing message.
function latin1Error(error) {
  if (/cannot encode|WinAnsi/i.test(String(error?.message))) {
    return new Error("This PDF text tool supports Latin-1 characters only (no CJK/emoji).");
  }
  return error;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
}

function finiteNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${label} must be a valid number.`);
  return number;
}

function positiveNumber(value, label) {
  const number = finiteNumber(value, label);
  if (number <= 0) throw new Error(`${label} must be greater than zero.`);
  return number;
}

function nonNegativeNumber(value, label) {
  const number = finiteNumber(value, label);
  if (number < 0) throw new Error(`${label} cannot be negative.`);
  return number;
}

function pageNumber(value, pageCount) {
  const number = finiteNumber(value, "Page number");
  if (!Number.isInteger(number) || number < 1 || number > pageCount) {
    throw new Error(`Page number must be between 1 and ${pageCount}.`);
  }
  return number;
}
