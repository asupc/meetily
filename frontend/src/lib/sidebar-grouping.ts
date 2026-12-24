import { Store } from '@tauri-apps/plugin-store';

export type AutoGroupBy = 'off' | 'month' | 'week' | 'day';

export interface ManualGroup {
  id: string;
  name: string;
  createdAt: string;
}

export interface SidebarGroupingConfig {
  autoGroupBy: AutoGroupBy;
  manualGroups: ManualGroup[];
  /** meetingId -> manualGroupId，只记录手动归属；不在此表中的笔记才参与自动分组 */
  assignments: Record<string, string>;
}

export const DEFAULT_GROUPING_CONFIG: SidebarGroupingConfig = {
  autoGroupBy: 'off',
  manualGroups: [],
  assignments: {},
};

const STORE_FILE = 'preferences.json';
const STORE_KEY = 'sidebar_grouping';

const VALID_AUTO_GROUP_BY: AutoGroupBy[] = ['off', 'month', 'week', 'day'];

export async function loadGroupingConfig(): Promise<SidebarGroupingConfig> {
  try {
    const store = await Store.load(STORE_FILE);
    const saved = await store.get<Partial<SidebarGroupingConfig>>(STORE_KEY);
    if (!saved || typeof saved !== 'object') {
      return { ...DEFAULT_GROUPING_CONFIG };
    }

    const autoGroupBy = VALID_AUTO_GROUP_BY.includes(saved.autoGroupBy as AutoGroupBy)
      ? (saved.autoGroupBy as AutoGroupBy)
      : 'off';
    const manualGroups = Array.isArray(saved.manualGroups)
      ? saved.manualGroups
          .filter(
            (g): g is ManualGroup =>
              !!g && typeof g.id === 'string' && typeof g.name === 'string' && g.name.trim() !== ''
          )
          .map((g) => ({
            id: g.id,
            name: g.name,
            createdAt: typeof g.createdAt === 'string' ? g.createdAt : '',
          }))
      : [];
    const validGroupIds = new Set(manualGroups.map((g) => g.id));
    const assignments: Record<string, string> = {};
    if (saved.assignments && typeof saved.assignments === 'object') {
      for (const [meetingId, groupId] of Object.entries(saved.assignments)) {
        if (typeof groupId === 'string' && validGroupIds.has(groupId)) {
          assignments[meetingId] = groupId;
        }
      }
    }

    return { autoGroupBy, manualGroups, assignments };
  } catch (err) {
    console.warn('Failed to load sidebar grouping config:', err);
    return { ...DEFAULT_GROUPING_CONFIG };
  }
}

