import { getIntlLocale, translateText } from '../i18n/index.ts';

export function getLocalDayKey(input?: string | Date | null): string | null {
  if (!input) return null;
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatChatDateLabel(dayKey: string): string {
  const now = new Date();
  const todayKey = getLocalDayKey(now);
  if (dayKey === todayKey) return translateText('Hoje');

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey === getLocalDayKey(yesterday)) return translateText('Ontem');

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!match) return dayKey;
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return parsed.toLocaleDateString(getIntlLocale(), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export interface ChatDayGroup<T> {
  dayKey: string;
  label: string | null;
  items: T[];
}

export function groupMessagesByDay<T>(
  items: T[],
  getDate: (item: T) => string | Date | null | undefined,
): ChatDayGroup<T>[] {
  const groups: ChatDayGroup<T>[] = [];
  for (const item of items) {
    const rawKey = getLocalDayKey(getDate(item));
    const dayKey = rawKey || 'unknown';
    const current = groups[groups.length - 1];
    if (current && current.dayKey === dayKey) {
      current.items.push(item);
    } else {
      groups.push({
        dayKey,
        label: rawKey ? formatChatDateLabel(rawKey) : null,
        items: [item],
      });
    }
  }
  return groups;
}
