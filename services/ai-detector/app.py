import os
import re
from typing import List
from contextlib import asynccontextmanager

import torch
import torch.nn as nn
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from transformers import AutoConfig, AutoModel, AutoTokenizer, PreTrainedModel


MODEL_NAME = os.getenv("MODEL_NAME", "desklib/ai-text-detector-v1.01")
MAX_LENGTH = int(os.getenv("MAX_LENGTH", "512"))
FLAG_THRESHOLD = float(os.getenv("AI_FLAG_THRESHOLD", "50.0"))


class DesklibAIDetectionModel(PreTrainedModel):
    config_class = AutoConfig

    def __init__(self, config):
        super().__init__(config)
        self.model = AutoModel.from_config(config)
        self.classifier = nn.Linear(config.hidden_size, 1)
        self.init_weights()

    def forward(self, input_ids, attention_mask=None):
        outputs = self.model(input_ids=input_ids, attention_mask=attention_mask)
        last_hidden_state = outputs[0]
        if attention_mask is None:
            attention_mask = torch.ones_like(input_ids)
        input_mask_expanded = (
            attention_mask.unsqueeze(-1).expand(last_hidden_state.size()).float()
        )
        sum_embeddings = torch.sum(last_hidden_state * input_mask_expanded, dim=1)
        sum_mask = torch.clamp(input_mask_expanded.sum(dim=1), min=1e-9)
        pooled_output = sum_embeddings / sum_mask
        logits = self.classifier(pooled_output)
        return logits


_state = {"tokenizer": None, "model": None, "device": "cpu"}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    device = "cuda" if torch.cuda.is_available() else "cpu"
    tokenizer = AutoTokenizer.from_pretrained(MODEL_NAME)
    model = DesklibAIDetectionModel.from_pretrained(MODEL_NAME)
    model.to(device)
    model.eval()
    _state["tokenizer"] = tokenizer
    _state["model"] = model
    _state["device"] = device
    yield
    _state.clear()


app = FastAPI(title="Commercium AI Integrity Detector", version="1.0.0", lifespan=lifespan)


class AnalyzeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=250_000)
    fileName: str = "submission.txt"


class SegmentResult(BaseModel):
    text: str
    startOffset: int
    endOffset: int
    aiProbability: float
    flagged: bool


class AnalyzeResponse(BaseModel):
    providerName: str
    aiProbability: float
    flagged: bool
    segments: List[SegmentResult]


def chunk_text_with_offsets(text: str, sentences_per_chunk: int = 3, max_chunk_chars: int = 1200):
    """Split text into 2-3 sentence chunks while preserving exact character offsets."""
    sentence_matches = list(re.finditer(r"[^.!?\n]+(?:[.!?]+|\n+|$)", text))
    if not sentence_matches:
        stripped = text.strip()
        if not stripped:
            return []
        start = text.find(stripped)
        return [(stripped, start, start + len(stripped))]

    chunks = []
    buf_start = None
    buf_end = None
    buf_count = 0

    for match in sentence_matches:
        seg = match.group(0)
        if not seg.strip():
            continue
        s_start = match.start()
        s_end = match.end()

        if buf_start is None:
            buf_start = s_start
            buf_end = s_end
            buf_count = 1
        elif buf_count < sentences_per_chunk and (s_end - buf_start) <= max_chunk_chars:
            buf_end = s_end
            buf_count += 1
        else:
            chunk_str = text[buf_start:buf_end].strip()
            if chunk_str:
                real_start = text.find(chunk_str, buf_start)
                chunks.append((chunk_str, real_start, real_start + len(chunk_str)))
            buf_start = s_start
            buf_end = s_end
            buf_count = 1

    if buf_start is not None and buf_end is not None:
        chunk_str = text[buf_start:buf_end].strip()
        if chunk_str:
            real_start = text.find(chunk_str, buf_start)
            chunks.append((chunk_str, real_start, real_start + len(chunk_str)))

    return chunks


def predict_ai_probability(chunk_text: str) -> float:
    tokenizer = _state.get("tokenizer")
    model = _state.get("model")
    device = _state.get("device", "cpu")
    if tokenizer is None or model is None:
        raise RuntimeError("Model is not loaded")

    encoded = tokenizer(
        chunk_text,
        padding=True,
        truncation=True,
        max_length=MAX_LENGTH,
        return_tensors="pt",
    )
    input_ids = encoded["input_ids"].to(device)
    attention_mask = encoded["attention_mask"].to(device)

    with torch.no_grad():
        logits = model(input_ids=input_ids, attention_mask=attention_mask)
        prob = torch.sigmoid(logits).squeeze().item()

    return round(max(0.0, min(100.0, float(prob) * 100.0)), 2)


@app.get("/health")
def health():
    loaded = _state.get("model") is not None
    return {"status": "ok" if loaded else "loading", "model": MODEL_NAME}


@app.post("/analyze", response_model=AnalyzeResponse)
def analyze(req: AnalyzeRequest):
    text = req.text.strip()
    if len(text) < 20:
        raise HTTPException(status_code=422, detail="Insufficient text content to analyze")

    chunks = chunk_text_with_offsets(req.text)
    if not chunks:
        raise HTTPException(status_code=422, detail="No analyzable text segments found")

    segments: List[SegmentResult] = []
    weighted_sum = 0.0
    total_weight = 0

    for chunk_str, start_offset, end_offset in chunks:
        score = predict_ai_probability(chunk_str)
        weight = max(1, len(chunk_str))
        weighted_sum += score * weight
        total_weight += weight
        segments.append(
            SegmentResult(
                text=chunk_str,
                startOffset=start_offset,
                endOffset=end_offset,
                aiProbability=score,
                flagged=score >= FLAG_THRESHOLD,
            )
        )

    overall = round(weighted_sum / max(1, total_weight), 2)
    flagged = overall >= FLAG_THRESHOLD or any(s.aiProbability >= 75.0 for s in segments)

    return AnalyzeResponse(
        providerName=f"desklib:{MODEL_NAME}",
        aiProbability=overall,
        flagged=flagged,
        segments=segments,
    )
