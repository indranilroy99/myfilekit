// Unicode text for PDF drawing tools.
//
// pdf-lib's 14 standard fonts encode WinAnsi (Latin-1) only. When drawn text
// needs more than that, one vendored Noto font is embedded (subset, so the
// output carries only the glyphs it uses) instead of refusing the text:
//
//   NotoSans-Regular.ttf    Latin extended, Cyrillic, Greek
//   NotoSansSC-Regular.otf  CJK (Simplified-Chinese glyph forms) plus Latin
//   NotoEmoji-Regular.ttf   monochrome emoji
//
// One font per string: text mixing emoji WITH CJK in the same string renders
// from the CJK font and shows placeholder boxes for the emoji. The fonts are
// served from this origin like every other vendored engine — picking one up
// is a same-origin fetch, never a CDN call.

const FONT_FILES = {
  sans: "NotoSans-Regular.ttf",
  cjk: "NotoSansSC-Regular.otf",
  emoji: "NotoEmoji-Regular.ttf",
};

// WinAnsi is Latin-1 plus these 0x80–0x9F substitutions (PDF spec annex D).
const WINANSI_EXTRAS = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

export function isWinAnsiEncodable(text) {
  for (const ch of String(text || "")) {
    const code = ch.codePointAt(0);
    if (code <= 0xff) continue;
    if (!WINANSI_EXTRAS.has(ch)) return false;
  }
  return true;
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u;
const EMOJI = /\p{Extended_Pictographic}/u;

// Which vendored font a string needs, or null when the standard fonts cover it.
export function unicodeFontFor(text) {
  const value = String(text || "");
  if (isWinAnsiEncodable(value)) return null;
  if (CJK.test(value)) return "cjk";
  if (EMOJI.test(value)) return "emoji";
  return "sans";
}

const fontBytesCache = new Map(); // kind -> Promise<Uint8Array>
const embeddedFonts = new WeakMap(); // PDFDocument -> Map(kind -> PDFFont)

async function loadFontBytes(kind) {
  if (!fontBytesCache.has(kind)) {
    fontBytesCache.set(kind, (async () => {
      const file = FONT_FILES[kind];
      if (typeof window !== "undefined" && typeof window.document !== "undefined") {
        const response = await fetch(`/assets/vendor/fonts/${file}`);
        if (!response.ok) throw new Error("The Unicode font could not be loaded from this origin.");
        return new Uint8Array(await response.arrayBuffer());
      }
      const { readFile } = await import("node:fs/promises");
      // @vite-ignore keeps Vite from turning this Node-only path into a
      // build-time glob that imports every file in the fonts directory.
      return new Uint8Array(await readFile(new URL(/* @vite-ignore */ `../../assets/vendor/fonts/${file}`, import.meta.url)));
    })().catch((error) => {
      fontBytesCache.delete(kind); // a failed fetch must not poison later tries
      throw error;
    }));
  }
  return fontBytesCache.get(kind);
}

/**
 * The font to draw `text` with: the given standard font when WinAnsi covers
 * the text, otherwise a Noto font embedded (once per document, subset) for
 * the script the text needs.
 */
export async function fontForText(pdf, text, standardFont) {
  const kind = unicodeFontFor(text);
  if (!kind) return standardFont;
  let perDoc = embeddedFonts.get(pdf);
  if (!perDoc) embeddedFonts.set(pdf, (perDoc = new Map()));
  if (!perDoc.has(kind)) {
    const fontkit = (await import("@pdf-lib/fontkit")).default;
    pdf.registerFontkit(fontkit);
    perDoc.set(kind, await pdf.embedFont(await loadFontBytes(kind), { subset: true }));
  }
  return perDoc.get(kind);
}

// Visible for tests.
export const UNICODE_FONT_FILES = { ...FONT_FILES };
