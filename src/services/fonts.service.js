// Unicode text for PDF drawing tools.
//
// pdf-lib's 14 standard fonts encode WinAnsi (Latin-1) only. When drawn text
// needs more than that, one vendored Noto font is embedded (subset, so the
// output carries only the glyphs it uses) instead of refusing the text:
//
//   NotoSans-Regular.ttf    Latin extended, Cyrillic, Greek
//   NotoSansSC-Regular.ttf  CJK (Simplified-Chinese glyph forms) plus Latin
//   NotoEmoji-Regular.ttf   monochrome emoji
//
// Mixed-script strings are split into per-font runs (splitFontRuns) so emoji,
// CJK and Latin in one string each draw from the font that has their glyphs.
// The fonts are served from this origin like every other vendored engine —
// picking one up is a same-origin fetch, never a CDN call.
//
// The SC font must stay a TrueType (glyf) build: fontkit's CFF subsetter
// emitted corrupt CIDFontType0C programs from the OTF build (OTS "Bad
// offSize", garbage glyphs in Preview/poppler), which the in-app pdf.js
// preview silently masked by falling back to ToUnicode data.

const FONT_FILES = {
  sans: "NotoSans-Regular.ttf",
  cjk: "NotoSansSC-Regular.ttf",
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
// Characters that extend whatever run they follow: ZWJ, variation selectors,
// skin-tone modifiers, combining marks.
const RUN_EXTENDERS = /[\u200d\ufe0e\ufe0f\u{1f3fb}-\u{1f3ff}\u0300-\u036f]/u;

// Which vendored font a string needs, or null when the standard fonts cover it.
export function unicodeFontFor(text) {
  const value = String(text || "");
  if (isWinAnsiEncodable(value)) return null;
  if (CJK.test(value)) return "cjk";
  if (EMOJI.test(value)) return "emoji";
  return "sans";
}

/**
 * Split a string into same-font runs: [{ kind, text }] where kind is null
 * (standard font covers it), "sans", "cjk", or "emoji". Adjacent characters
 * of one class merge; joiners/modifiers stay with the run they extend.
 */
export function splitFontRuns(text) {
  const value = String(text || "");
  const raw = [];
  let current = null;
  for (const ch of value) {
    let cls;
    if (current && RUN_EXTENDERS.test(ch)) cls = current.cls;
    else if (EMOJI.test(ch)) cls = "emoji";
    else if (CJK.test(ch)) cls = "cjk";
    else cls = "base";
    if (current && current.cls === cls) {
      current.text += ch;
    } else {
      current = { cls, text: ch };
      raw.push(current);
    }
  }
  // A base run has no CJK/emoji characters, so unicodeFontFor resolves it to
  // null (WinAnsi) or "sans" exactly as the per-run rule requires.
  return raw.map((run) => ({
    kind: run.cls === "base" ? unicodeFontFor(run.text) : run.cls,
    text: run.text,
  }));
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

let fontkitShim = null;

// pdf-lib's embedder consumes the old @pdf-lib/fontkit stream API
// (subset.encodeStream().on("data"/"end")); modern fontkit only has
// subset.encode(). The upstream library is used because its TrueType
// subsetter is correct where the stale fork dropped glyphs outright.
async function loadFontkit() {
  if (!fontkitShim) {
    const mod = await import("fontkit");
    const real = mod.default && mod.default.create ? mod.default : mod;
    fontkitShim = {
      create(bytes) {
        const font = real.create(bytes);
        const createSubset = font.createSubset.bind(font);
        font.createSubset = () => {
          const subset = createSubset();
          subset.encodeStream = () => {
            const handlers = {};
            const stream = {
              on(event, callback) {
                handlers[event] = callback;
                if (handlers.data && handlers.end) {
                  queueMicrotask(() => {
                    handlers.data(subset.encode());
                    handlers.end();
                  });
                }
                return stream;
              },
            };
            return stream;
          };
          return subset;
        };
        return font;
      },
    };
  }
  return fontkitShim;
}

async function embeddedFont(pdf, kind) {
  let perDoc = embeddedFonts.get(pdf);
  if (!perDoc) embeddedFonts.set(pdf, (perDoc = new Map()));
  if (!perDoc.has(kind)) {
    pdf.registerFontkit(await loadFontkit());
    perDoc.set(kind, await pdf.embedFont(await loadFontBytes(kind), { subset: true }));
  }
  return perDoc.get(kind);
}

/**
 * Fonts for a set of runs from splitFontRuns: Map(kind -> PDFFont), with the
 * null kind mapped to the given standard font. Embeds each needed Noto font
 * once, so callers can then measure and draw runs synchronously.
 */
export async function fontsForRuns(pdf, runs, standardFont) {
  const fonts = new Map([[null, standardFont]]);
  for (const run of runs) {
    if (!fonts.has(run.kind)) fonts.set(run.kind, await embeddedFont(pdf, run.kind));
  }
  return fonts;
}

// Visible for tests.
export const UNICODE_FONT_FILES = { ...FONT_FILES };
