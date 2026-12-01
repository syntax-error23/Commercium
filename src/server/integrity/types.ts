export interface IntegritySegment {
  text: string;
  startOffset: number;
  endOffset: number;
  aiProbability: number;
  flagged: boolean;
}

export interface IntegrityCheckResult {
  providerName: string;
  aiProbability: number;
  flagged: boolean;
  segments: IntegritySegment[];
}

export interface IntegrityDetectorProvider {
  readonly name: string;
  analyzeText(
    text: string,
    metadata: { fileName: string; mimeType: string }
  ): Promise<IntegrityCheckResult>;
}

export interface TextChunkWithOffset {
  text: string;
  startOffset: number;
  endOffset: number;
}

export function chunkTextWithOffsets(
  text: string,
  sentencesPerChunk: number = 3,
  maxChunkChars: number = 1200
): TextChunkWithOffset[] {
  const sentenceRegex = /[^.!?\n]+(?:[.!?]+|\n+|$)/g;
  const matches = Array.from(text.matchAll(sentenceRegex));
  if (matches.length === 0) {
    const trimmed = text.trim();
    if (!trimmed) return [];
    const start = text.indexOf(trimmed);
    return [{ text: trimmed, startOffset: start, endOffset: start + trimmed.length }];
  }

  const chunks: TextChunkWithOffset[] = [];
  let bufStart: number | null = null;
  let bufEnd: number | null = null;
  let bufCount = 0;

  const flush = () => {
    if (bufStart === null || bufEnd === null) return;
    const rawSlice = text.slice(bufStart, bufEnd);
    const trimmed = rawSlice.trim();
    if (trimmed) {
      const realStart = text.indexOf(trimmed, bufStart);
      chunks.push({
        text: trimmed,
        startOffset: realStart,
        endOffset: realStart + trimmed.length,
      });
    }
    bufStart = null;
    bufEnd = null;
    bufCount = 0;
  };

  for (const match of matches) {
    const seg = match[0];
    if (!seg.trim()) continue;
    const sStart = match.index ?? 0;
    const sEnd = sStart + seg.length;

    if (bufStart === null) {
      bufStart = sStart;
      bufEnd = sEnd;
      bufCount = 1;
    } else if (bufCount < sentencesPerChunk && sEnd - bufStart <= maxChunkChars) {
      bufEnd = sEnd;
      bufCount += 1;
    } else {
      flush();
      bufStart = sStart;
      bufEnd = sEnd;
      bufCount = 1;
    }
  }

  flush();
  return chunks;
}

export function clampProbability(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;
}
