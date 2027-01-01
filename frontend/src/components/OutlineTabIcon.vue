<template>
  <!-- Outline stroke icons matching the nut-ui tab icons' weight/optical
       size; FA solid glyphs looked bigger/heavier beside them. Rendered
       at 25px (nut icons are 22px) because these glyphs read slightly
       smaller optically; negative margins keep the 22px layout box so
       tab bar / sidebar height does not change. -->
  <svg
    class="outline-tab-icon"
    viewBox="0 0 24 24"
    width="25"
    height="25"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="name === 'share'">
      <circle cx="6" cy="12" r="2.7" />
      <circle cx="17.5" cy="5.5" r="2.7" />
      <circle cx="17.5" cy="18.5" r="2.7" />
      <path d="M8.4 10.7 15.1 6.9" />
      <path d="M8.4 13.3 15.1 17.1" />
    </template>
    <template v-else>
      <rect x="3.5" y="4" width="17" height="4.6" rx="1" />
      <path d="M5.6 8.6v9.2a1.7 1.7 0 0 0 1.7 1.7h9.4a1.7 1.7 0 0 0 1.7-1.7V8.6" />
      <path d="M10 12.8h4" />
    </template>
  </svg>
</template>

<script lang="ts" setup>
  defineProps<{ name: 'share' | 'archive' }>();
</script>

<style lang="scss" scoped>
  .outline-tab-icon {
    display: block;
    flex: none;
    margin: -1.5px;
  }
</style>
