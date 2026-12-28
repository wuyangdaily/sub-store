export type DownloadTarget =
  | 'mihomo'
  | 'stash'
  | 'surge'
  | 'surge-mac'
  | 'surfboard'
  | 'loon'
  | 'egern'
  | 'shadowrocket'
  | 'qx'
  | 'sing-box'
  | 'v2ray'
  | 'uri'
  | 'json';

export type SubscriptionTargetOption<T extends string = string> = {
  value: T;
  label: string;
};

export const DOWNLOAD_TARGET_OPTIONS: SubscriptionTargetOption<DownloadTarget>[] = [
  { value: 'mihomo', label: 'Mihomo' },
  { value: 'stash', label: 'Stash' },
  { value: 'surge', label: 'Surge' },
  { value: 'surge-mac', label: 'Surge Mac' },
  { value: 'loon', label: 'Loon' },
  { value: 'qx', label: 'Quantumult X' },
  { value: 'shadowrocket', label: 'Shadowrocket' },
  { value: 'surfboard', label: 'Surfboard' },
  { value: 'egern', label: 'Egern' },
  { value: 'sing-box', label: 'sing-box' },
  { value: 'v2ray', label: 'V2Ray' },
  { value: 'uri', label: 'URI' },
  { value: 'json', label: 'JSON' },
];

export const getTargetLabel = (value?: string) => {
  return DOWNLOAD_TARGET_OPTIONS.find((option) => option.value === value)?.label || value || 'Mihomo';
};
