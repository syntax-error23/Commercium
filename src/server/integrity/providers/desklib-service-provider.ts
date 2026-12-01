import {
  IntegrityCheckResult,
  IntegrityDetectorProvider,
  IntegritySegment,
  clampProbability,
} from '../types';

export class DesklibServiceProvider implements IntegrityDetectorProvider {
  readonly name = 'desklib-local-service';
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl?: string, timeoutMs: number = 45_000) {
    this.baseUrl = (baseUrl || process.env.INTEGRITY_SERVICE_URL || '').replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    if (!this.baseUrl) {
      throw new Error('INTEGRITY_SERVICE_URL is required for DesklibServiceProvider');
    }
  }

  async analyzeText(
    text: string,
    metadata: { fileName: string; mimeType: string }
  ): Promise<IntegrityCheckResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          fileName: metadata.fileName,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(
          `AI detector service responded with HTTP ${response.status}: ${body.slice(0, 300)}`
        );
      }

      const payload = (await response.json()) as {
        providerName?: string;
        aiProbability?: number;
        flagged?: boolean;
        segments?: Array<{
          text: string;
          startOffset: number;
          endOffset: number;
          aiProbability: number;
          flagged: boolean;
        }>;
      };

      const segments: IntegritySegment[] = Array.isArray(payload.segments)
        ? payload.segments.map((seg) => {
            const prob = clampProbability(Number(seg.aiProbability));
            return {
              text: String(seg.text || ''),
              startOffset: Number(seg.startOffset) || 0,
              endOffset: Number(seg.endOffset) || 0,
              aiProbability: prob,
              flagged: Boolean(seg.flagged ?? prob >= 50),
            };
          })
        : [];

      const aiProbability = clampProbability(Number(payload.aiProbability));
      const flagged =
        typeof payload.flagged === 'boolean'
          ? payload.flagged
          : aiProbability >= 50 || segments.some((s) => s.aiProbability >= 75);

      return {
        providerName: payload.providerName || this.name,
        aiProbability,
        flagged,
        segments,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
