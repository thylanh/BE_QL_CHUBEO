import { BadRequestException } from '@nestjs/common';
import type {
  InventoryItem,
  InventoryTransactionType,
} from './inventory.service';

export type AiParsedMovementType = Extract<
  InventoryTransactionType,
  'IN' | 'OUT'
>;

export interface AiParsedInventoryRow {
  type: AiParsedMovementType;
  rawName: string;
  quantity: number;
  rawUnit: string;
  matchedInventoryId: string | null;
  matchedInventoryName: string | null;
  inputUnit: string;
  convertedHint?: string;
  unitCost?: number;
  totalCost?: number;
  confidence: 'high' | 'medium' | 'unmatched';
}

export interface AiParseInventoryResult {
  engine: 'gemini' | 'ocr-parser';
  dateLabel: string | null;
  rawText: string;
  cleanText: string;
  items: AiParsedInventoryRow[];
}

const UNIT_ALIASES: Record<string, string> = {
  kg: 'kg',
  ki: 'kg',
  ky: 'kg',
  kilo: 'kg',
  kilogram: 'kg',
  g: 'g',
  gr: 'g',
  gram: 'g',
  gam: 'g',
  l: 'lít',
  lit: 'lít',
  liter: 'lít',
  ml: 'ml',
  mililit: 'ml',
  bich: 'bịch',
  tui: 'bịch',
  goi: 'gói',
  cai: 'cái',
  chiec: 'cái',
  chai: 'chai',
  lon: 'lon',
  hop: 'hộp',
  thung: 'thùng',
  bo: 'bó',
  mieng: 'miếng',
  qua: 'quả',
  trai: 'quả',
  khay: 'khay',
  vi: 'vỉ',
  cay: 'cây',
  phan: 'phần',
  suat: 'phần',
  hu: 'hũ',
  can: 'can',
  bao: 'bao',
};

const KNOWN_UNIT_KEYS = new Set(Object.keys(UNIT_ALIASES));

