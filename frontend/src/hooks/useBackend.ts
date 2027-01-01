import surge from '@/assets/icons/surge.webp';
import clash from '@/assets/icons/clash.webp';
import quanx from '@/assets/icons/quanx.webp';
import loon from '@/assets/icons/loon.webp';
import stash from '@/assets/icons/stash.webp';
import egern from '@/assets/icons/egern.webp';
import node from '@/assets/icons/node.svg?url';
import logo from '@/assets/icons/logo.webp';

import { useGlobalStore } from '@/store/global';
import { storeToRefs } from 'pinia';
import { computed } from 'vue';

export const useBackend = () => {
  const globalStore = useGlobalStore();
  const { env } = storeToRefs(globalStore);

  const isEnvReady = computed(() => !!env.value.backend);
  const icon = computed(() => {
    switch (env.value.backend) {
      case 'Surge':
        return surge;
      case 'Egern':
        return egern;
      case 'Clash':
        return clash;
      case 'QX':
        return quanx;
      case 'Loon':
        return loon;
      case 'Stash':
        return stash;
      case 'Node':
        return node;
      default:
        return logo;
    }
  });

  return {
    icon,
    env,
    isEnvReady,
  };
};
