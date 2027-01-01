interface ArchiveStoreState {
  entries: ArchiveEntry[];
  // True once a fetch has succeeded (init preload counts), so the
  // archive tab renders instantly on first switch like files/shares.
  loaded: boolean;
  fetchResult: boolean;
}

interface ArchiveEntry {
  id: string;
  archivedAt?: number;
  itemType: ArchiveItemType;
  shareType?: 'sub' | 'col' | 'file';
  name?: string;
  displayName?: string | null;
  remark?: string | null;
  tag?: string[];
  snapshot?: any;
}
