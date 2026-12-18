import { Score, keySignatureLabel } from "./scoreModel";
import {
  LayoutNoteSegment,
  LayoutPart,
  ScoreLayout,
  STAFF_LINE_GAP,
  beatLabel,
  layoutScore,
  staffLineYs,
} from "./scoreLayout";

/**
 * Printable vector score. Deterministic SVG (no external fonts/assets) that is
 * suitable for `window.print()`, PNG-preview captures and SVG delivery.
 */

const TREBLE_SHARP_STEPS = [38, 35, 39, 36, 33, 37, 34];
const TREBLE_FLAT_STEPS = [34, 37, 33, 36, 31, 35, 30];
const BASS_SHARP_STEPS = [24, 21, 25, 22, 19, 23, 20];
const BASS_FLAT_STEPS = [20, 23, 19, 22, 18, 21, 17];
const ALTO_SHARP_STEPS = [31, 28, 32, 29, 26, 30, 27];
const ALTO_FLAT_STEPS = [27, 30, 26, 29, 25, 28, 24];

const CLEF_GLYPH: Record<string, string> = {
  treble: "𝄞",
  bass: "𝄢",
  alto: "𝄡",
  percussion: "𝄥",
};

function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface ScoreSvgOptions {
  layout?: ScoreLayout;
  pageWidth?: number;
  background?: string;
  color?: string;
  showMarkers?: boolean;
  showPartNames?: boolean;
  showMeasureNumbers?: boolean;
  title?: string;
}

function keyGlyphSteps(clef: string, fifths: number): number[] {
  const sharps = clef === "bass" ? BASS_SHARP_STEPS : clef === "alto" ? ALTO_SHARP_STEPS : TREBLE_SHARP_STEPS;
  const flats = clef === "bass" ? BASS_FLAT_STEPS : clef === "alto" ? ALTO_FLAT_STEPS : TREBLE_FLAT_STEPS;
  const count = Math.max(-7, Math.min(7, Math.round(fifths)));
  const steps = count >= 0 ? sharps.slice(0, count) : flats.slice(0, -count);
  return steps;
}

function noteheadPath(x: number, y: number, hollow: boolean): string {
  const rx = 5.4;
  const ry = 3.9;
  const rotation = -20;
  const path = `M ${x - rx} ${y} a ${rx} ${ry} ${rotation} 1 0 ${rx * 2} 0 a ${rx} ${ry} ${rotation} 1 0 ${-rx * 2} 0`;
  return hollow ? path : `${path} Z`;
}

function drawNote(note: LayoutNoteSegment, color: string): string {
  const out: string[] = [];
  // Ledger lines use the same step->pixel mapping as the note.
  const staffBottom = note.y + note.staffStep * (STAFF_LINE_GAP / 2);
  for (const step of note.ledgerLines) {
    const y = staffBottom - step * (STAFF_LINE_GAP / 2);
    out.push(`<line x1="${(note.x - 9).toFixed(2)}" y1="${y.toFixed(2)}" x2="${(note.x + 9).toFixed(2)}" y2="${y.toFixed(2)}" stroke="${color}" stroke-width="1"/>`);
  }
  const stemX = note.stemUp ? note.x + 5 : note.x - 5;
  const stemEnd = note.stemUp ? note.y - 28 : note.y + 28;
  if (note.segment.type !== "whole") {
    out.push(`<line x1="${stemX.toFixed(2)}" y1="${note.y.toFixed(2)}" x2="${stemX.toFixed(2)}" y2="${stemEnd.toFixed(2)}" stroke="${color}" stroke-width="1.1"/>`);
    for (let flag = 0; flag < note.flags; flag++) {
      const fy = stemEnd + (note.stemUp ? 0 : -flag * 5) + (note.stemUp ? flag * 5 : 0);
      out.push(
        `<path d="M ${stemX.toFixed(2)} ${fy.toFixed(2)} q 9 5 8 13" fill="none" stroke="${color}" stroke-width="1.4"/>`
      );
    }
  }
  out.push(
    `<path d="${noteheadPath(note.x, note.y, note.hollow)}" fill="${note.hollow ? "none" : color}" stroke="${color}" stroke-width="1.1"/>`
  );
  if (note.accidental) {
    const symbol =
      note.spelled.alter === 2
        ? "𝄪"
        : note.spelled.alter === -2
          ? "𝄫"
          : note.spelled.alter === 1
            ? "♯"
            : note.spelled.alter === -1
              ? "♭"
              : "♮";
    out.push(
      `<text x="${(note.x - 13).toFixed(2)}" y="${(note.y + 4).toFixed(2)}" font-size="12" fill="${color}" text-anchor="middle">${symbol}</text>`
    );
  }
  for (let dot = 0; dot < note.dotCount; dot++) {
    out.push(
      `<circle cx="${(note.x + 9 + dot * 4).toFixed(2)}" cy="${(note.y - 2).toFixed(2)}" r="1.5" fill="${color}"/>`
    );
  }
  return out.join("");
}

