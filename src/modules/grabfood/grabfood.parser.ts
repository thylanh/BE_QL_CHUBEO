import { BadRequestException } from '@nestjs/common';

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
  source: 'partner_api' | 'notification_bridge' | 'simulator';
  eventType: 'ORDER_SUBMIT' | 'ORDER_STATE';
  externalOrderId: string;
  shortCode: string; // e.g. "GF-284"
  merchantId?: string;
  orderState?: 'NEW' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED';
  orderType: 'Giao hàng' | 'Mang đi';
  customerName?: string;
  customerPhone?: string;
  serviceFee: number;
  reportedTotal?: number;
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

function normalizeGrabCode(
  rawCode?: string | null,
  fallbackId?: string,
): string {
  if (rawCode && rawCode.trim()) {
    const cleaned = rawCode.trim().toUpperCase().replace(/^#/, '');
    return cleaned.startsWith('GF-')
      ? cleaned
      : `GF-${cleaned.replace(/^GF/i, '')}`;
  }
  const suffix = (fallbackId || String(Math.floor(100 + Math.random() * 900)))
    .replace(/[^A-Z0-9]/gi, '')
    .slice(-5)
    .toUpperCase();
  return `GF-${suffix || '100'}`;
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

function parseNotificationBridgeText(
  title: string,
  bodyText: string,
): {
  shortCode: string;
  externalOrderId: string;
  items: ParsedGrabOrderItem[];
  reportedTotal?: number;
  note?: string;
} {
  const combined = `${title}\n${bodyText}`.trim();

  // Extract Grab code e.g. "#GF-412", "GF-412", "GF412", "Đơn #285"
  const codeMatch =
    combined.match(/\b(GF[-\s]?\d{2,6})\b/i) ||
    combined.match(/(?:đơn|don|ma|mã|#)\s*#?([A-Z0-9-]{3,12})\b/i);
  const rawCode = codeMatch ? codeMatch[1].replace(/\s+/g, '') : null;
  const shortCode = normalizeGrabCode(rawCode);
  const externalOrderId = rawCode
    ? `notif-${shortCode}`
    : `notif-${Date.now()}`;

  // Extract optional total e.g. "Tổng: 155.000đ" or "155,000 VND"
  let reportedTotal: number | undefined;
  const totalMatch = combined.match(
    /(?:tổng|tong|total|thanh toán|thanh toan)\s*[:-]?\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|d|₫|vnd|vnđ)?/i,
  );
  if (totalMatch) {
    const parsedTotal = Number(totalMatch[1].replace(/[.,]/g, ''));
    if (Number.isFinite(parsedTotal) && parsedTotal > 0) {
      reportedTotal = parsedTotal;
    }
  }

  // Extract optional note e.g. "Ghi chú: Không mắm tôm"
  let note: string | undefined;
  const noteMatch = bodyText.match(
    /(?:ghi chú|ghi chu|note|lưu ý|luu y)\s*[:-]\s*([^\n;|]+)/i,
  );
  if (noteMatch) {
    note = noteMatch[1].trim();
  }

  // Clean body text before splitting items
  const cleanedBody = bodyText
    .replace(/(?:ghi chú|ghi chu|note|lưu ý|luu y)\s*[:-]\s*[^\n;|]+/gi, '')
    .replace(
      /(?:tổng|tong|total|thanh toán|thanh toan)\s*[:-]?\s*\d[\d.,]*\s*(?:đ|d|₫|vnd|vnđ)?/gi,
      '',
    )
    .trim();

  const segments = cleanedBody
    .split(/[\n;|]+|,\s*(?=\d+\s*[xX×]|\D)/)
    .map((s) => s.trim().replace(/^[-•*+]\s*/, ''))
    .filter(Boolean);

  const items: ParsedGrabOrderItem[] = [];
  for (const seg of segments) {
    const segPlain = removeDiacritics(seg);
    if (
      /^(don hang|grabfood|ban co don|khach hang|tai xe)\b/.test(segPlain) &&
      !/\d+\s*[xX×]/.test(seg)
    ) {
      continue;
    }

    // Format A: "2x Bún đậu đặc biệt (69.000đ)" or "2 x Bún đậu đặc biệt - 69000" or "2 Bún đậu thập cẩm"
    const qtyFirst = seg.match(
      /^(\d+)\s*(?:[xX×]|phần|phan|suất|suat)?\s+(.+?)(?:\s*[-–(:=]?\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|d|₫|vnd|vnđ)?\)?)?$/i,
    );
    if (qtyFirst) {
      const qty = Number(qtyFirst[1]);
      const rawDishName = qtyFirst[2]
        .trim()
        .replace(/[-–:(]+$/, '')
        .trim();
      const rawPrice = qtyFirst[3]
        ? Number(qtyFirst[3].replace(/[.,]/g, ''))
        : null;
      if (qty > 0 && rawDishName.length >= 2) {
        items.push({
          name: rawDishName,
          quantity: qty,
          unitPrice:
            rawPrice && Number.isFinite(rawPrice) && rawPrice > 0
              ? rawPrice
              : null,
          modifiers: [],
        });
        continue;
      }
    }

    // Format B: "Bún đậu đặc biệt x2"
    const nameFirst = seg.match(/^(.+?)\s+[xX×]\s*(\d+)$/);
    if (nameFirst) {
      const rawDishName = nameFirst[1].trim();
      const qty = Number(nameFirst[2]);
      if (qty > 0 && rawDishName.length >= 2) {
        items.push({
          name: rawDishName,
          quantity: qty,
          unitPrice: null,
          modifiers: [],
        });
      }
    }
  }

  return {
    shortCode,
    externalOrderId,
    items,
    ...(reportedTotal !== undefined ? { reportedTotal } : {}),
    ...(note ? { note } : {}),
  };
}

export function parseGrabWebhookPayload(
  rawBody: Record<string, unknown>,
  explicitSource?: ParsedGrabWebhookPayload['source'],
): ParsedGrabWebhookPayload {
  if (!rawBody || typeof rawBody !== 'object') {
    throw new BadRequestException('Payload GrabFood không hợp lệ');
  }

  // Case 1: Raw notification bridge text payload ({ title, text } / { message } / { rawText })
  const notifTitle =
    typeof rawBody.title === 'string' ? rawBody.title.trim() : '';
  const notifText =
    typeof rawBody.text === 'string'
      ? rawBody.text.trim()
      : typeof rawBody.body === 'string'
        ? rawBody.body.trim()
        : typeof rawBody.rawText === 'string'
          ? rawBody.rawText.trim()
          : typeof rawBody.message === 'string' && !Array.isArray(rawBody.items)
            ? rawBody.message.trim()
            : '';

  if (notifText && !Array.isArray(rawBody.items)) {
    const parsedNotif = parseNotificationBridgeText(notifTitle, notifText);
    if (parsedNotif.items.length === 0) {
      throw new BadRequestException(
        'Không tìm thấy danh sách món ăn trong nội dung thông báo GrabFood',
      );
    }
    return {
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
      reportedTotal: parsedNotif.reportedTotal,
      currencyExponent: 0,
      note: parsedNotif.note,
      items: parsedNotif.items,
    };
  }

  // Case 2: Official GrabFood Partner API Webhook OR Structured JSON Payload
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

  // State-only update webhook (e.g. Grab sends { orderID, merchantID, state: "CANCELLED" })
  if (rawItems.length === 0 && externalOrderId && orderState) {
    return {
      source: explicitSource ?? 'partner_api',
      eventType: 'ORDER_STATE',
      externalOrderId,
      shortCode: normalizeGrabCode(rawShortNum, externalOrderId),
      merchantId,
      orderState,
      orderType: 'Giao hàng',
      serviceFee: 0,
      currencyExponent,
      items: [],
    };
  }

  if (rawItems.length === 0) {
    throw new BadRequestException(
      'Đơn hàng GrabFood phải có danh sách món (items)',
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
  const serviceFee =
    normalizeVndPrice(
      rawBody.serviceFee ?? priceObj?.merchantChargeFee ?? 0,
      currencyExponent,
    ) ?? 0;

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
    noteParts.push('Không lấy đũa/muỗng nhựa');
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
      noteParts.push(`${item.name}: ${extras.join(' | ')}`);
    }
  }

  const resolvedExternalId =
    externalOrderId ||
    `grab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const shortCode = normalizeGrabCode(rawShortNum, resolvedExternalId);

  return {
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
    serviceFee,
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
    } else if (candPlain === targetPlain) {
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