export async function saveGroupingConfig(config: SidebarGroupingConfig): Promise<void> {
  try {
    const store = await Store.load(STORE_FILE);
    await store.set(STORE_KEY, config);
    await store.save();
  } catch (err) {
    console.error('Failed to save sidebar grouping config:', err);
    throw err;
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseLocalDate(createdAt?: string): Date | null {
  if (!createdAt) return null;
  const d = new Date(createdAt);
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 周起始为周一 */
function getWeekStart(d: Date): Date {
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const offsetFromMonday = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - offsetFromMonday);
  return start;
}

function getAutoBucketInfo(
  d: Date,
  mode: Exclude<AutoGroupBy, 'off'>
): { key: string; title: string; hint: string; sortKey: string } {
  if (mode === 'month') {
    const sortKey = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
    return {
      key: `auto:month:${sortKey}`,
      title: `${d.getFullYear()}年${d.getMonth() + 1}月`,
      hint: `${d.getFullYear()}-${pad2(d.getMonth() + 1)} 月份创建`,
      sortKey,
    };
  }

  if (mode === 'week') {
    const start = getWeekStart(d);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    const sortKey = dateKey(start);
    const startLabel = `${start.getMonth() + 1}/${start.getDate()}`;
    const endLabel = `${end.getMonth() + 1}/${end.getDate()}`;
    const title =
      start.getFullYear() !== end.getFullYear()
        ? `${start.getFullYear()}/${startLabel}–${end.getFullYear()}/${endLabel}`
        : `${startLabel}–${endLabel}`;
    return {
      key: `auto:week:${sortKey}`,
      title,
      hint: `${sortKey} 至 ${dateKey(end)}（周一至周日）`,
      sortKey,
    };
  }

  const sortKey = dateKey(d);
  return {
    key: `auto:day:${sortKey}`,
    title: sortKey,
    hint: `${sortKey} 当天创建`,
    sortKey,
  };
}

export interface MeetingBucket<T extends { id: string }> {
  key: string;
  kind: 'manual' | 'auto' | 'ungrouped';
  /** manual 桶对应的分组 id */
  groupId?: string;
  title: string;
  hint?: string;
  meetings: T[];
}

export interface GroupedMeetings<T extends { id: string }> {
  /** false 表示未创建手动分组且未开启自动分组，保持原平铺展示 */
  isGrouped: boolean;
  manual: MeetingBucket<T>[];
  auto: MeetingBucket<T>[];
  ungrouped: MeetingBucket<T> | null;
}

export function buildGroupedMeetings<
  T extends { id: string; title: string; created_at?: string }
>(meetings: T[], config: SidebarGroupingConfig): GroupedMeetings<T> {
  const validGroupIds = new Set(config.manualGroups.map((g) => g.id));
  const manualMap = new Map<string, T[]>(config.manualGroups.map((g) => [g.id, []]));
  const remaining: T[] = [];

  for (const m of meetings) {
    const assignedId = config.assignments[m.id];
    if (assignedId && validGroupIds.has(assignedId)) {
      manualMap.get(assignedId)!.push(m);
    } else {
      remaining.push(m);
    }
  }

  const sortByCreatedDesc = (items: T[]) =>
    [...items].sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));

  const manual: MeetingBucket<T>[] = config.manualGroups.map((g) => ({
    key: `manual:${g.id}`,
    kind: 'manual',
    groupId: g.id,
    title: g.name,
    meetings: sortByCreatedDesc(manualMap.get(g.id) ?? []),
  }));

  const autoMap = new Map<string, MeetingBucket<T> & { sortKey: string }>();
  const leftover: T[] = [];

  for (const m of remaining) {
    if (config.autoGroupBy === 'off') {
      leftover.push(m);
      continue;
    }
    const date = parseLocalDate(m.created_at);
    if (!date) {
      leftover.push(m);
      continue;
    }
    const info = getAutoBucketInfo(date, config.autoGroupBy);
    let bucket = autoMap.get(info.key);
    if (!bucket) {
      bucket = {
        key: info.key,
        kind: 'auto',
        title: info.title,
        hint: info.hint,
        meetings: [],
        sortKey: info.sortKey,
      };
      autoMap.set(info.key, bucket);
    }
    bucket.meetings.push(m);
  }

  const auto: MeetingBucket<T>[] = Array.from(autoMap.values())
    .sort((a, b) => b.sortKey.localeCompare(a.sortKey))
    .map((bucket) => ({
      key: bucket.key,
      kind: 'auto' as const,
      title: bucket.title,
      hint: bucket.hint,
      meetings: sortByCreatedDesc(bucket.meetings),
    }));

  const isGrouped = config.manualGroups.length > 0 || config.autoGroupBy !== 'off';
  const sortedLeftover = sortByCreatedDesc(leftover);
  const ungrouped: MeetingBucket<T> | null =
    isGrouped && sortedLeftover.length > 0
      ? {
          key: 'ungrouped',
          kind: 'ungrouped',
          title: '未分组',
          hint:
            config.autoGroupBy === 'off'
              ? '未移入手动分组、暂未自动分组的笔记'
              : '未归属其他分组的笔记',
          meetings: sortedLeftover,
        }
      : null;

  return { isGrouped, manual, auto, ungrouped };
}