/** Draws ties between consecutive segments of the same note. */
function drawTies(layout: ScoreLayout, color: string): string {
  const out: string[] = [];
  for (let i = 0; i < layout.notes.length; i++) {
    const note = layout.notes[i];
    if (!note.tieToNext) continue;
    let next: LayoutNoteSegment | undefined;
    for (let j = i + 1; j < layout.notes.length; j++) {
      const candidate = layout.notes[j];
      if (candidate.note.id === note.note.id && candidate.partId === note.partId && candidate.systemIndex === note.systemIndex) {
        next = candidate;
        break;
      }
    }
    const x1 = note.x + 7;
    let x2: number;
    if (next) {
      x2 = next.x - 7;
    } else {
      const system = layout.systems[note.systemIndex];
      const last = system?.measures[system.measures.length - 1];
      x2 = last ? last.x + last.width - 6 : note.x + 42;
    }
    if (x2 <= x1 + 2) continue;
    const y = note.y + (note.stemUp ? -7 : 7);
    const mid = (x1 + x2) / 2;
    out.push(
      `<path d="M ${x1.toFixed(2)} ${y.toFixed(2)} Q ${mid.toFixed(2)} ${(y + (note.stemUp ? -6 : 6)).toFixed(2)} ${x2.toFixed(2)} ${y.toFixed(2)}" fill="none" stroke="${color}" stroke-width="1.1"/>`
    );
  }
  return out.join("");
}

function drawKeySignature(part: LayoutPart, fifths: number, x: number, color: string): string {
  const steps = keyGlyphSteps(part.part.clef, fifths);
  const glyph = fifths < 0 ? "♭" : "♯";
  return steps
    .map((step, index) => {
      const relative = step - part.clefBottomStep;
      const y = part.staffBottom - relative * (STAFF_LINE_GAP / 2) + 4;
      return `<text x="${(x + index * 9).toFixed(2)}" y="${y.toFixed(2)}" font-size="15" fill="${color}" text-anchor="middle">${glyph}</text>`;
    })
    .join("");
}

function drawMeasureRests(
  score: Score,
  layout: ScoreLayout,
  systemIndex: number,
  color: string
): string {
  const out: string[] = [];
  const system = layout.systems[systemIndex];
  if (!system) return "";
  for (const part of system.parts) {
    for (const measure of system.measures) {
      const has = layout.notes.some(
        (note) =>
          note.systemIndex === systemIndex &&
          note.partId === part.part.id &&
          note.measureIndex === measure.index
      );
      if (has) continue;
      const y = part.staffTop + STAFF_LINE_GAP * 2;
      const x = measure.x + measure.width / 2;
      out.push(
        `<rect x="${(x - 7).toFixed(2)}" y="${(y - 2.5).toFixed(2)}" width="14" height="5" fill="${color}"/>`
      );
    }
  }
  return out.join("");
}

