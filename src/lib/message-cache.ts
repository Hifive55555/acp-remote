import type { Message, MessageDelta } from "./types";

export function applyDelta(messages: Message[], delta: MessageDelta, revision: number): Message[] | null {
  if (revision !== delta.baseRevision) return null;
  const index = messages.findLastIndex(m => m.id === delta.messageId);
  const message = messages[index];
  const block = message?.blocks?.[delta.index];
  if (!block || block.type !== delta.type || block.text.length !== delta.offset) return null;
  const blocks = message.blocks!.slice();
  blocks[delta.index] = { ...block, text: block.text + delta.text };
  const next = messages.slice();
  next[index] = { ...message, blocks };
  return next;
}

export type MessageCache = {
  messages: Record<string, Message[]>;
  loaded: Record<string, boolean>;
  hasMore: Record<string, boolean>;
  nextCursor: Record<string, number | null>;
  totalCount: Record<string, number>;
};

export function dropPages(cache: MessageCache, ids: string[]): MessageCache {
  if (!ids.length) return cache;
  const next = {
    messages: { ...cache.messages }, loaded: { ...cache.loaded },
    hasMore: { ...cache.hasMore }, nextCursor: { ...cache.nextCursor },
    totalCount: { ...cache.totalCount },
  };
  for (const id of ids) {
    for (const values of Object.values(next)) delete values[id];
  }
  return next;
}

// Estimate retained text once per immutable page, only when it goes inactive.
const costs = new WeakMap<Message[], number>();

export function trimCache(cache: MessageCache, active: string | null, order: Map<string, number>,
  maxInactive = 5, budget = 64 * 1024 * 1024): MessageCache {
  const ids = Object.keys(cache.messages).filter(id => id !== active);
  ids.sort((a, b) => (order.get(b) ?? 0) - (order.get(a) ?? 0));
  const discard = [];
  for (const id of ids) {
    const list = cache.messages[id];
    let cost = costs.get(list);
    if (cost === undefined) {
      cost = list.reduce((n, m) => n + JSON.stringify(m).length * 2, 0);
      costs.set(list, cost);
    }
    if (maxInactive > 0 && cost <= budget) {
      maxInactive--;
      budget -= cost;
    } else {
      discard.push(id);
      order.delete(id);
    }
  }
  return dropPages(cache, discard);
}
