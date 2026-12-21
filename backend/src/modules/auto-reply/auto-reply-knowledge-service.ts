// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { prisma } from '../../shared/database/prisma-client.js';

export type KnowledgeCategory =
  | 'business_info'
  | 'faq'
  | 'product'
  | 'pricing'
  | 'policy'
  | 'guide';

function normalizeVietnamese(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const VIETNAMESE_STOPWORDS = new Set([
  'la', 'co', 'khong', 'duoc', 'cho', 'toi', 'minh', 'em', 'anh', 'chi', 'ban',
  'nay', 'kia', 'do', 'day', 'nhe', 'nha', 'va', 'hoac', 'nhung', 'trong', 'ngoai',
  'tren', 'duoi', 'tu', 'den', 'cua', 'voi', 've', 'khi', 'nao', 'gi', 'sao', 'bao',
  'nhieu', 'the', 'het', 'luon', 'rat', 'qua', 'thi', 'ma', 'nen', 'neu', 'vi', 'tai',
  'boi', 'de', 'da', 'dang', 'se', 'bi', 'cai', 'con', 'mot', 'hai', 'ba', 'nhu',
  'hay', 'roi', 'chu', 'nhi', 'ay', 'vay', 'nua', 'cung', 'cac', 'nhieu', 'it',
]);

function tokenize(text: string): string[] {
  return normalizeVietnamese(text)
    .split(' ')
    .filter((w) => w.length >= 2 && !VIETNAMESE_STOPWORDS.has(w));
}

function normalizeCategory(raw?: string): KnowledgeCategory {
  const s = normalizeVietnamese(raw ?? '');
  if (s.includes('doanh nghiep') || s.includes('business') || s.includes('gioi thieu')) return 'business_info';
  if (s.includes('gia') || s.includes('price') || s.includes('pricing')) return 'pricing';
  if (s.includes('san pham') || s.includes('dich vu') || s.includes('product') || s.includes('service')) return 'product';
  if (s.includes('chinh sach') || s.includes('policy') || s.includes('bao hanh') || s.includes('doi tra')) return 'policy';
  if (s.includes('huong dan') || s.includes('guide')) return 'guide';
  return 'faq';
}

export async function listKnowledgeBases(orgId: string, filters?: { botConfigId?: string; isShared?: string }) {
  const where: any = { orgId };
  if (filters?.botConfigId) {
    where.OR = [{ isShared: true }, { botConfigId: filters.botConfigId }];
  } else if (filters?.isShared === 'true') {
    where.isShared = true;
  } else if (filters?.isShared === 'false') {
    where.isShared = false;
  }

  return prisma.zaloBotKnowledgeBase.findMany({
    where,
    include: {
      botConfig: {
        select: {
          id: true,
          zaloAccountId: true,
          zaloAccount: { select: { id: true, displayName: true, phone: true } },
        },
      },
      _count: { select: { items: true } },
    },
    orderBy: [{ isShared: 'desc' }, { updatedAt: 'desc' }],
  });
}

export async function createKnowledgeBase(
  orgId: string,
  input: {
    name: string;
    category?: string;
    description?: string | null;
    isShared?: boolean;
    botConfigId?: string | null;
    enabled?: boolean;
  },
) {
  const isShared = input.isShared !== false && !input.botConfigId;
  return prisma.zaloBotKnowledgeBase.create({
    data: {
      id: randomUUID(),
      orgId,
      name: String(input.name ?? '').trim(),
      category: input.category || 'general',
      description: input.description ?? null,
      isShared,
      botConfigId: isShared ? null : (input.botConfigId ?? null),
      enabled: input.enabled ?? true,
    },
    include: { _count: { select: { items: true } } },
  });
}

export async function updateKnowledgeBase(
  orgId: string,
  id: string,
  input: Partial<{
    name: string;
    category: string;
    description: string | null;
    isShared: boolean;
    botConfigId: string | null;
    enabled: boolean;
  }>,
) {
  const existing = await prisma.zaloBotKnowledgeBase.findFirst({ where: { id, orgId } });
  if (!existing) throw new Error('Không tìm thấy kho kiến thức');

  const isShared = input.isShared !== undefined ? input.isShared : existing.isShared;
  return prisma.zaloBotKnowledgeBase.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.isShared !== undefined ? { isShared: input.isShared } : {}),
      ...(input.botConfigId !== undefined
        ? { botConfigId: isShared ? null : input.botConfigId }
        : isShared
          ? { botConfigId: null }
          : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    },
    include: { _count: { select: { items: true } } },
  });
}

export async function deleteKnowledgeBase(orgId: string, id: string) {
  const existing = await prisma.zaloBotKnowledgeBase.findFirst({ where: { id, orgId } });
  if (!existing) throw new Error('Không tìm thấy kho kiến thức');
  await prisma.zaloBotKnowledgeBase.delete({ where: { id } });
  return { deleted: true, id };
}