/** Serializes the whole score to a single SVG document. */
export function scoreToSvg(score: Score, options: ScoreSvgOptions = {}): string {
  const layout =
    options.layout ||
    layoutScore(score, {
      pageWidth: options.pageWidth,
    });
  const color = options.color || "#111827";
  const bg = options.background || "#ffffff";
  const title = options.title ?? score.title;
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label="${escapeXml(title || "Score")}">`
  );
  out.push(`<rect width="${layout.width}" height="${layout.height}" fill="${bg}"/>`);
  out.push(
    `<text x="${layout.width / 2}" y="38" font-family="Georgia, 'Times New Roman', serif" font-size="26" font-weight="700" fill="${color}" text-anchor="middle">${escapeXml(title || "Score")}</text>`
  );
  if (score.subtitle) {
    out.push(
      `<text x="${layout.width / 2}" y="58" font-family="Georgia, serif" font-size="13" fill="${color}" opacity="0.75" text-anchor="middle">${escapeXml(score.subtitle)}</text>`
    );
  }
  const tempoMin = score.tempoMap && score.tempoMap.length > 0 ? Math.min(...score.tempoMap.map((p) => p.bpm)) : score.bpm;
  const tempoMax = score.tempoMap && score.tempoMap.length > 0 ? Math.max(...score.tempoMap.map((p) => p.bpm)) : score.bpm;
  const tempoLabel =
    Math.abs(tempoMax - tempoMin) < 0.5
      ? `♩ = ${Math.round(tempoMin)}`
      : `♩ = ${Math.round(tempoMin)}–${Math.round(tempoMax)}`;
  out.push(
    `<text x="${layout.width - 32}" y="38" font-family="Georgia, serif" font-size="11" fill="${color}" text-anchor="end">${tempoLabel} · ${escapeXml(keySignatureLabel(score.key))} · ${score.timeSignature.numerator}/${score.timeSignature.denominator}</text>`
  );

  for (const system of layout.systems) {
    // Marker labels above the system.
    if (options.showMarkers !== false) {
      for (const marker of score.markers) {
        if (marker.beat < system.startBeat - 1e-9 || marker.beat >= system.endBeat - 1e-9) continue;
        const measure = system.measures.find(
          (m) => marker.beat >= m.startBeat - 1e-9 && marker.beat < m.startBeat + m.beats
        );
        if (!measure) continue;
        const x = measure.x + 10 + ((marker.beat - measure.startBeat) / measure.beats) * (measure.width - 20);
        const y = system.y + 8;
        out.push(`<path d="M ${x.toFixed(2)} ${y} l 7 0 l -3.5 6 z" fill="${color}" opacity="0.7"/>`);
        out.push(
          `<text x="${(x + 10).toFixed(2)}" y="${(y + 6).toFixed(2)}" font-family="Georgia, serif" font-size="9" fill="${color}" opacity="0.8">${escapeXml(marker.name)}</text>`
        );
      }
    }

    for (const part of system.parts) {
      const lines = staffLineYs(part);
      for (const y of lines) {
        out.push(
          `<line x1="${system.measures[0]?.x ?? 0}" y1="${y.toFixed(2)}" x2="${((system.measures[system.measures.length - 1]?.x ?? layout.width) + (system.measures[system.measures.length - 1]?.width ?? 0)).toFixed(2)}" y2="${y.toFixed(2)}" stroke="${color}" stroke-width="0.8"/>`
        );
      }
      // Bar lines + measure numbers.
      for (const measure of system.measures) {
        out.push(
          `<line x1="${measure.x.toFixed(2)}" y1="${part.staffTop.toFixed(2)}" x2="${measure.x.toFixed(2)}" y2="${part.staffBottom.toFixed(2)}" stroke="${color}" stroke-width="0.9"/>`
        );
        if (options.showMeasureNumbers !== false && part === system.parts[0]) {
          out.push(
            `<text x="${(measure.x + 4).toFixed(2)}" y="${(part.staffTop - 6).toFixed(2)}" font-family="Georgia, serif" font-size="8" fill="${color}" opacity="0.55">${measure.index + 1}</text>`
          );
        }
      }
      const last = system.measures[system.measures.length - 1];
      if (last) {
        out.push(
          `<line x1="${(last.x + last.width).toFixed(2)}" y1="${part.staffTop.toFixed(2)}" x2="${(last.x + last.width).toFixed(2)}" y2="${part.staffBottom.toFixed(2)}" stroke="${color}" stroke-width="1.6"/>`
        );
      }
      // Clef + key + time on the first system only.
      if (system.index === 0) {
        const clefX = (system.measures[0]?.x ?? 0) + 20;
        out.push(
          `<text x="${clefX.toFixed(2)}" y="${(part.staffBottom - 2).toFixed(2)}" font-family="Georgia, 'Times New Roman', serif" font-size="30" fill="${color}" text-anchor="middle">${CLEF_GLYPH[part.part.clef] || CLEF_GLYPH.treble}</text>`
        );
        const keyX = clefX + 24;
        out.push(drawKeySignature(part, score.key.fifths, keyX, color));
        const timeX = keyX + Math.max(0, keyGlyphSteps(part.part.clef, score.key.fifths).length) * 9 + 14;
        const midY = part.staffTop + STAFF_LINE_GAP * 2;
        out.push(
          `<text x="${timeX.toFixed(2)}" y="${(midY - 2).toFixed(2)}" font-family="Georgia, serif" font-size="15" font-weight="700" fill="${color}" text-anchor="middle">${score.timeSignature.numerator}</text>`
        );
        out.push(
          `<text x="${timeX.toFixed(2)}" y="${(midY + 14).toFixed(2)}" font-family="Georgia, serif" font-size="15" font-weight="700" fill="${color}" text-anchor="middle">${score.timeSignature.denominator}</text>`
        );
      }
      if (options.showPartNames !== false) {
        out.push(
          `<text x="${(system.measures[0]?.x ?? 0) - 12}" y="${(part.staffTop + STAFF_LINE_GAP * 2 + 4).toFixed(2)}" font-family="Georgia, serif" font-size="11" fill="${color}" text-anchor="end">${escapeXml(part.part.name)}</text>`
        );
      }
    }

    out.push(drawMeasureRests(score, layout, system.index, color));
  }

  for (const note of layout.notes) out.push(drawNote(note, color));
  out.push(drawTies(layout, color));

  // Footer.
  out.push(
    `<text x="${layout.width - 32}" y="${layout.height - 16}" font-family="Georgia, serif" font-size="9" fill="${color}" opacity="0.5" text-anchor="end">CrateLab · ${escapeXml(beatLabel(0, score.timeSignature))}–${escapeXml(
      beatLabel(score.bars * ((score.timeSignature.numerator * 4) / score.timeSignature.denominator), score.timeSignature)
    )}</text>`
  );
  out.push("</svg>");
  return out.join("\n");
}

export function scoreSvgDataUrl(score: Score, options: ScoreSvgOptions = {}): string {
  const svg = scoreToSvg(score, options);
  if (typeof btoa === "function") {
    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
