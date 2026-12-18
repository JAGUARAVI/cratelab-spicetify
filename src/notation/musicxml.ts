import { beatsPerBar, normalizeTimeSignature } from "../arrangement/meter";
import { tempoAtBeat } from "../arrangement/tempoMap";
import { Score, ScorePart, keySignatureAlterations, scoreTotalBeats, spellPitch } from "./scoreModel";
import { notationSegmentsForNote } from "./scoreLayout";

/**
 * MusicXML 4.0 (partwise) export. This is a real interchange document for
 * MuseScore/Sibelius/Finale/Dorico, not a CrateLab-only dump: divisions, key,
 * meter, clefs, voices, ties, markers and percussion parts are all encoded.
 */

const CLEF_XML: Record<string, { sign: string; line: number }> = {
  treble: { sign: "G", line: 2 },
  bass: { sign: "F", line: 4 },
  alto: { sign: "C", line: 3 },
  percussion: { sign: "percussion", line: 2 },
};

function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function typeToMusicXml(type: string): string {
  return type === "whole" || type === "half" || type === "quarter" || type === "eighth"
    ? type
    : type === "16th" || type === "32nd" || type === "64th"
      ? type
      : "quarter";
}

export interface MusicXmlOptions {
  composer?: string;
  /** Include song markers as MusicXML directions (default true). */
  includeMarkers?: boolean;
}