export async function listKnowledgeItems(
  orgId: string,
  knowledgeBaseId: string,
  filters?: { q?: string; category?: string },
) {
  const where: any = { orgId, knowledgeBaseId };
  if (filters?.category) where.category = filters.category;
  if (filters?.q?.trim()) {
    const q = filters.q.trim();
    where.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { content: { contains: q, mode: 'insensitive' } },
    ];
  }
  return prisma.zaloBotKnowledgeItem.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }],
    take: 500,
  });
}

export async function createKnowledgeItem(
  orgId: string,
  knowledgeBaseId: string,
  input: {
    category?: string;
    title: string;
    content: string;
    keywords?: string[];
    sourceFile?: string | null;
    enabled?: boolean;
  },
) {
  const kb = await prisma.zaloBotKnowledgeBase.findFirst({ where: { id: knowledgeBaseId, orgId } });
  if (!kb) throw new Error('Kho kiến thức không tồn tại');
  return prisma.zaloBotKnowledgeItem.create({
    data: {
      id: randomUUID(),
      orgId,
      knowledgeBaseId,
      category: input.category || 'faq',
      title: String(input.title ?? '').trim(),
      content: String(input.content ?? '').trim(),
      keywords: Array.isArray(input.keywords) ? input.keywords.map((k) => String(k).trim()).filter(Boolean) : [],
      sourceFile: input.sourceFile ?? null,
      enabled: input.enabled ?? true,
    },
  });
}

export async function updateKnowledgeItem(
  orgId: string,
  itemId: string,
  input: Partial<{
    category: string;
    title: string;
    content: string;
    keywords: string[];
    enabled: boolean;
  }>,
) {
  const existing = await prisma.zaloBotKnowledgeItem.findFirst({ where: { id: itemId, orgId } });
  if (!existing) throw new Error('Không tìm thấy mục kiến thức');
  return prisma.zaloBotKnowledgeItem.update({
    where: { id: itemId },
    data: {
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.title !== undefined ? { title: input.title.trim() } : {}),
      ...(input.content !== undefined ? { content: input.content.trim() } : {}),
      ...(input.keywords !== undefined
        ? { keywords: input.keywords.map((k) => String(k).trim()).filter(Boolean) }
        : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    },
  });
}

export async function deleteKnowledgeItem(orgId: string, itemId: string) {
  const existing = await prisma.zaloBotKnowledgeItem.findFirst({ where: { id: itemId, orgId } });
  if (!existing) throw new Error('Không tìm thấy mục kiến thức');
  await prisma.zaloBotKnowledgeItem.delete({ where: { id: itemId } });
  return { deleted: true, id: itemId };
}

// ── File Importers (TXT / CSV / XLSX / PDF) ────────────────────────────────

interface ParsedKnowledgeRow {
  category: KnowledgeCategory;
  title: string;
  content: string;
  keywords: string[];
}

