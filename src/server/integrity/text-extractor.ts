import JSZip from 'jszip';

const MAX_EXTRACTED_CHARS = 100_000;

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}

function stripXmlTags(xml: string, blockTagPattern: RegExp): string {
  const withNewlines = xml.replace(blockTagPattern, '\n');
  const stripped = withNewlines.replace(/<[^>]+>/g, ' ');
  return decodeXmlEntities(stripped)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function clampExtractedText(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (normalized.length <= MAX_EXTRACTED_CHARS) {
    return normalized;
  }
  return normalized.slice(0, MAX_EXTRACTED_CHARS);
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    return clampExtractedText(result.text || '');
  } finally {
    await parser.destroy().catch(() => {});
  }
}

async function extractDocxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('DOCX missing word/document.xml');
  }
  const xml = await docFile.async('string');
  return clampExtractedText(stripXmlTags(xml, /<\/w:p>/g));
}

async function extractPptxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const slidePaths = Object.keys(zip.files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
    .sort((a, b) => {
      const numA = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
      const numB = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
      return numA - numB;
    });

  const parts: string[] = [];
  for (const slidePath of slidePaths) {
    const file = zip.file(slidePath);
    if (!file) continue;
    const xml = await file.async('string');
    const slideText = stripXmlTags(xml, /<\/a:p>/g);
    if (slideText) parts.push(slideText);
  }
  return clampExtractedText(parts.join('\n\n'));
}

async function extractXlsxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const sharedStrings = zip.file('xl/sharedStrings.xml');
  if (!sharedStrings) {
    return '';
  }
  const xml = await sharedStrings.async('string');
  return clampExtractedText(stripXmlTags(xml, /<\/si>/g));
}

export async function extractTextFromBuffer(
  buffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<string> {
  const lowerMime = (mimeType || '').toLowerCase();
  const lowerName = (fileName || '').toLowerCase();

  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return extractPdfText(buffer);
  }

  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerName.endsWith('.docx')
  ) {
    return extractDocxText(buffer);
  }

  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    lowerName.endsWith('.pptx')
  ) {
    return extractPptxText(buffer);
  }

  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    lowerName.endsWith('.xlsx')
  ) {
    return extractXlsxText(buffer);
  }

  if (
    lowerMime.startsWith('text/') ||
    lowerName.endsWith('.txt') ||
    lowerName.endsWith('.md') ||
    lowerName.endsWith('.csv')
  ) {
    return clampExtractedText(buffer.toString('utf8'));
  }

  throw new Error(`Unsupported file type for text extraction: ${mimeType || fileName}`);
}
