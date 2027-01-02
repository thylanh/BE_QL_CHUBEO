import { BadRequestException } from '@nestjs/common';

export type DeliveryPlatform = 'GRABFOOD' | 'SHOPEEFOOD';

export interface ParsedGrabModifier {
  name: string;
  quantity: number;
  price: number;
}

export interface ParsedGrabOrderItem {
  externalItemId?: string;
  name: string;
  quantity: number;
  unitPrice: number | null; // null when notification text only has dish name & quantity
  note?: string;
  modifiers: ParsedGrabModifier[];
}

export interface ParsedGrabWebhookPayload {
  platform: DeliveryPlatform;
  source: 'partner_api' | 'notification_bridge' | 'ocr_vision' | 'simulator';
  eventType: 'ORDER_SUBMIT' | 'ORDER_STATE' | 'NON_ORDER_IGNORED';
  externalOrderId: string;
  shortCode: string; // e.g. "GF-135" or "SPF-135"
  merchantId?: string;
  orderState?: 'NEW' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED';
  orderType: 'Giao hàng' | 'Mang đi';
  customerName?: string;
  customerPhone?: string;
  serviceFee: number;
  grossSubtotal?: number;
  merchantDiscount?: number;
  reportedTotal?: number;
  hasAppPricing: boolean;
  currencyExponent: number;
  note?: string;
  items: ParsedGrabOrderItem[];
}

export interface BranchMenuLookupItem {
  id: string;
  name: string;
  price: number;
  active: boolean;
}