function parseTextBlocks(text: string, defaultCategory: KnowledgeCategory): ParsedKnowledgeRow[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  // Hỗ trợ format "Hỏi: ...\nĐáp: ..." hoặc "Q: ...\nA: ..."
  const qaMatches = normalized.split(/\n(?=(?:Hỏi|Hoi|Q|Câu hỏi|Cau hoi)\s*[:：])/i).filter(Boolean);
  if (qaMatches.length > 1 || /^(?:Hỏi|Hoi|Q|Câu hỏi|Cau hoi)\s*[:：]/i.test(normalized)) {
    const out: ParsedKnowledgeRow[] = [];
    for (const block of qaMatches) {
      const m = block.match(/^(?:Hỏi|Hoi|Q|Câu hỏi|Cau hoi)\s*[:：]\s*([\s\S]*?)\n(?:Đáp|Dap|Trả lời|Tra loi|A)\s*[:：]\s*([\s\S]+)$/i);
      if (m) {
        out.push({
          category: defaultCategory,
          title: m[1].trim().slice(0, 200),
          content: m[2].trim(),
          keywords: [],
        });
      }
    }
    if (out.length > 0) return out;
  }

  // Fallback: tách theo đoạn trống (\n\n)
  const sections = normalized.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  return sections.map((sec, idx) => {
    const lines = sec.split('\n').map((l) => l.trim()).filter(Boolean);
    const title = lines[0]?.slice(0, 180) || `Mục kiến thức #${idx + 1}`;
    const content = lines.length > 1 ? lines.slice(1).join('\n') : sec;
    return {
      category: defaultCategory,
      title,
      content,
      keywords: [],
    };
  });
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseRowsMatrix(rows: string[][], defaultCategory: KnowledgeCategory): ParsedKnowledgeRow[] {
  if (!rows.length) return [];
  const header = rows[0].map((c) => normalizeVietnamese(c));
  const hasHeader = header.some((h) =>
    ['tieu de', 'title', 'cau hoi', 'question', 'noi dung', 'content', 'tra loi', 'answer', 'danh muc', 'category'].some((k) => h.includes(k)),
  );
  const startIdx = hasHeader ? 1 : 0;

  let catIdx = header.findIndex((h) => h.includes('danh muc') || h.includes('category') || h.includes('loai'));
  let titleIdx = header.findIndex((h) => h.includes('tieu de') || h.includes('title') || h.includes('cau hoi') || h.includes('question') || h.includes('ten'));
  let contentIdx = header.findIndex((h) => h.includes('noi dung') || h.includes('content') || h.includes('tra loi') || h.includes('answer') || h.includes('mo ta'));
  let kwIdx = header.findIndex((h) => h.includes('tu khoa') || h.includes('keyword'));

  if (!hasHeader || (titleIdx === -1 && contentIdx === -1)) {
    catIdx = -1;
    titleIdx = 0;
    contentIdx = 1;
    kwIdx = 2;
  }

  const out: ParsedKnowledgeRow[] = [];
  for (let i = startIdx; i < rows.length; i++) {
    const r = rows[i];
    const title = String(r[titleIdx] ?? '').trim();
    const content = String((contentIdx >= 0 ? r[contentIdx] : '') ?? '').trim() || title;
    if (!title && !content) continue;
    const category = catIdx >= 0 && r[catIdx] ? normalizeCategory(r[catIdx]) : defaultCategory;
    const rawKw = kwIdx >= 0 ? String(r[kwIdx] ?? '') : '';
    const keywords = rawKw
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    out.push({
      category,
      title: (title || content.slice(0, 120)).slice(0, 200),
      content,
      keywords,
    });
  }
  return out;
}

function decodePdfLiteralString(raw: string): string {
  // Unescape cơ bản PDF literal strings \( \) \\ \n \r \t
  let out = raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
  // UTF-16BE BOM (\xFE\xFF)
  if (out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    let decoded = '';
    for (let i = 2; i + 1 < out.length; i += 2) {
      decoded += String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1));
    }
    return decoded;
  }
  return out;
}

export function extractTextFromPdfBuffer(buffer: Buffer): string {
  const rawBinary = buffer.toString('latin1');
  const streamChunks: string[] = [];

  // Giải nén tất cả stream FlateDecode + stream thường trong PDF
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(rawBinary)) !== null) {
    const chunkBuf = Buffer.from(match[1], 'latin1');
    try {
      const inflated = inflateSync(chunkBuf);
      streamChunks.push(inflated.toString('latin1'));
    } catch {
      streamChunks.push(match[1]);
    }
  }

  // Fallback nếu PDF chứa literal text trực tiếp ngoài stream
  if (!streamChunks.length) streamChunks.push(rawBinary);

  const collected: string[] = [];
  for (const chunk of streamChunks) {
    // Khớp cả đoạn (...) Tj và [...] TJ
    const tjRegex = /\(((?:\\.|[^\\()])*)\)\s*Tj/g;
    let tm: RegExpExecArray | null;
    while ((tm = tjRegex.exec(chunk)) !== null) {
      const decoded = decodePdfLiteralString(tm[1]);
      if (decoded.trim()) collected.push(decoded);
    }

    const tjArrRegex = /\[([^\]]+)\]\s*TJ/g;
    let am: RegExpExecArray | null;
    while ((am = tjArrRegex.exec(chunk)) !== null) {
      const parts: string[] = [];
      const itemRegex = /\(((?:\\.|[^\\()])*)\)/g;
      let im: RegExpExecArray | null;
      while ((im = itemRegex.exec(am[1])) !== null) {
        parts.push(decodePdfLiteralString(im[1]));
      }
      const joined = parts.join('');
      if (joined.trim()) collected.push(joined);
    }
  }

  const text = collected
    .join('\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (!text || text.length < 3) {
    throw new Error('Không đọc được nội dung chữ từ PDF (có thể file PDF là ảnh scan chưa OCR). Hãy dùng TXT hoặc Excel.');
  }
  return text;
}

