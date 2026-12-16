export function mergeUniqueByKey<T>(
  existing: readonly T[],
  incoming: readonly T[],
  getKey: (item: T) => string | number
): T[] {
  const seen = new Set<string | number>();
  const result: T[] = [];

  for (const item of existing) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }

  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }

  return result;
}

/**
 * Runs an async form submission without letting rejections escape as
 * unhandled promise rejections when mutation `onError` already handles feedback.
 */
export async function submitSafely(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch {
    return false;
  }
}

export interface HistorySearchPlan {
  nextSearch: string;
  nextOffset: number;
  shouldResetEntries: boolean;
  shouldRefetch: boolean;
}

/**
 * Decides how a Watch History search submission updates local pagination state
 * so re-submitting the active filter at offset 0 does not blank visible rows.
 */
export function planHistorySearchSubmit(
  activeSearch: string,
  currentOffset: number,
  rawInput: string
): HistorySearchPlan {
  const nextSearch = rawInput.trim();
  const isUnchangedAtFirstPage = nextSearch === activeSearch && currentOffset === 0;
  const searchChanged = nextSearch !== activeSearch;

  return {
    nextSearch,
    nextOffset: 0,
    shouldResetEntries: searchChanged,
    shouldRefetch: isUnchangedAtFirstPage,
  };
}

/**
 * Filters a deleted item out of an accumulated paginated list and reports whether
 * pagination must reset to offset 0 to avoid shifted-page boundary drift.
 */
export function applyPaginatedDeletion<T>(
  currentItems: readonly T[],
  currentTotalCount: number,
  currentOffset: number,
  removedKey: string | number,
  getKey: (item: T) => string | number
): {
  items: T[];
  totalCount: number;
  nextOffsetState: number;
  resetCachedPages: boolean;
} {
  return {
    items: currentItems.filter((item) => getKey(item) !== removedKey),
    totalCount: Math.max(0, currentTotalCount - 1),
    nextOffsetState: 0,
    resetCachedPages: currentOffset > 0,
  };
}

/**
 * Reconciles an incoming paginated page with accumulated items so mutations or
 * external refetches at offset > 0 never merge shifted pages into stale page 0 data.
 */
export function reconcilePaginatedPage<T>(
  currentItems: readonly T[],
  incomingItems: readonly T[],
  offset: number,
  isAppendRequest: boolean,
  getKey: (item: T) => string | number
): {
  items: T[];
  shouldResetToFirstPage: boolean;
} {
  if (offset === 0) {
    return {
      items: mergeUniqueByKey([], incomingItems, getKey),
      shouldResetToFirstPage: false,
    };
  }

  if (!isAppendRequest) {
    return {
      items: [...currentItems],
      shouldResetToFirstPage: true,
    };
  }

  return {
    items: mergeUniqueByKey(currentItems, incomingItems, getKey),
    shouldResetToFirstPage: false,
  };
}

/**
 * Computes clean unfiltered queue state when opening a report directly from the
 * Moderator Overview activity feed so no hidden filters remain active.
 */
export function buildOverviewReportOpenState(reportPublicId: string) {
  return {
    activeTab: "moderation" as const,
    selectedReportId: reportPublicId,
    statusFilter: "all" as const,
    categoryFilter: "all" as const,
    searchInput: "",
    debouncedSearch: "",
  };
}
