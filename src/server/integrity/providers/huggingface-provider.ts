import {
  IntegrityCheckResult,
  IntegrityDetectorProvider,
  IntegritySegment,
  chunkTextWithOffsets,
  clampProbability,
} from '../types';

const DEFAULT_HF_MODEL = 'openai-community/roberta-large-openai-detector';

export class HuggingFaceProvider implements IntegrityDetectorProvider {
  readonly name: string;
  private readonly apiToken: string;
  private readonly modelId: string;
  private readonly timeoutMs: number;

  constructor(apiToken?: string, modelId?: string, timeoutMs: number = 30_000) {
    this.apiToken = apiToken || process.env.HF_API_TOKEN || '';
    this.modelId = modelId || process.env.HF_AI_DETECTOR_MODEL || DEFAULT_HF_MODEL;
    this.timeoutMs = timeoutMs;
    this.name = `huggingface:${this.modelId}`;
    if (!this.apiToken) {
      throw new Error('HF_API_TOKEN is required for HuggingFaceProvider');
    }
  }

  private async scoreChunk(chunkText: string): Promise<number> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(
        `https://router.huggingface.co/hf-inference/models/${this.modelId}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            inputs: chunkText.slice(0, 1500),
            options: { wait_for_model: true },
          }),
          signal: controller.signal,
        }
      );

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(`HuggingFace API HTTP ${response.status}: ${body.slice(0, 200)}`);
      }

      const raw = (await response.json()) as unknown;
      const list = Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : Array.isArray(raw) ? raw : [];
      const aiLabel = (list as Array<{ label?: string; score?: number }>).find((item) => {
        const lbl = (item.label || '').toUpperCase();
        return lbl === 'FAKE' || lbl === 'AI' || lbl === 'LABEL_1' || lbl.includes('AI');
      });

      if (aiLabel && typeof aiLabel.score === 'number') {
        return clampProbability(aiLabel.score * 100);
      }

      const humanLabel = (list as Array<{ label?: string; score?: number }>).find((item) => {
        const lbl = (item.label || '').toUpperCase();
        return lbl === 'REAL' || lbl === 'HUMAN' || lbl === 'LABEL_0' || lbl.includes('HUMAN');
      });
      if (humanLabel && typeof humanLabel.score === 'number') {
        return clampProbability((1 - humanLabel.score) * 100);
      }

      throw new Error('Unexpected HuggingFace classification response format');
    } finally {
      clearTimeout(timer);
    }
  }

  async analyzeText(
    text: string,
    _metadata: { fileName: string; mimeType: string }
  ): Promise<IntegrityCheckResult> {
    const chunks = chunkTextWithOffsets(text).slice(0, 40);
    if (chunks.length === 0) {
      throw new Error('No analyzable text chunks found');
    }

    const segments: IntegritySegment[] = [];
    let weightedSum = 0;
    let totalWeight = 0;

    for (const chunk of chunks) {
      const score = await this.scoreChunk(chunk.text);
      const weight = Math.max(1, chunk.text.length);
      weightedSum += score * weight;
      totalWeight += weight;
      segments.push({
        text: chunk.text,
        startOffset: chunk.startOffset,
        endOffset: chunk.endOffset,
        aiProbability: score,
        flagged: score >= 50,
      });
    }

    const aiProbability = clampProbability(weightedSum / Math.max(1, totalWeight));
    const flagged = aiProbability >= 50 || segments.some((s) => s.aiProbability >= 75);

    return {
      providerName: this.name,
      aiProbability,
      flagged,
      segments,
    };
  }
}