export async function importKnowledgeFile(
  orgId: string,
  knowledgeBaseId: string,
  filename: string,
  buffer: Buffer,
  defaultCategory: KnowledgeCategory = 'faq',
) {
  const kb = await prisma.zaloBotKnowledgeBase.findFirst({ where: { id: knowledgeBaseId, orgId } });
  if (!kb) throw new Error('Kho kiến thức không tồn tại');

  const lower = filename.toLowerCase();
  let parsedRows: ParsedKnowledgeRow[] = [];

  if (lower.endsWith('.xlsx')) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const matrix: string[][] = [];
    const sheet = workbook.worksheets[0];
    if (sheet) {
      sheet.eachRow((row) => {
        const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
        matrix.push(vals.map((v) => (v == null ? '' : String(v))));
      });
    }
    parsedRows = parseRowsMatrix(matrix, defaultCategory);
  } else if (lower.endsWith('.csv')) {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    parsedRows = parseRowsMatrix(lines.map(splitCsvLine), defaultCategory);
  } else if (lower.endsWith('.pdf')) {
    const pdfText = extractTextFromPdfBuffer(buffer);
    parsedRows = parseTextBlocks(pdfText, defaultCategory);
  } else if (lower.endsWith('.txt') || lower.endsWith('.md')) {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    parsedRows = parseTextBlocks(text, defaultCategory);
  } else {
    throw new Error('Định dạng tệp không hỗ trợ. Vui lòng chọn TXT, CSV, XLSX hoặc PDF.');
  }

  const validRows = parsedRows.filter((r) => r.title && r.content);
  if (!validRows.length) {
    return { imported: 0, skipped: parsedRows.length, items: [] };
  }

  const created = await Promise.all(
    validRows.map((row) =>
      prisma.zaloBotKnowledgeItem.create({
        data: {
          id: randomUUID(),
          orgId,
          knowledgeBaseId,
          category: row.category,
          title: row.title,
          content: row.content,
          keywords: row.keywords,
          sourceFile: filename,
          enabled: true,
        },
      }),
    ),
  );

  return {
    imported: created.length,
    skipped: Math.max(0, parsedRows.length - validRows.length),
    items: created,
  };
}

export interface RetrievedKnowledgeChunk {
  id: string;
  knowledgeBaseId: string;
  knowledgeBaseName: string;
  category: string;
  title: string;
  content: string;
  score: number;
}

export async function retrieveRelevantKnowledge(
  orgId: string,
  opts: {
    botConfigId?: string | null;
    useSharedKnowledge: boolean;
    knowledgeBaseIds: string[];
  },
  queryText: string,
  topK = 5,
): Promise<{ chunks: RetrievedKnowledgeChunk[]; maxScore: number; hasRelevantMatch: boolean }> {
  const orConds: any[] = [];
  if (opts.useSharedKnowledge) {
    orConds.push({ isShared: true });
  }
  if (opts.knowledgeBaseIds.length > 0) {
    orConds.push({ id: { in: opts.knowledgeBaseIds } });
  }
  if (opts.botConfigId) {
    orConds.push({ botConfigId: opts.botConfigId });
  }

  if (!orConds.length) return { chunks: [], maxScore: 0, hasRelevantMatch: false };

  const bases = await prisma.zaloBotKnowledgeBase.findMany({
    where: {
      orgId,
      enabled: true,
      OR: orConds,
    },
    include: {
      items: {
        where: { enabled: true },
      },
    },
  });

  const queryNorm = normalizeVietnamese(queryText);
  const queryTokens = tokenize(queryText);

  const scored: RetrievedKnowledgeChunk[] = [];
  let maxQueryMatchScore = 0;

  for (const base of bases) {
    for (const item of base.items) {
      const titleNorm = normalizeVietnamese(item.title);
      const contentNorm = normalizeVietnamese(item.content);
      const kwList = Array.isArray(item.keywords) ? item.keywords.map((k) => normalizeVietnamese(String(k))) : [];

      let queryScore = 0;
      if (queryNorm && titleNorm && (queryNorm.includes(titleNorm) || titleNorm.includes(queryNorm))) {
        queryScore += 6;
      }
      for (const kw of kwList) {
        if (kw && queryNorm.includes(kw)) queryScore += 5;
      }
      for (const tok of queryTokens) {
        if (titleNorm.includes(tok)) queryScore += 3;
        if (kwList.some((kw) => kw.includes(tok))) queryScore += 2.5;
        if (contentNorm.includes(tok)) queryScore += 1.5;
      }

      if (queryScore > maxQueryMatchScore) {
        maxQueryMatchScore = queryScore;
      }

      const score = queryScore + (item.category === 'business_info' ? 1 : 0);
      if (queryScore > 0 || item.category === 'business_info') {
        scored.push({
          id: item.id,
          knowledgeBaseId: base.id,
          knowledgeBaseName: base.name,
          category: item.category,
          title: item.title,
          content: item.content,
          score,
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top = maxQueryMatchScore > 0 ? scored.slice(0, topK) : [];
  const maxScore = top.reduce((m, c) => Math.max(m, c.score), 0);
  return { chunks: top, maxScore, hasRelevantMatch: maxQueryMatchScore > 0 };
}