export function removeDiacritics(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function detectDeliveryPlatform(
  rawBody: Record<string, unknown>,
  explicitPlatform?: DeliveryPlatform,
): DeliveryPlatform {
  if (explicitPlatform === 'SHOPEEFOOD' || explicitPlatform === 'GRABFOOD') {
    return explicitPlatform;
  }

  const rawPlatform =
    typeof rawBody.platform === 'string'
      ? rawBody.platform.trim().toUpperCase()
      : '';
  if (rawPlatform.includes('SHOPEE') || rawPlatform === 'SPF') {
    return 'SHOPEEFOOD';
  }
  if (rawPlatform.includes('GRAB') || rawPlatform === 'GF') {
    return 'GRABFOOD';
  }

  const pkg = [
    rawBody.packageName,
    rawBody.appPackage,
    rawBody.app,
    rawBody.appName,
  ]
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
    .toLowerCase();

  if (
    pkg.includes('shopee') ||
    pkg.includes('foody') ||
    pkg.includes('deliverynow') ||
    pkg.includes('nowmerchant')
  ) {
    return 'SHOPEEFOOD';
  }
  if (pkg.includes('grab')) {
    return 'GRABFOOD';
  }

  const dynamicEntriesBlob = Object.entries(rawBody)
    .flatMap(([k, v]) => [k, typeof v === 'string' ? v : ''])
    .join('\n');

  const textBlob = [
    rawBody.title,
    rawBody.text,
    rawBody.body,
    rawBody.rawText,
    rawBody.message,
    rawBody.shortOrderNumber,
    rawBody.code,
    dynamicEntriesBlob,
  ]
    .filter((v): v is string => typeof v === 'string')
    .join('\n');
  const plain = removeDiacritics(textBlob);

  if (
    /\bspf[-\s]?\d{2,8}\b/i.test(textBlob) ||
    /\b(shopeefood|shopee food|shopee partner|nowfood)\b/.test(plain)
  ) {
    return 'SHOPEEFOOD';
  }

  return 'GRABFOOD';
}

export function normalizeDeliveryCode(
  rawCode?: string | null,
  platform: DeliveryPlatform = 'GRABFOOD',
  fallbackId?: string,
): string {
  const prefix = platform === 'SHOPEEFOOD' ? 'SPF' : 'GF';
  if (rawCode && rawCode.trim()) {
    const cleaned = rawCode
      .trim()
      .toUpperCase()
      .replace(/^#/, '')
      .replace(/\s+/g, '');
    if (cleaned.startsWith('GF-') || cleaned.startsWith('SPF-')) {
      if (platform === 'SHOPEEFOOD' && cleaned.startsWith('SPF-')) {
        return cleaned;
      }
      if (platform === 'GRABFOOD' && cleaned.startsWith('GF-')) {
        return cleaned;
      }
    }
    const stripped = cleaned.replace(/^(?:SPF|GF)[-_]?/i, '');
    return `${prefix}-${stripped || '100'}`;
  }
  const suffix = (fallbackId || String(Math.floor(100 + Math.random() * 900)))
    .replace(/[^A-Z0-9]/gi, '')
    .slice(-5)
    .toUpperCase();
  return `${prefix}-${suffix || '100'}`;
}

function normalizeVndPrice(
  rawPrice: unknown,
  currencyExponent = 0,
): number | null {
  if (rawPrice === undefined || rawPrice === null || rawPrice === '') {
    return null;
  }
  const num = Number(rawPrice);
  if (!Number.isFinite(num) || num < 0) return null;
  if (currencyExponent > 0) {
    return Math.round(num / Math.pow(10, currencyExponent));
  }
  // GrabFood Partner API in VN sometimes sends minor units (VND * 100, e.g. 6500000 for 65,000đ)
  if (num >= 2_500_000 && num % 100 === 0 && (num / 100) % 500 === 0) {
    return Math.round(num / 100);
  }
  return Math.round(num);
}

function parseVietnameseMoneyToken(token?: string | null): number | null {
  if (!token) return null;
  const cleaned = token.trim().replace(/[^\d.,-]/g, '');
  if (!cleaned) return null;
  const negative = cleaned.startsWith('-');
  const digitsOnly = cleaned.replace(/[.,-]/g, '');
  if (!digitsOnly) return null;
  let val = Number(digitsOnly);
  if (!Number.isFinite(val) || val <= 0) return null;
  if (val < 1000 && /k\b/i.test(token)) {
    val *= 1000;
  }
  return negative ? -val : val;
}

function mapGrabExternalState(
  rawState?: unknown,
): 'NEW' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | undefined {
  if (typeof rawState !== 'string' || !rawState.trim()) return undefined;
  const upper = rawState.trim().toUpperCase();
  if (
    [
      'CANCELLED',
      'CANCELED',
      'FAILED',
      'REJECTED',
      'DRIVER_CANCELLED',
      'MERCHANT_CANCELLED',
      'USER_CANCELLED',
    ].includes(upper)
  ) {
    return 'CANCELLED';
  }
  if (['COMPLETED', 'DELIVERED', 'COLLECTED'].includes(upper)) {
    return 'COMPLETED';
  }
  if (
    ['ACCEPTED', 'CONFIRMED', 'PREPARING', 'DRIVER_ALLOCATED'].includes(upper)
  ) {
    return 'CONFIRMED';
  }
  return 'NEW';
}

export function parseOrderTextOrOcr(
  title: string,
  bodyText: string,
  platform: DeliveryPlatform,
): {
  shortCode: string;
  externalOrderId: string;
  items: ParsedGrabOrderItem[];
  grossSubtotal?: number;
  merchantDiscount?: number;
  reportedTotal?: number;
  hasAppPricing: boolean;
  note?: string;
} {
  const combined = `${title}\n${bodyText}`.trim();

  // 1. Extract explicit Booking/Order ID (e.g. "Mã đặt hàng A-A8V6XBVWWFV8AV" or "Mã đơn hàng: 241230...")
  const bookingIdMatch = combined.match(
    /(?:mã đặt hàng|ma dat hang|mã đơn hàng|ma don hang|order\s*id)\s*[:-]?\s*([A-Z0-9-]{6,28})\b/i,
  );
  const extractedBookingId = bookingIdMatch ? bookingIdMatch[1].trim() : null;

  // 2. Extract short code e.g. "GF-135", "SPF-208", "#GF-689", "Đơn #285"
  const explicitPrefixMatch = combined.match(/\b((?:GF|SPF)[-\s]?\d{2,7})\b/i);
  const genericCodeMatch = !explicitPrefixMatch
    ? combined.match(/(?:đơn|don|mã|ma|#)\s*#?((?:GF|SPF)?[-_]?[0-9]{2,8})\b/i)
    : null;
  const rawCode = explicitPrefixMatch
    ? explicitPrefixMatch[1].replace(/\s+/g, '')
    : genericCodeMatch
      ? genericCodeMatch[1].replace(/\s+/g, '')
      : null;

  const shortCode = normalizeDeliveryCode(
    rawCode,
    platform,
    extractedBookingId ?? undefined,
  );
  const externalOrderId =
    extractedBookingId ||
    (rawCode
      ? `notif-${platform.toLowerCase()}-${shortCode}`
      : `notif-${platform.toLowerCase()}-${Date.now()}`);

  const lines = bodyText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let reportedTotal: number | undefined;
  let subtotalCandidate: number | undefined;
  let discountTotal = 0;
  const noteList: string[] = [];

  // Extract inline "Ghi chú: ..."
  const explicitNoteMatch = bodyText.match(
    /(?:ghi chú|ghi chu|note|lưu ý|luu y)\s*[:-]\s*([^\n;|]+)/i,
  );
  if (explicitNoteMatch) {
    noteList.push(explicitNoteMatch[1].trim());
  }

  // Detect cutlery instruction (e.g. "X Không cần dụng cụ ăn uống")
  for (const line of lines) {
    const plain = removeDiacritics(line);
    if (
      plain.includes('khong can dung cu') ||
      plain.includes('khong lay dua')
    ) {
      noteList.push('Không cần dụng cụ ăn uống');
      break;
    }
  }

  // Scan totals and discounts line by line
  for (const line of lines) {
    const plain = removeDiacritics(line);

    // Final Total: "Tổng cộng 68.000đ" / "Thanh toán 68.000đ"
    const finalTotalMatch = line.match(
      /(?:tổng cộng|tong cong|khách trả|tong thanh toan|thanh toán|thanh toan|total)\s*[:-]?\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|d|₫|vnd|vnđ)?/i,
    );
    if (finalTotalMatch && !plain.includes('tam tinh')) {
      const val = parseVietnameseMoneyToken(finalTotalMatch[1]);
      if (val && val > 0) {
        reportedTotal = val;
      }
      continue;
    }

    // Subtotal: "Tổng (tạm tính) 68.000đ" or "Tổng: 68.000đ"
    const subMatch = line.match(
      /(?:tổng\s*\(tạm tính\)|tong\s*\(tam tinh\)|tạm tính|tam tinh|tổng|tong)\s*[:-]?\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|d|₫|vnd|vnđ)?/i,
    );
    if (subMatch) {
      const val = parseVietnameseMoneyToken(subMatch[1]);
      if (val && val > 0) {
        subtotalCandidate = val;
      }
      continue;
    }

    // Merchant Promo / Discount line e.g. "[Tiêu Điểm] Giảm giá món ... -10.000"
    const negMoneyMatch = line.match(
      /-\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|d|₫|vnd|vnđ)?\b/i,
    );
    if (
      negMoneyMatch &&
      (plain.includes('giam') ||
        plain.includes('khuyen mai') ||
        plain.includes('voucher') ||
        plain.includes('tieu diem') ||
        plain.includes('uu dai') ||
        line.includes('['))
    ) {
      const val = parseVietnameseMoneyToken(negMoneyMatch[1]);
      if (val && val > 0) {
        discountTotal += val;
      }
    }
  }

  if (reportedTotal === undefined && subtotalCandidate !== undefined) {
    reportedTotal = subtotalCandidate;
  }

  // Parse dish lines & attached customer note lines (supports both multi-line OCR screenshots and compact notifications)
  const items: ParsedGrabOrderItem[] = [];
  let collectingItemNote = false;

  const isIgnoredMetaLine = (line: string, plain: string): boolean => {
    if (!plain) return true;
    if (/^\d{1,2}:\d{2}\b/.test(plain)) return true; // phone clock status bar "16:54 ..."
    if (/^(?:¢|&|<|←)?\s*(?:gf|spf)[-\s]?\d+\b/i.test(line)) return true;
    if (
      /^(?:ma dat hang|ma don hang|1 san pham|\d+\s+san pham\s+cho|don hang nay khong co anh|x\s+khong can dung cu|khong can dung cu|bao gom thue|tong\s*\(|tong cong|tam tinh|bao cao su co|su co|ø|ghi chu|note|luu y)\b/.test(
        plain,
      )
    ) {
      return true;
    }
    if (
      plain.includes('giam gia') ||
      plain.includes('tieu diem') ||
      /^\d+k\s*\(mon tu/i.test(plain)
    ) {
      return true;
    }
    return false;
  };

  // Check if single-line comma-separated format e.g. "2x Bún đậu đặc biệt, 1x Trà tắc"
  const candidateSegments: string[] = [];
  for (const rawLine of lines) {
    if (/\d+\s*[xX×]\s+\S+.*,\s*\d+\s*[xX×]\s+\S+/.test(rawLine)) {
      for (const part of rawLine.split(/,\s*(?=\d+\s*[xX×])/)) {
        if (part.trim()) candidateSegments.push(part.trim());
      }
    } else {
      candidateSegments.push(rawLine);
    }
  }

  for (const seg of candidateSegments) {
    const cleanSeg = seg.replace(/^[-•*+]\s*/, '').trim();
    const plain = removeDiacritics(cleanSeg);

    if (isIgnoredMetaLine(cleanSeg, plain)) {
      collectingItemNote = false;
      continue;
    }

    if (
      /^(don hang|grabfood|shopeefood|ban co don|khach hang|tai xe)\b/.test(
        plain,
      ) &&
      !/\d+\s*[xX×]/.test(cleanSeg)
    ) {
      collectingItemNote = false;
      continue;
    }

    // Format A1 (explicit x/phần/suất OR trailing price): "1x Mẹt Đặc Biệt "Một" Người 78.000"
    const qtyExplicit = cleanSeg.match(
      /^(\d{1,2})\s*(?:[xX×]|phần|phan|suất|suat)\s+(.+?)(?:\s+[-–(:=]?\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|d|₫|vnd|vnđ)?\)?)?$/i,
    );
    // Format A2 (number + space + dish name without 'x', e.g. "2 Bún đậu thập cẩm 90.000")
    const qtyImplicit = !qtyExplicit
      ? cleanSeg.match(
          /^(\d{1,2})\s+([A-Za-zÀ-ỹ"'].+?)(?:\s+[-–(:=]?\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|d|₫|vnd|vnđ)?\)?)?$/i,
        )
      : null;

    const matchedQtyLine = qtyExplicit || qtyImplicit;
    if (matchedQtyLine) {
      // Avoid matching "10K (Món từ 40K)" or "1 sản phẩm cho ***"
      if (!/san pham cho/i.test(plain) && !/^\d+\s*k\b/i.test(plain)) {
        const qty = Number(matchedQtyLine[1]);
        const rawDishName = matchedQtyLine[2]
          .trim()
          .replace(/[-–:(]+$/, '')
          .trim();
        const parsedLinePrice = parseVietnameseMoneyToken(matchedQtyLine[3]);
        // In GrabMerchant & ShopeeFood screenshots, the trailing number on "2x Món A 156.000" is the line total (or unitPrice when qty=1)
        const unitPrice =
          parsedLinePrice && parsedLinePrice > 0
            ? qty > 1
              ? Math.round(parsedLinePrice / qty)
              : parsedLinePrice
            : null;

        if (qty > 0 && rawDishName.length >= 2) {
          items.push({
            name: rawDishName,
            quantity: qty,
            unitPrice,
            modifiers: [],
          });
          collectingItemNote = true;
          continue;
        }
      }
    }

    // Format B: "Bún đậu đặc biệt x2" or "Bún đậu đặc biệt x 2 130.000"
    const nameFirst = cleanSeg.match(
      /^(.+?)\s+[xX×]\s*(\d{1,2})(?:\s+[-–(:=]?\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|d|₫|vnd|vnđ)?\)?)?$/i,
    );
    if (nameFirst) {
      const rawDishName = nameFirst[1].trim();
      const qty = Number(nameFirst[2]);
      const parsedLinePrice = parseVietnameseMoneyToken(nameFirst[3]);
      const unitPrice =
        parsedLinePrice && parsedLinePrice > 0
          ? qty > 1
            ? Math.round(parsedLinePrice / qty)
            : parsedLinePrice
          : null;
      if (qty > 0 && rawDishName.length >= 2) {
        items.push({
          name: rawDishName,
          quantity: qty,
          unitPrice,
          modifiers: [],
        });
        collectingItemNote = true;
        continue;
      }
    }

    // Customer note bubble directly below an item in GrabMerchant / ShopeeFood OCR (e.g. "@ không cần dồi sụn với rau ăn kèm ,\nkco btrang thì e xin ạ...")
    if (collectingItemNote && items.length > 0) {
      const cleanedNoteLine = cleanSeg.replace(/^[@©💬📝#]+\s*/u, '').trim();
      if (cleanedNoteLine.length >= 3) {
        const lastItem = items[items.length - 1];
        lastItem.note = lastItem.note
          ? `${lastItem.note} ${cleanedNoteLine}`
          : cleanedNoteLine;
      }
    }
  }

  for (const it of items) {
    if (it.note) {
      noteList.push(items.length > 1 ? `${it.name}: ${it.note}` : it.note);
    }
  }

  const itemsSum = items.reduce(
    (sum, it) => sum + (it.unitPrice ?? 0) * it.quantity,
    0,
  );
  const hasAnyItemPrice = items.some(
    (it) => it.unitPrice !== null && it.unitPrice > 0,
  );
  const hasAppPricing =
    hasAnyItemPrice || (reportedTotal !== undefined && reportedTotal > 0);

  const grossSubtotal = itemsSum > 0 ? itemsSum : reportedTotal;
  const inferredDiscount =
    discountTotal > 0
      ? discountTotal
      : itemsSum > 0 && reportedTotal !== undefined && itemsSum > reportedTotal
        ? itemsSum - reportedTotal
        : undefined;

  const uniqueNotes = [
    ...new Set(noteList.map((n) => n.trim()).filter(Boolean)),
  ];

  return {
    shortCode,
    externalOrderId,
    items,
    ...(grossSubtotal !== undefined ? { grossSubtotal } : {}),
    ...(inferredDiscount !== undefined && inferredDiscount > 0
      ? { merchantDiscount: inferredDiscount }
      : {}),
    ...(reportedTotal !== undefined ? { reportedTotal } : {}),
    hasAppPricing,
    ...(uniqueNotes.length > 0 ? { note: uniqueNotes.join(' • ') } : {}),
  };
}

const STRUCTURAL_WEBHOOK_KEYS = new Set([
  'items',
  'lines',
  'orderid',
  'externalorderid',
  'id',
  'shortordernumber',
  'code',
  'ordernumber',
  'merchantid',
  'partnermerchantid',
  'state',
  'orderstate',
  'status',
  'currency',
  'featureflags',
  'ordertype',
  'price',
  'grosssubtotal',
  'merchantdiscount',
  'discount',
  'reportedtotal',
  'grosstotal',
  'total',
  'receiver',
  'eater',
  'customername',
  'customerphone',
  'cutlery',
  'servicefee',
  'platform',
  'app',
  'appname',
  'packagename',
  'apppackage',
  '_rawbodytext',
  'token',
  'branchid',
  'note',
]);

function extractNotificationFields(rawBody: Record<string, unknown>): {
  notifTitle: string;
  notifText: string;
} {
  const stdTitle =
    typeof rawBody.title === 'string' ? rawBody.title.trim() : '';
  const stdTextParts = [
    rawBody.text,
    rawBody.bigText,
    rawBody.body,
    rawBody.rawText,
    rawBody.notification,
    !Array.isArray(rawBody.items) ? rawBody.message : '',
  ]
    .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
    .map((v) => v.trim());

  const dedupedStdText = [...new Set(stdTextParts)].join('\n');
  if (stdTitle || dedupedStdText) {
    return { notifTitle: stdTitle, notifText: dedupedStdText };
  }

  if (Array.isArray(rawBody.items) || Array.isArray(rawBody.lines)) {
    return { notifTitle: '', notifText: '' };
  }

  // Fallback for MacroDroid custom Query/Form Parameter mappings e.g. { "{not_title}": "{notification}", "{not_title} - {notification}": "" }
  const customEntries = Object.entries(rawBody).filter(
    ([k]) =>
      Boolean(k.trim()) && !STRUCTURAL_WEBHOOK_KEYS.has(k.trim().toLowerCase()),
  );
  if (customEntries.length === 0) {
    return { notifTitle: '', notifText: '' };
  }

  const normalizeCompact = (s: string) =>
    s
      .replace(/[\s\-–—:|]+/g, ' ')
      .trim()
      .toLowerCase();

  const nonEmptyValEntries = customEntries.filter(
    ([, v]) => typeof v === 'string' && Boolean(v.trim()),
  ) as Array<[string, string]>;

  if (nonEmptyValEntries.length > 0) {
    const [firstKey, firstVal] = nonEmptyValEntries[0];
    const title = firstKey.trim();
    const textParts: string[] = [firstVal.trim()];
    const combinedBaseline = normalizeCompact(`${title} ${firstVal}`);

    for (let i = 1; i < nonEmptyValEntries.length; i++) {
      const [k, v] = nonEmptyValEntries[i];
      const piece = `${k.trim()}: ${v.trim()}`;
      if (!combinedBaseline.includes(normalizeCompact(v))) {
        textParts.push(piece);
      }
    }

    for (const [k, v] of customEntries) {
      const strVal = typeof v === 'string' ? v.trim() : '';
      if (!strVal) {
        const normKey = normalizeCompact(k);
        if (
          normKey &&
          normKey !== combinedBaseline &&
          !combinedBaseline.includes(normKey)
        ) {
          textParts.push(k.trim());
        }
      }
    }

    return {
      notifTitle: title,
      notifText: textParts.join('\n'),
    };
  }

  const keyOnlyLines = customEntries.map(([k]) => k.trim()).filter(Boolean);
  return {
    notifTitle: '',
    notifText: [...new Set(keyOnlyLines)].join('\n'),
  };
}

export function parseGrabWebhookPayload(
  rawBody: Record<string, unknown>,
  explicitSource?: ParsedGrabWebhookPayload['source'],
  explicitPlatform?: DeliveryPlatform,
): ParsedGrabWebhookPayload {
  if (!rawBody || typeof rawBody !== 'object') {
    throw new BadRequestException('Payload đơn hàng App không hợp lệ');
  }

  const platform = detectDeliveryPlatform(rawBody, explicitPlatform);
  const platformLabel = platform === 'SHOPEEFOOD' ? 'ShopeeFood' : 'GrabFood';

  // Case 1: Raw notification bridge / OCR text payload ({ title, text } OR custom MacroDroid query/form parameters)
  const { notifTitle, notifText } = extractNotificationFields(rawBody);

  // Case 0: MacroDroid "Test Actions" button (sends ONLY unexpanded "{not_title}" / "{not_text}" or empty ping)
  const rawNotifCombined = `${notifTitle}\n${notifText}`.trim();
  const macroVarPattern =
    /\{not_[a-z0-9_]+\}|\[not_[a-z0-9_]+\]|\{notification[a-z0-9_]*\}|\[notification[a-z0-9_]*\]/gi;
  const cleanedTitle = notifTitle.replace(macroVarPattern, '').trim();
  const cleanedText = notifText.replace(macroVarPattern, '').trim();
  const combinedNotifPreview = `${cleanedTitle}\n${cleanedText}`.trim();
  const strippedPunct = combinedNotifPreview.replace(/[\s,.:;-]+/g, '').trim();

  const isMacroDroidTestAction =
    explicitSource !== 'ocr_vision' &&
    !Array.isArray(rawBody.items) &&
    !Array.isArray(rawBody.lines) &&
    !rawBody.orderID &&
    !rawBody.orderId &&
    strippedPunct.length === 0 &&
    (/\{not_[a-z0-9_]+\}|\[not_[a-z0-9_]+\]|\{notification[a-z0-9_]*\}|\[notification[a-z0-9_]*\]/i.test(
      rawNotifCombined,
    ) ||
      Object.keys(rawBody).length === 0 ||
      Boolean(rawBody._rawBodyText));

  if (isMacroDroidTestAction) {
    const prefix = platform === 'SHOPEEFOOD' ? 'SPF' : 'GF';
    const rand = Math.floor(100 + Math.random() * 900);
    return {
      platform,
      source: 'notification_bridge',
      eventType: 'ORDER_SUBMIT',
      externalOrderId: `macrodroid-test-${Date.now()}-${rand}`,
      shortCode: `${prefix}-TEST${rand}`,
      orderState: 'NEW',
      orderType: 'Giao hàng',
      serviceFee: 0,
      grossSubtotal: 78000,
      merchantDiscount: 10000,
      reportedTotal: 68000,
      hasAppPricing: true,
      currencyExponent: 0,
      note: 'Test kết nối trực tiếp từ MacroDroid thành công!',
      items: [
        {
          name: 'Mẹt Đặc Biệt "Một" Người (Test MacroDroid)',
          quantity: 1,
          unitPrice: 78000,
          modifiers: [],
        },
      ],
    };
  }

  if ((cleanedText || cleanedTitle) && !Array.isArray(rawBody.items)) {
    const effectiveText = cleanedText || cleanedTitle;
    const parsedNotif = parseOrderTextOrOcr(
      cleanedText ? cleanedTitle : '',
      effectiveText,
      platform,
    );

    if (parsedNotif.items.length === 0) {
      if (explicitSource === 'ocr_vision') {
        throw new BadRequestException(
          `Không tìm thấy danh sách món ăn trong ảnh đơn ${platformLabel}`,
        );
      }

      const plainCombined = removeDiacritics(combinedNotifPreview);
      const hasExplicitAppCode =
        /\b(?:gf|spf)[-\s]?\d{2,7}\b/i.test(combinedNotifPreview) ||
        /(?:mã đơn|ma don|mã đặt|ma dat|đơn\s*#|don\s*#)\s*[a-z0-9-]{3,}/i.test(
          combinedNotifPreview,
        );
      const isNonOrderAlert =
        /\b(tai xe da den|da giao|hoan tat|doi soat|tong ket doanh thu|rut tien|cap nhat ung dung|danh gia moi|chat moi)\b/.test(
          plainCombined,
        ) &&
        !/\b(don hang moi|don moi|co don|nhan don|cho xac nhan)\b/.test(
          plainCombined,
        );
      const looksLikeNewOrderAlert =
        !isNonOrderAlert &&
        (hasExplicitAppCode ||
          /\b(don hang moi|don moi|ban co \d* ?don|co don hang|nhan don|cho xac nhan|chuan bi don|new order|incoming order)\b/.test(
            plainCombined,
          ));

      if (!looksLikeNewOrderAlert) {
        return {
          platform,
          source: explicitSource ?? 'notification_bridge',
          eventType: 'NON_ORDER_IGNORED',
          externalOrderId: `ignored-${Date.now()}`,
          shortCode: parsedNotif.shortCode,
          orderType: 'Giao hàng',
          serviceFee: 0,
          hasAppPricing: false,
          currencyExponent: 0,
          note: combinedNotifPreview.slice(0, 240),
          items: [],
        };
      }

      // Real GrabMerchant / Shopee Partner summary push notification without itemized dishes in banner
      const fallbackGross = parsedNotif.reportedTotal ?? 0;
      const summaryNote = [
        parsedNotif.note,
        `Thông báo ${platformLabel}: "${combinedNotifPreview.replace(/\s+/g, ' ').slice(0, 200)}"`,
      ]
        .filter(Boolean)
        .join(' • ');

      return {
        platform,
        source: explicitSource ?? 'notification_bridge',
        eventType: 'ORDER_SUBMIT',
        externalOrderId:
          (typeof rawBody.orderID === 'string' && rawBody.orderID.trim()) ||
          (typeof rawBody.externalOrderId === 'string' &&
            rawBody.externalOrderId.trim()) ||
          parsedNotif.externalOrderId,
        shortCode: parsedNotif.shortCode,
        orderState: 'NEW',
        orderType: 'Giao hàng',
        serviceFee: 0,
        ...(fallbackGross > 0
          ? {
              grossSubtotal: fallbackGross,
              reportedTotal: fallbackGross,
            }
          : {}),
        hasAppPricing: fallbackGross > 0,
        currencyExponent: 0,
        note: summaryNote,
        items: [
          {
            name: `Đơn ${platformLabel} #${parsedNotif.shortCode} (từ thông báo máy)`,
            quantity: 1,
            unitPrice: fallbackGross > 0 ? fallbackGross : null,
            modifiers: [],
          },
        ],
      };
    }
    return {
      platform,
      source: explicitSource ?? 'notification_bridge',
      eventType: 'ORDER_SUBMIT',
      externalOrderId:
        (typeof rawBody.orderID === 'string' && rawBody.orderID.trim()) ||
        (typeof rawBody.externalOrderId === 'string' &&
          rawBody.externalOrderId.trim()) ||
        parsedNotif.externalOrderId,
      shortCode: parsedNotif.shortCode,
      merchantId:
        typeof rawBody.merchantID === 'string'
          ? rawBody.merchantID.trim()
          : typeof rawBody.merchantId === 'string'
            ? rawBody.merchantId.trim()
            : undefined,
      orderState: 'NEW',
      orderType: 'Giao hàng',
      serviceFee: 0,
      grossSubtotal: parsedNotif.grossSubtotal,
      merchantDiscount: parsedNotif.merchantDiscount,
      reportedTotal: parsedNotif.reportedTotal,
      hasAppPricing: parsedNotif.hasAppPricing,
      currencyExponent: 0,
      note: parsedNotif.note,
      items: parsedNotif.items,
    };
  }

  // Case 2: Official Partner API Webhook OR Structured JSON Payload
  const externalOrderId =
    (typeof rawBody.orderID === 'string' && rawBody.orderID.trim()) ||
    (typeof rawBody.orderId === 'string' && rawBody.orderId.trim()) ||
    (typeof rawBody.externalOrderId === 'string' &&
      rawBody.externalOrderId.trim()) ||
    (typeof rawBody.id === 'string' && rawBody.id.trim()) ||
    '';

  const rawShortNum =
    (typeof rawBody.shortOrderNumber === 'string' &&
      rawBody.shortOrderNumber.trim()) ||
    (typeof rawBody.code === 'string' && rawBody.code.trim()) ||
    (typeof rawBody.orderNumber === 'string' && rawBody.orderNumber.trim()) ||
    null;

  const merchantId =
    (typeof rawBody.merchantID === 'string' && rawBody.merchantID.trim()) ||
    (typeof rawBody.partnerMerchantID === 'string' &&
      rawBody.partnerMerchantID.trim()) ||
    (typeof rawBody.merchantId === 'string' && rawBody.merchantId.trim()) ||
    undefined;

  const orderState = mapGrabExternalState(
    rawBody.state ?? rawBody.orderState ?? rawBody.status,
  );

  const currencyObj =
    rawBody.currency && typeof rawBody.currency === 'object'
      ? (rawBody.currency as Record<string, unknown>)
      : null;
  const currencyExponent =
    currencyObj &&
    typeof currencyObj.exponent === 'number' &&
    Number.isInteger(currencyObj.exponent) &&
    currencyObj.exponent >= 0
      ? currencyObj.exponent
      : 0;

  const rawItems = Array.isArray(rawBody.items)
    ? rawBody.items
    : Array.isArray(rawBody.lines)
      ? rawBody.lines
      : [];

  // State-only update webhook
  if (rawItems.length === 0 && externalOrderId && orderState) {
    return {
      platform,
      source: explicitSource ?? 'partner_api',
      eventType: 'ORDER_STATE',
      externalOrderId,
      shortCode: normalizeDeliveryCode(rawShortNum, platform, externalOrderId),
      merchantId,
      orderState,
      orderType: 'Giao hàng',
      serviceFee: 0,
      hasAppPricing: false,
      currencyExponent,
      items: [],
    };
  }

  if (rawItems.length === 0) {
    throw new BadRequestException(
      `Đơn hàng ${platformLabel} phải có danh sách món (items)`,
    );
  }

  const items: ParsedGrabOrderItem[] = rawItems.map((raw, index) => {
    if (!raw || typeof raw !== 'object') {
      throw new BadRequestException(`Món thứ ${index + 1} không hợp lệ`);
    }
    const itemObj = raw as Record<string, unknown>;
    const name = typeof itemObj.name === 'string' ? itemObj.name.trim() : '';
    const quantity = Number(itemObj.quantity ?? 1);
    if (!name || !Number.isInteger(quantity) || quantity <= 0) {
      throw new BadRequestException(
        `Món thứ ${index + 1} thiếu tên hoặc số lượng không hợp lệ`,
      );
    }

    const unitPrice = normalizeVndPrice(
      itemObj.price ?? itemObj.unitPrice,
      currencyExponent,
    );

    const modifiersRaw = Array.isArray(itemObj.modifiers)
      ? itemObj.modifiers
      : [];
    const modifiers: ParsedGrabModifier[] = modifiersRaw
      .filter((m): m is Record<string, unknown> =>
        Boolean(m && typeof m === 'object'),
      )
      .map((m) => ({
        name: typeof m.name === 'string' ? m.name.trim() : 'Topping',
        quantity: Math.max(1, Number(m.quantity ?? 1)),
        price: normalizeVndPrice(m.price, currencyExponent) ?? 0,
      }))
      .filter((m) => Boolean(m.name));

    const itemSpec =
      typeof itemObj.specifications === 'string'
        ? itemObj.specifications.trim()
        : typeof itemObj.note === 'string'
          ? itemObj.note.trim()
          : '';

    return {
      ...(typeof itemObj.id === 'string' ? { externalItemId: itemObj.id } : {}),
      name,
      quantity,
      unitPrice,
      ...(itemSpec ? { note: itemSpec } : {}),
      modifiers,
    };
  });

  const featureFlags =
    rawBody.featureFlags && typeof rawBody.featureFlags === 'object'
      ? (rawBody.featureFlags as Record<string, unknown>)
      : null;
  const rawOrderTypeCandidate = featureFlags?.orderType ?? rawBody.orderType;
  const grabOrderTypeRaw = (
    typeof rawOrderTypeCandidate === 'string'
      ? rawOrderTypeCandidate
      : 'DeliveredByGrab'
  ).toLowerCase();
  const orderType: 'Giao hàng' | 'Mang đi' =
    grabOrderTypeRaw.includes('takeaway') ||
    grabOrderTypeRaw.includes('selfpick') ||
    grabOrderTypeRaw.includes('mang đi')
      ? 'Mang đi'
      : 'Giao hàng';

  const priceObj =
    rawBody.price && typeof rawBody.price === 'object'
      ? (rawBody.price as Record<string, unknown>)
      : null;

  const itemsGrossSum = items.reduce((sum, item) => {
    const modSum = item.modifiers.reduce(
      (acc, m) => acc + m.price * m.quantity,
      0,
    );
    return sum + ((item.unitPrice ?? 0) + modSum) * item.quantity;
  }, 0);

  const rawSubtotal = normalizeVndPrice(
    rawBody.grossSubtotal ?? priceObj?.subtotal,
    currencyExponent,
  );
  const grossSubtotal =
    rawSubtotal && rawSubtotal > 0
      ? rawSubtotal
      : itemsGrossSum > 0
        ? itemsGrossSum
        : undefined;

  const explicitDiscount = normalizeVndPrice(
    rawBody.merchantDiscount ??
      rawBody.discount ??
      priceObj?.merchantFundPromo ??
      priceObj?.promoDiscount,
    currencyExponent,
  );

  const explicitReportedTotal = normalizeVndPrice(
    rawBody.reportedTotal ??
      rawBody.grossTotal ??
      rawBody.total ??
      priceObj?.total ??
      priceObj?.eaterPayment,
    currencyExponent,
  );

  const merchantDiscount =
    explicitDiscount && explicitDiscount > 0
      ? explicitDiscount
      : grossSubtotal &&
          explicitReportedTotal &&
          grossSubtotal > explicitReportedTotal
        ? grossSubtotal - explicitReportedTotal
        : undefined;

  const reportedTotal =
    explicitReportedTotal && explicitReportedTotal > 0
      ? explicitReportedTotal
      : grossSubtotal !== undefined
        ? Math.max(0, grossSubtotal - (merchantDiscount ?? 0))
        : undefined;

  const hasAppPricing =
    items.some((it) => it.unitPrice !== null && it.unitPrice > 0) ||
    (reportedTotal !== undefined && reportedTotal > 0);

  const receiverObj =
    (rawBody.receiver && typeof rawBody.receiver === 'object'
      ? (rawBody.receiver as Record<string, unknown>)
      : null) ??
    (rawBody.eater && typeof rawBody.eater === 'object'
      ? (rawBody.eater as Record<string, unknown>)
      : null);

  const customerName =
    (typeof rawBody.customerName === 'string' && rawBody.customerName.trim()) ||
    (typeof receiverObj?.name === 'string' && receiverObj.name.trim()) ||
    undefined;
  const customerPhone =
    (typeof rawBody.customerPhone === 'string' &&
      rawBody.customerPhone.trim()) ||
    (typeof receiverObj?.phone === 'string' && receiverObj.phone.trim()) ||
    undefined;

  const noteParts: string[] = [];
  if (customerName) {
    noteParts.push(
      `Khách: ${customerName}${customerPhone ? ` (${customerPhone})` : ''}`,
    );
  }
  if (typeof rawBody.note === 'string' && rawBody.note.trim()) {
    noteParts.push(rawBody.note.trim());
  }
  if (rawBody.cutlery === false) {
    noteParts.push('Không cần dụng cụ ăn uống');
  }

  for (const item of items) {
    const extras: string[] = [];
    if (item.modifiers.length > 0) {
      extras.push(
        item.modifiers
          .map((m) => `+${m.quantity > 1 ? `${m.quantity}x ` : ''}${m.name}`)
          .join(', '),
      );
    }
    if (item.note) extras.push(item.note);
    if (extras.length > 0) {
      noteParts.push(
        items.length > 1
          ? `${item.name}: ${extras.join(' | ')}`
          : extras.join(' | '),
      );
    }
  }

  const resolvedExternalId =
    externalOrderId ||
    `${platform.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const shortCode = normalizeDeliveryCode(
    rawShortNum,
    platform,
    resolvedExternalId,
  );

  return {
    platform,
    source:
      explicitSource ??
      (rawBody.orderID || rawBody.shortOrderNumber
        ? 'partner_api'
        : 'notification_bridge'),
    eventType: 'ORDER_SUBMIT',
    externalOrderId: resolvedExternalId,
    shortCode,
    merchantId,
    orderState: orderState ?? 'NEW',
    orderType,
    customerName,
    customerPhone,
    serviceFee: 0,
    grossSubtotal,
    ...(merchantDiscount ? { merchantDiscount } : {}),
    ...(reportedTotal !== undefined ? { reportedTotal } : {}),
    hasAppPricing,
    currencyExponent,
    ...(noteParts.length > 0 ? { note: noteParts.join(' • ') } : {}),
    items,
  };
}

export function matchGrabDishToMenu(
  grabDishName: string,
  menuItems: BranchMenuLookupItem[],
): BranchMenuLookupItem | null {
  const cleanedGrab = grabDishName
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();

  const targetLower = grabDishName.toLowerCase().trim();
  const targetCleanLower = cleanedGrab.toLowerCase();
  const targetPlain = removeDiacritics(cleanedGrab || grabDishName);
  const targetNoPrefix = targetPlain
    .replace(/^(?:met|phan|suat|hop)\s+(?:bun\s+dau\s+)?/, '')
    .trim();
  const targetTokens = targetPlain.split(/\s+/).filter(Boolean);

  let best: BranchMenuLookupItem | null = null;
  let bestScore = 0;

  for (const item of menuItems) {
    const candLower = item.name.toLowerCase().trim();
    const candPlain = removeDiacritics(item.name);
    const candTokens = candPlain.split(/\s+/).filter(Boolean);

    let score = 0;
    if (candLower === targetLower || candLower === targetCleanLower) {
      score = 100;
    } else if (candPlain === targetPlain || candPlain === targetNoPrefix) {
      score = 96;
    } else if (
      candPlain.length >= 4 &&
      targetPlain.length >= 4 &&
      (candPlain.includes(targetPlain) || targetPlain.includes(candPlain))
    ) {
      score = 84;
    } else if (targetTokens.length > 0 && candTokens.length > 0) {
      const overlap = targetTokens.filter((t) => candTokens.includes(t)).length;
      const ratio = overlap / Math.max(targetTokens.length, candTokens.length);
      if (ratio >= 0.65) {
        score = Math.round(68 + ratio * 15);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return bestScore >= 72 ? best : null;
}

export async function parseDeliveryScreenshotWithGemini(options: {
  imageBase64?: string;
  mimeType?: string;
  ocrText?: string;
  platformHint?: DeliveryPlatform;
  geminiApiKey?: string;
}): Promise<ParsedGrabWebhookPayload | null> {
  const apiKey = (
    options.geminiApiKey ||
    process.env.GEMINI_API_KEY ||
    ''
  ).trim();
  if (!apiKey || (!options.imageBase64 && !options.ocrText)) {
    return null;
  }

  const parts: Array<Record<string, unknown>> = [
    {
      text: `Bạn là AI đọc ảnh chụp màn hình đơn hàng GrabFood (GrabMerchant) và ShopeeFood (Shopee Partner) cho quán ăn Việt Nam.
Hãy trích xuất chính xác JSON (không kèm markdown):
{
  "platform": "GRABFOOD" hoặc "SHOPEEFOOD",
  "shortOrderNumber": "GF-135" hoặc "SPF-135",
  "orderID": "mã đặt hàng dài nếu có VD A-A8V6XBVWWFV8AV",
  "cutlery": true hoặc false (false nếu có dòng Không cần dụng cụ ăn uống),
  "grossSubtotal": số tiền gốc các món trước giảm giá (VD 78000),
  "merchantDiscount": số tiền giảm giá/khuyến mãi món (số dương, VD 10000),
  "reportedTotal": số tiền Tổng cộng / Tạm tính sau giảm giá trên đơn (VD 68000),
  "note": "ghi chú khách hàng (VD không cần dồi sụn...)",
  "items": [
    { "name": "tên món trên app", "quantity": 1, "price": 78000 }
  ]
}`,
    },
  ];

  if (options.imageBase64) {
    const cleanB64 = options.imageBase64.replace(/^data:[^;]+;base64,/, '');
    parts.push({
      inlineData: {
        mimeType: options.mimeType || 'image/jpeg',
        data: cleanB64,
      },
    });
  }
  if (options.ocrText?.trim()) {
    parts.push({ text: `Văn bản OCR tham khảo:\n${options.ocrText.trim()}` });
  }

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        }),
      },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const jsonText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!jsonText) return null;
    const parsedJson = JSON.parse(jsonText) as Record<string, unknown>;
    return parseGrabWebhookPayload(
      parsedJson,
      'ocr_vision',
      options.platformHint,
    );
  } catch {
    return null;
  }
}
