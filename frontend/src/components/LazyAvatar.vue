<template>
  <div :class="classes" :style="styles" @click="emit('active-avatar', $event)">
    <img
      v-if="url"
      :src="url"
      :alt="alt"
      loading="lazy"
      decoding="async"
      @error="emit('onError', $event)"
    />
    <nut-icon v-else-if="icon" class="icon" :name="icon" />
    <span v-if="$slots.default" class="text"><slot /></span>
  </div>
</template>

<script lang="ts" setup>
  import { computed } from 'vue';

  // Drop-in replacement for nut-avatar for remote icons/avatars
  // (subscription/file/share list icons, the GitHub avatar on My,
  // editor chooser icons). NutUI's Avatar renders a plain eager
  // <img> with no way to pass loading/decoding through, so every
  // list icon downloaded up front even far below the fold. This
  // reproduces nut-avatar's DOM classes, inline size/background
  // styles and CSS (below) exactly -- parent :deep(.nut-avatar)
  // rules keep applying -- and only adds loading="lazy"
  // decoding="async" to the img. In-viewport images still load
  // immediately; off-screen ones wait until scrolled near.
  const props = withDefaults(
    defineProps<{
      size?: string;
      shape?: string;
      bgColor?: string;
      color?: string;
      url?: string;
      alt?: string;
      icon?: string;
    }>(),
    {
      size: '',
      shape: 'round',
      bgColor: '#eee',
      color: '#666',
      url: '',
      alt: '',
      icon: '',
    },
  );

  const emit = defineEmits<{
    'active-avatar': [event: MouseEvent];
    onError: [event: Event];
  }>();

  const SIZE_NAMES = ['large', 'normal', 'small'];

  const classes = computed(() => [
    'nut-avatar',
    `nut-avatar-${props.size || 'normal'}`,
    `nut-avatar-${props.shape || 'normal'}`,
  ]);

  const styles = computed(() => ({
    width: SIZE_NAMES.includes(props.size) ? '' : `${props.size}px`,
    height: SIZE_NAMES.includes(props.size) ? '' : `${props.size}px`,
    backgroundColor: props.bgColor,
    color: props.color,
  }));
</script>

<style lang="scss">
  // Copied from @nutui/nutui avatar/index.scss with the
  // variables-jdt values inlined (no local overrides exist), since
  // Avatar is no longer registered in plugin/nutui.ts and its
  // stylesheet is no longer bundled.
  .nut-avatar {
    background-size: 100% 100%;
    background-repeat: no-repeat;
    background-position: center center;
    display: inline-block;
    position: relative;
    flex: 0 0 auto;
    text-align: center;
    img {
      width: 100%;
      height: 100%;
    }
    .icon {
      background-size: 100% 100%;
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
    }
    .nut-icon__img {
      width: 100%;
      height: 100%;
    }
    .text {
      display: inline-block;
      width: 100%;
      height: 100%;
      text-align: center;
      overflow: hidden;
    }
  }
  .nut-avatar-large {
    width: 60px;
    height: 60px;
    line-height: 60px;
  }
  .nut-avatar-small {
    width: 32px;
    height: 32px;
    line-height: 32px;
  }
  .nut-avatar-normal {
    width: 40px;
    height: 40px;
    line-height: 40px;
  }
  .nut-avatar-round {
    border-radius: 50%;
    overflow: hidden;
  }
  .nut-avatar-square {
    border-radius: 5px;
  }
</style>
