// この端末で予約したものの控え (予約の内容のページの URL を忘れても開けるように)。localStorage だけに置く
export interface SavedOrder {
  orderId: string;
  eventId: string;
  eventName: string;
  slot: string;
  quantity: number;
}

const KEY = 'wt.orders';

export function savedOrders(): SavedOrder[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as SavedOrder[]).filter((o) => o && typeof o.orderId === 'string') : [];
  } catch {
    return [];
  }
}

export function saveOrder(o: SavedOrder) {
  try {
    const list = [o, ...savedOrders().filter((x) => x.orderId !== o.orderId)].slice(0, 30);
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* プライベートブラウズなどでは控えを残さない */
  }
}

export const orderPath = (orderId: string) => `/order.html?order=${encodeURIComponent(orderId)}`;