export function removeDiacritics(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function normalizeUnit(rawUnit?: string | null): string {
  if (!rawUnit) return '';
  const cleaned = rawUnit.trim();
  if (!cleaned) return '';
  const key = removeDiacritics(cleaned).replace(/[^a-z]/g, '');
  return UNIT_ALIASES[key] ?? cleaned.toLowerCase();
}

function isKnownUnitToken(token: string): boolean {
  const key = removeDiacritics(token).replace(/[^a-z]/g, '');
  return KNOWN_UNIT_KEYS.has(key);
}

function capitalizeName(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function isNoiseOrFooterLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  const plain = removeDiacritics(trimmed);

  // Clock time pill in Zalo/Messenger e.g. "20:50", "17:05", "20:50 Hôm nay", "17:05 07/12/2026"
  if (/^\d{1,2}:\d{2}(\s|$)/.test(trimmed)) return true;

  const footerPatterns = [
    /^da gui\b/,
    /^da xem\b/,
    /^da nhan\b/,
    /^tin nhan\b/,
    /^\[?in nhan\b/,
    /^nhap tin nhan\b/,
    /^hom nay$/,
    /^hom qua$/,
    /^my\s*documents\b/,
    /^tat ca\s+anh\s+file\b/,
    /^den zcloud$/,
    /^tim hieu ve zcloud$/,
    /^[=@<>✓✔•·\-\s0-9:®©Ø#]+$/,
  ];
  return footerPatterns.some((pattern) => pattern.test(plain));
}

function extractStandaloneDate(line: string): string | null {
  const trimmed = line.trim();
  if (/^\d{1,2}:\d{2}\b/.test(trimmed)) return null;
  const plain = removeDiacritics(trimmed);
  const match = plain.match(
    /^(?:ngay\s+)?(\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)$/,
  );
  if (!match) return null;
  const parts = match[1].split(/[/-]/).map(Number);
  if (parts[0] < 1 || parts[0] > 31 || parts[1] < 1 || parts[1] > 12) {
    return null;
  }
  return match[1].replace(/-/g, '/');
}

function detectActionHeader(
  line: string,
): { type: AiParsedMovementType; remainder: string } | null {
  const trimmed = line.trim().replace(/^[-•*+]\s*/, '');
  if (!trimmed) return null;
  const plain = removeDiacritics(trimmed);

  // Explicit header with colon/dash, e.g. "Lấy ra: ...", "Nhập vào: ...", "Xuất kho - ..."
  const outHeaderMatch = plain.match(
    /^(lay\s*ra|xuat\s*kho|xuat\s*ra|xuat\s*hang|tru\s*kho|su\s*dung|xuat|lay|dung)\s*[:\-–—]\s*(.*)$/,
  );
  if (outHeaderMatch) {
    const colonIdx = trimmed.search(/[:\-–—]/);
    return {
      type: 'OUT',
      remainder: colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : '',
    };
  }

  const inHeaderMatch = plain.match(
    /^(nhap\s*vao|nhap\s*kho|nhap\s*hang|mua\s*vao|mua\s*them|them\s*vao|nhap)\s*[:\-–—]\s*(.*)$/,
  );
  if (inHeaderMatch) {
    const colonIdx = trimmed.search(/[:\-–—]/);
    return {
      type: 'IN',
      remainder: colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : '',
    };
  }

  // Inline command without colon, must be followed immediately by a number (e.g. "Lấy ra 5kg nem", "Nhập 30kg nem")
  const outInlineMatch = plain.match(
    /^(lay\s*ra|xuat\s*kho|xuat\s*ra|tru\s*kho|xuat|lay)\s+(?=\d)(.*)$/,
  );
  if (outInlineMatch) {
    const keywordLen = outInlineMatch[1].length;
    return {
      type: 'OUT',
      remainder: trimmed.slice(keywordLen).trim(),
    };
  }

  const inInlineMatch = plain.match(
    /^(nhap\s*vao|nhap\s*kho|nhap\s*hang|mua\s*vao|nhap)\s+(?=\d)(.*)$/,
  );
  if (inInlineMatch) {
    const keywordLen = inInlineMatch[1].length;
    return {
      type: 'IN',
      remainder: trimmed.slice(keywordLen).trim(),
    };
  }

  return null;
}

function normalizeDecimalCommas(text: string): string {
  // Turn "1,5kg" or "2,5 bịch" into "1.5kg" / "2.5 bịch" without breaking "5kg Nem, 3kg tắc"
  // Notice in "5kg Nem, 3kg tắc", before comma is "Nem" (not a digit).
  // What if someone writes "Nem 5, tắc 3"? After "5," is space + "tắc" (not digits!).
  // Decimal comma in Vietnamese always has digit immediately before AND digit immediately after with NO space: e.g. "1,5"
  return text.replace(/(\d),(\d)/g, '$1.$2');
}

interface RawExtractedClause {
  type: AiParsedMovementType;
  rawName: string;
  quantity: number;
  rawUnit: string;
  totalCost?: number;
}

function parsePriceSuffix(text: string): {
  cleanedText: string;
  totalCost?: number;
} {
  // Matches optional trailing price like "giá 150k", "150.000đ", "150000 vnd"
  const priceMatch = text.match(
    /\s+(?:gia|giá| hết|het|=|-)?\s*(\d+(?:[.,]\d{3})+|\d+(?:\.\d+)?\s*[kK]|\d{4,})\s*(?:đ|d|vnd|vnđ)?\s*$/i,
  );
  if (!priceMatch) return { cleanedText: text.trim() };

  const rawPrice = priceMatch[1].trim().toLowerCase();
  let cost: number | undefined;
  if (rawPrice.endsWith('k')) {
    const num = Number(rawPrice.slice(0, -1).trim());
    if (Number.isFinite(num) && num > 0) cost = Math.round(num * 1000);
  } else {
    const digits = rawPrice.replace(/[.,]/g, '');
    const num = Number(digits);
    if (Number.isFinite(num) && num >= 1000) cost = num;
  }

  if (cost === undefined) return { cleanedText: text.trim() };
  return {
    cleanedText: text.slice(0, priceMatch.index).trim(),
    totalCost: cost,
  };
}

function parseSingleClause(
  clause: string,
  type: AiParsedMovementType,
): RawExtractedClause | null {
  const trimmed = clause
    .trim()
    .replace(/^[-•*+]\s*/, '')
    .replace(/[.。]+$/, '')
    .trim();
  if (!trimmed) return null;

  // Check if clause itself overrides action prefix (e.g. "nhập 10kg tắc")
  const inlineAction = detectActionHeader(trimmed);
  const effectiveType = inlineAction ? inlineAction.type : type;
  const targetText = inlineAction ? inlineAction.remainder : trimmed;

  const { cleanedText, totalCost } = parsePriceSuffix(targetText);
  if (!cleanedText) return null;

  // Pattern 1: "<quantity><unit?> <name>" e.g. "5kg Nem", "1 bịch trà", "3.5 kg cốm", "10 tắc"
  const qtyFirstMatch = cleanedText.match(
    /^(\d+(?:\.\d+)?)\s*([^\d\s,;:]+)?\s+(.+)$/,
  );
  if (qtyFirstMatch) {
    const quantity = Number(qtyFirstMatch[1]);
    const maybeUnit = qtyFirstMatch[2]?.trim() ?? '';
    const restName = qtyFirstMatch[3].trim();

    if (Number.isFinite(quantity) && quantity > 0) {
      if (maybeUnit && isKnownUnitToken(maybeUnit)) {
        return {
          type: effectiveType,
          quantity,
          rawUnit: normalizeUnit(maybeUnit),
          rawName: capitalizeName(restName),
          ...(totalCost !== undefined ? { totalCost } : {}),
        };
      }
      // If maybeUnit is NOT a known unit (e.g. "2 đậu hũ"), then maybeUnit + restName is the item name!
      const combinedName = maybeUnit ? `${maybeUnit} ${restName}` : restName;
      // Unless maybeUnit is stuck to number (e.g. "5bịch trà" -> maybeUnit = "bịch") - already caught by isKnownUnitToken!
      // What if it's a custom 1-word unit like "1 khay đậu" or "2 rổ rau"?
      if (
        maybeUnit &&
        maybeUnit.length <= 6 &&
        restName.length >= 2 &&
        /^\d+\s+/.test(cleanedText)
      ) {
        // Check if maybeUnit is a container noun like "rổ", "tô", "bát", "thau", "xô", "tép", "cục"
        const containerPlain = removeDiacritics(maybeUnit);
        if (
          [
            'ro',
            'to',
            'bat',
            'thau',
            'xo',
            'tep',
            'cuc',
            'bich',
            'goi',
          ].includes(containerPlain)
        ) {
          return {
            type: effectiveType,
            quantity,
            rawUnit: normalizeUnit(maybeUnit),
            rawName: capitalizeName(restName),
            ...(totalCost !== undefined ? { totalCost } : {}),
          };
        }
      }
      return {
        type: effectiveType,
        quantity,
        rawUnit: '',
        rawName: capitalizeName(combinedName),
        ...(totalCost !== undefined ? { totalCost } : {}),
      };
    }
  }

  // Pattern 2: "<name> [:|-]? <quantity> <unit?>" e.g. "Nem 5kg", "Trà: 1 bịch", "Tắc 3 kg"
  const nameFirstMatch = cleanedText.match(
    /^(.+?)\s*[:\-–—]?\s*(\d+(?:\.\d+)?)\s*([^\d\s,;:]+)?$/,
  );
  if (nameFirstMatch) {
    const rawName = nameFirstMatch[1].trim();
    const quantity = Number(nameFirstMatch[2]);
    const maybeUnit = nameFirstMatch[3]?.trim() ?? '';
    if (
      rawName &&
      !/^\d+$/.test(rawName) &&
      Number.isFinite(quantity) &&
      quantity > 0
    ) {
      return {
        type: effectiveType,
        quantity,
        rawUnit: maybeUnit ? normalizeUnit(maybeUnit) : '',
        rawName: capitalizeName(rawName),
        ...(totalCost !== undefined ? { totalCost } : {}),
      };
    }
  }

  return null;
}

export function matchInventoryItem(
  clause: RawExtractedClause,
  inventory: InventoryItem[],
): AiParsedInventoryRow {
  const targetLower = clause.rawName.toLowerCase().trim();
  const targetPlain = removeDiacritics(clause.rawName);
  const targetTokens = targetPlain.split(/\s+/).filter(Boolean);

  let bestItem: InventoryItem | null = null;
  let bestScore = 0;

  for (const candidate of inventory) {
    const candLower = candidate.name.toLowerCase().trim();
    const candPlain = removeDiacritics(candidate.name);
    const candTokens = candPlain.split(/\s+/).filter(Boolean);

    let score = 0;
    if (candLower === targetLower) {
      score = 100;
    } else if (candPlain === targetPlain) {
      score = 96;
    } else if (
      candTokens.length > 0 &&
      targetTokens.length > 0 &&
      (candPlain.startsWith(`${targetPlain} `) ||
        targetPlain.startsWith(`${candPlain} `))
    ) {
      score = 84;
    } else if (
      candTokens.some((t) => t === targetPlain && targetPlain.length >= 2) ||
      targetTokens.some((t) => t === candPlain && candPlain.length >= 2)
    ) {
      score = 76;
    } else if (targetTokens.length > 0 && candTokens.length > 0) {
      const overlap = targetTokens.filter((t) => candTokens.includes(t)).length;
      const ratio = overlap / Math.max(targetTokens.length, candTokens.length);
      if (ratio >= 0.6) score = Math.round(65 + ratio * 15);
    }

    // Slight tie-breaker bonus if unit also matches
    if (score > 0 && clause.rawUnit) {
      const normRawUnit = normalizeUnit(clause.rawUnit);
      if (
        normalizeUnit(candidate.unit) === normRawUnit ||
        normalizeUnit(candidate.purchaseUnit) === normRawUnit
      ) {
        score += 2;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestItem = candidate;
    }
  }

  if (!bestItem || bestScore < 65) {
    return {
      type: clause.type,
      rawName: clause.rawName,
      quantity: clause.quantity,
      rawUnit: clause.rawUnit || 'kg',
      matchedInventoryId: null,
      matchedInventoryName: null,
      inputUnit: clause.rawUnit || 'kg',
      ...(clause.totalCost !== undefined
        ? { totalCost: clause.totalCost }
        : {}),
      confidence: 'unmatched',
    };
  }

  const baseUnit = bestItem.unit.trim();
  const purchaseUnit = (bestItem.purchaseUnit || bestItem.unit).trim();
  const normBase = normalizeUnit(baseUnit);
  const normPurchase = normalizeUnit(purchaseUnit);
  const normRaw = normalizeUnit(clause.rawUnit);

  let resolvedQuantity = clause.quantity;
  let resolvedUnit =
    clause.type === 'OUT' ? baseUnit : purchaseUnit || baseUnit;
  let convertedHint: string | undefined;

  if (!normRaw) {
    resolvedUnit = clause.type === 'OUT' ? baseUnit : purchaseUnit || baseUnit;
  } else if (normRaw === normBase) {
    resolvedUnit = baseUnit;
  } else if (normRaw === normPurchase) {
    resolvedUnit = purchaseUnit;
  } else if (normRaw === 'kg' && normBase === 'g') {
    resolvedQuantity = Math.round(clause.quantity * 1000 * 1000) / 1000;
    resolvedUnit = baseUnit;
    convertedHint = `${clause.quantity} kg → ${resolvedQuantity} ${baseUnit}`;
  } else if (normRaw === 'g' && normBase === 'kg') {
    resolvedQuantity = Math.round((clause.quantity / 1000) * 10000) / 10000;
    resolvedUnit = baseUnit;
    convertedHint = `${clause.quantity} g → ${resolvedQuantity} ${baseUnit}`;
  } else if (normRaw === 'lít' && normBase === 'ml') {
    resolvedQuantity = Math.round(clause.quantity * 1000 * 1000) / 1000;
    resolvedUnit = baseUnit;
    convertedHint = `${clause.quantity} lít → ${resolvedQuantity} ${baseUnit}`;
  } else if (normRaw === 'ml' && normBase === 'lít') {
    resolvedQuantity = Math.round((clause.quantity / 1000) * 10000) / 10000;
    resolvedUnit = baseUnit;
    convertedHint = `${clause.quantity} ml → ${resolvedQuantity} ${baseUnit}`;
  }

  return {
    type: clause.type,
    rawName: clause.rawName,
    quantity: resolvedQuantity,
    rawUnit: clause.rawUnit || resolvedUnit,
    matchedInventoryId: bestItem.id,
    matchedInventoryName: bestItem.name,
    inputUnit: resolvedUnit,
    ...(convertedHint ? { convertedHint } : {}),
    ...(clause.totalCost !== undefined ? { totalCost: clause.totalCost } : {}),
    confidence: bestScore >= 95 ? 'high' : 'medium',
  };
}

export function parseInventoryChatText(
  rawText: string,
  inventory: InventoryItem[],
): AiParseInventoryResult {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim());

  let candidateDate: string | null = null;
  let lockedDate: string | null = null;

  const sections: Array<{ type: AiParsedMovementType; text: string }> = [];
  const cleanLines: string[] = [];
  let activeSection: { type: AiParsedMovementType; parts: string[] } | null =
    null;

  const flushSection = () => {
    if (activeSection) {
      const joined = activeSection.parts.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) {
        sections.push({ type: activeSection.type, text: joined });
        const prefix = activeSection.type === 'OUT' ? 'Lấy ra' : 'Nhập vào';
        cleanLines.push(`${prefix}: ${joined}`);
      }
      activeSection = null;
    }
  };

  for (const line of lines) {
    if (!line) {
      flushSection();
      continue;
    }

    const standaloneDate = extractStandaloneDate(line);
    if (standaloneDate) {
      flushSection();
      candidateDate = standaloneDate;
      continue;
    }

    if (isNoiseOrFooterLine(line)) {
      flushSection();
      continue;
    }

    const header = detectActionHeader(line);
    if (header) {
      flushSection();
      if (!lockedDate && candidateDate) {
        lockedDate = candidateDate;
        cleanLines.push(lockedDate);
      }
      activeSection = {
        type: header.type,
        parts: header.remainder ? [header.remainder] : [],
      };
      continue;
    }

    if (activeSection) {
      activeSection.parts.push(line);
    }
  }
  flushSection();

  const extractedClauses: RawExtractedClause[] = [];

  for (const section of sections) {
    const normalizedSection = normalizeDecimalCommas(section.text);
    const rawClauses = normalizedSection
      .split(/[,;+]+/)
      .map((part) => part.trim())
      .filter(Boolean);

    for (const rawClause of rawClauses) {
      const parsed = parseSingleClause(rawClause, section.type);
      if (parsed) {
        extractedClauses.push(parsed);
      }
    }
  }

  const items = extractedClauses.map((clause) =>
    matchInventoryItem(clause, inventory),
  );

  return {
    engine: 'ocr-parser',
    dateLabel: lockedDate ?? candidateDate,
    rawText,
    cleanText: cleanLines.length > 0 ? cleanLines.join('\n') : rawText.trim(),
    items,
  };
}

export async function parseInventoryImageWithGemini(
  fileBuffer: Buffer,
  mimeType: string,
  inventory: InventoryItem[],
  apiKey: string,
): Promise<AiParseInventoryResult> {
  const catalogSummary = inventory
    .map(
      (item) =>
        `- ${item.name} (đơn vị kho: ${item.unit}, đơn vị mua: ${item.purchaseUnit || item.unit})`,
    )
    .join('\n');

  const prompt = `Bạn là trợ lý quản lý kho quán ăn Việt Nam. Hãy đọc ảnh chụp màn hình tin nhắn hoặc phiếu ghi chép kho này (bỏ qua các phần giao diện Zalo/Messenger/zCloud/thanh trạng thái/giờ gửi không liên quan).
Trích xuất các mục NHẬP KHO (type = "IN", ví dụ: Nhập vào, Nhập kho, Mua thêm...) và XUẤT KHO (type = "OUT", ví dụ: Lấy ra, Xuất kho, Dùng...).

Danh mục nguyên liệu hiện có trong kho:
${catalogSummary || '(Kho hiện chưa có danh mục mẫu)'}

Trả về đúng định dạng JSON:
{
  "dateLabel": "DD/MM hoặc null",
  "cleanText": "Nội dung tin nhắn xuất nhập kho đã lọc sạch",
  "items": [
    {
      "type": "IN" | "OUT",
      "rawName": "Tên nguyên liệu trong ảnh",
      "quantity": 5,
      "rawUnit": "kg",
      "totalCost": null
    }
  ]
}`;

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType,
                data: fileBuffer.toString('base64'),
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new BadRequestException(
      `Gemini AI không thể đọc ảnh (${response.status}): ${errText.slice(0, 200)}`,
    );
  }

  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const jsonText = payload.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  let parsedJson: {
    dateLabel?: string | null;
    cleanText?: string;
    items?: Array<{
      type?: string;
      rawName?: string;
      quantity?: number;
      rawUnit?: string;
      totalCost?: number | null;
    }>;
  };
  try {
    parsedJson = JSON.parse(jsonText) as typeof parsedJson;
  } catch {
    throw new BadRequestException(
      'Phản hồi từ Gemini AI không đúng chuẩn JSON',
    );
  }

  const clauses: RawExtractedClause[] = (parsedJson.items ?? [])
    .filter(
      (item) =>
        (item.type === 'IN' || item.type === 'OUT') &&
        typeof item.rawName === 'string' &&
        item.rawName.trim() &&
        Number.isFinite(Number(item.quantity)) &&
        Number(item.quantity) > 0,
    )
    .map((item) => ({
      type: item.type as AiParsedMovementType,
      rawName: capitalizeName(item.rawName!.trim()),
      quantity: Number(item.quantity),
      rawUnit: normalizeUnit(item.rawUnit ?? ''),
      ...(typeof item.totalCost === 'number' && item.totalCost >= 0
        ? { totalCost: item.totalCost }
        : {}),
    }));

  return {
    engine: 'gemini',
    dateLabel: parsedJson.dateLabel ?? null,
    rawText: parsedJson.cleanText ?? '',
    cleanText: parsedJson.cleanText ?? '',
    items: clauses.map((clause) => matchInventoryItem(clause, inventory)),
  };
}