export function scoreToMusicXml(score: Score, options: MusicXmlOptions = {}): string {
  const sig = normalizeTimeSignature(score.timeSignature);
  const perBar = beatsPerBar(sig);
  const divisions = Math.max(24, Math.min(9600, Math.round(score.ppq || 480)));
  const parts = score.parts.filter((part) => part.notes.length > 0);
  const xml: string[] = [];
  xml.push('<?xml version="1.0" encoding="UTF-8"?>');
  xml.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  xml.push('<score-partwise version="4.0">');
  xml.push("  <work>");
  xml.push(`    <work-title>${escapeXml(score.title || "CrateLab Score")}</work-title>`);
  xml.push("  </work>");
  if (options.composer || score.subtitle) {
    xml.push("  <identification>");
    if (options.composer) {
      xml.push(`    <creator type="composer">${escapeXml(options.composer)}</creator>`);
    }
    if (score.subtitle) {
      xml.push(`    <rights>${escapeXml(score.subtitle)}</rights>`);
    }
    xml.push('    <encoding><software>CrateLab</software></encoding>');
    xml.push("  </identification>");
  }
  xml.push("  <part-list>");
  parts.forEach((part, index) => {
    const id = `P${index + 1}`;
    xml.push(`    <score-part id="${id}">`);
    xml.push(`      <part-name>${escapeXml(part.name)}</part-name>`);
    if (part.percussion) {
      xml.push(`      <midi-instrument id="${id}-I1">`);
      xml.push("        <midi-channel>10</midi-channel>");
      xml.push("        <midi-program>1</midi-program>");
      xml.push("      </midi-instrument>");
    }
    xml.push("    </score-part>");
  });
  xml.push("  </part-list>");

  parts.forEach((part, partIndex) => {
    const id = `P${partIndex + 1}`;
    let lastTempo = Math.round(score.bpm);
    xml.push(`  <part id="${id}">`);
    for (let measure = 0; measure < Math.max(1, score.bars); measure++) {
      const measureStart = measure * perBar;
      const measureEnd = measureStart + perBar;
      xml.push(`    <measure number="${measure + 1}">`);
      if (measure === 0) {
        xml.push("      <attributes>");
        xml.push(`        <divisions>${divisions}</divisions>`);
        xml.push(`        <key><fifths>${score.key.fifths}</fifths><mode>${score.key.mode}</mode></key>`);
        xml.push(`        <time><beats>${sig.numerator}</beats><beat-type>${sig.denominator}</beat-type></time>`);
        const clef = CLEF_XML[part.clef] || CLEF_XML.treble;
        xml.push(`        <clef><sign>${clef.sign}</sign><line>${clef.line}</line></clef>`);
        xml.push("      </attributes>");
        xml.push("      <direction placement=\"above\">");
        xml.push("        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>" + Math.round(score.bpm) + "</per-minute></metronome></direction-type>");
        xml.push(`        <sound tempo="${score.bpm}"/>`);
        xml.push("      </direction>");
        if (options.includeMarkers !== false) {
          for (const marker of score.markers.filter((m) => m.beat >= 0 && m.beat < perBar)) {
            xml.push("      <direction placement=\"above\">");
            xml.push(`        <direction-type><words>${escapeXml(marker.name)}</words></direction-type>`);
            xml.push("      </direction>");
          }
        }
      } else if (options.includeMarkers !== false) {
        for (const marker of score.markers.filter((m) => m.beat >= measureStart && m.beat < measureEnd)) {
          xml.push("      <direction placement=\"above\">");
          xml.push(`        <direction-type><words>${escapeXml(marker.name)}</words></direction-type>`);
          xml.push("      </direction>");
        }
      }
      if (partIndex === 0 && measure > 0 && score.tempoMap && score.tempoMap.length > 1) {
        const measureTempo = Math.round(
          tempoAtBeat(score.tempoMap, measureStart, Math.max(20, score.bpm || 120))
        );
        if (measureTempo !== lastTempo) {
          xml.push("      <direction placement=\"above\">");
          xml.push(
            `        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${measureTempo}</per-minute></metronome></direction-type>`
          );
          xml.push(`        <sound tempo="${measureTempo}"/>`);
          xml.push("      </direction>");
          lastTempo = measureTempo;
        }
      }

      const measureTicks = Math.round(perBar * divisions);
      const notes = part.notes
        .filter((note) => note.beat < measureEnd - 1e-9 && note.beat + note.durationBeats > measureStart + 1e-9)
        .slice()
        .sort((a, b) => a.beat - b.beat || a.pitch - b.pitch || a.id.localeCompare(b.id));
      const voiceMap = new Map<number, typeof notes>();
      for (const note of notes) {
        const list = voiceMap.get(note.voice) || [];
        list.push(note);
        voiceMap.set(note.voice, list);
      }
      const voices = Array.from(voiceMap.keys()).sort((a, b) => a - b);
      if (voices.length === 0) {
        xml.push("      <note>");
        xml.push("        <rest measure=\"yes\"/>");
        xml.push("        <duration>" + measureTicks + "</duration>");
        xml.push("        <voice>1</voice>");
        xml.push("      </note>");
      } else {
        voices.forEach((voice, voiceIndex) => {
          let position = measureStart;
          for (const note of voiceMap.get(voice) || []) {
            const segments = notationSegmentsForNote(note, sig).filter(
              (segment) => segment.beat < measureEnd - 1e-9 && segment.beat >= measureStart - 1e-9
            );
            for (const segment of segments) {
              if (segment.beat > position + 1e-6) {
                const forwardTicks = Math.round((segment.beat - position) * divisions);
                if (forwardTicks > 0) {
                  xml.push(`      <forward><duration>${forwardTicks}</duration></forward>`);
                }
              }
              const spelled = spellPitch(note.pitch, score.key.fifths);
              const expected = keySignatureAlterations(score.key.fifths)[spelled.letter] || 0;
              const durationTicks = Math.max(1, Math.round(segment.duration * divisions));
              xml.push("      <note>");
              if (part.percussion) {
                xml.push("        <unpitched>");
                xml.push(`          <display-step>${spelled.letter}</display-step>`);
                xml.push(`          <display-octave>${Math.max(0, spelled.octave)}</display-octave>`);
                xml.push("        </unpitched>");
              } else {
                xml.push("        <pitch>");
                xml.push(`          <step>${spelled.letter}</step>`);
                if (spelled.alter !== 0) xml.push(`          <alter>${spelled.alter}</alter>`);
                xml.push(`          <octave>${spelled.octave}</octave>`);
                xml.push("        </pitch>");
              }
              xml.push(`        <duration>${durationTicks}</duration>`);
              if (segment.tieFromPrev) xml.push('        <tie type="stop"/>');
              if (segment.tieToNext) xml.push('        <tie type="start"/>');
              xml.push(`        <voice>${voice + 1}</voice>`);
              xml.push(`        <type>${typeToMusicXml(segment.type)}</type>`);
              if (spelled.alter !== expected && !part.percussion) {
                xml.push(`        <accidental>${spelled.accidental || "natural"}</accidental>`);
              }
              for (let dot = 0; dot < segment.dots; dot++) xml.push("        <dot/>");
              if (segment.tieFromPrev || segment.tieToNext) {
                xml.push("        <notations>");
                if (segment.tieFromPrev) xml.push('          <tied type="stop"/>');
                if (segment.tieToNext) xml.push('          <tied type="start"/>');
                xml.push("        </notations>");
              }
              xml.push("      </note>");
              position = segment.beat + segment.duration;
            }
          }
          if (position < measureEnd - 1e-6) {
            const forwardTicks = Math.max(0, Math.round((measureEnd - position) * divisions));
            if (forwardTicks > 0) {
              xml.push(`      <forward><duration>${forwardTicks}</duration></forward>`);
            }
          }
          if (voiceIndex < voices.length - 1) {
            const backupTicks = Math.max(1, Math.min(measureTicks, Math.round((position - measureStart) * divisions)));
            xml.push(`      <backup><duration>${backupTicks}</duration></backup>`);
          }
        });
      }
      xml.push("    </measure>");
    }
    xml.push("  </part>");
  });
  xml.push("</score-partwise>");
  return `${xml.join("\n")}\n`;
}

/** Compact summary of what a MusicXML export contains (agent/UI reporting). */
export function musicXmlStats(score: Score): {
  parts: number;
  measures: number;
  notes: number;
  bars: number;
  totalBeats: number;
} {
  return {
    parts: score.parts.filter((p) => p.notes.length > 0).length,
    measures: Math.max(1, score.bars),
    notes: score.parts.reduce((sum, part) => sum + part.notes.length, 0),
    bars: Math.max(1, score.bars),
    totalBeats: scoreTotalBeats(score),
  };
}

/** Kept next to the exporter so callers do not duplicate key parsing. */
export function musicXmlPartName(part: ScorePart): string {
  return part.name || "Part";
}
