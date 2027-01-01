<template>
  <svg
    v-if="definition"
    v-bind="svgAttrs"
    :class="svgClass"
    :style="attrs.style"
    :viewBox="viewBox"
  >
    <title v-if="title" :id="titleId">{{ title }}</title>
    <path fill="currentColor" :d="pathData" />
  </svg>
</template>

<script lang="ts" setup>
  import { computed, useAttrs, useId } from 'vue';

  import { faIcons } from './fontAwesomeIcons';

  // Lightweight stand-in for @fortawesome/vue-fontawesome, registered
  // globally as <font-awesome-icon> in main.ts. It reproduces the
  // runtime's rendered output for the forms used in this codebase
  // (icon="fa-solid fa-plus", dynamic :icon bindings, :title, plus
  // fallthrough class/style/aria-*/role/tabindex/@click/@keydown):
  //   <svg aria-hidden="true" focusable="false" data-prefix="fas"
  //        data-icon="plus" class="svg-inline--fa fa-plus" role="img"
  //        xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512">
  //     <path fill="currentColor" d="..."/>
  //   </svg>
  // With a title, aria-hidden/focusable are replaced by
  // aria-labelledby pointing at a <title> child, as the runtime did.
  // Caller attributes override the defaults, again matching the
  // runtime's merge order (e.g. role="button" in ActionBlock).
  defineOptions({ inheritAttrs: false });

  const props = defineProps<{
    icon: string | string[] | { iconName: string };
    title?: string;
  }>();

  const attrs = useAttrs();

  const STYLE_TOKENS = new Set([
    'fa-solid',
    'fa-regular',
    'fa-brands',
    'fa-icon',
    'fas',
    'far',
    'fab',
  ]);

  const iconName = computed(() => {
    const { icon } = props;
    if (Array.isArray(icon)) return icon[icon.length - 1] ?? '';
    if (icon && typeof icon === 'object') return icon.iconName ?? '';
    const tokens = String(icon ?? '').split(/\s+/).filter(Boolean);
    const nameToken =
      tokens.find((token) => token.startsWith('fa-') && !STYLE_TOKENS.has(token)) ??
      tokens[tokens.length - 1] ??
      '';
    return nameToken.replace(/^fa-/, '');
  });

  const definition = computed(() => {
    const found = faIcons[iconName.value];
    if (!found && iconName.value) {
      console.error(
        `Could not find one or more icon(s): fa-solid fa-${iconName.value}`,
      );
    }
    return found;
  });

  const viewBox = computed(() =>
    definition.value
      ? `0 0 ${definition.value.icon[0]} ${definition.value.icon[1]}`
      : undefined,
  );

  const pathData = computed(() => {
    const data = definition.value?.icon[4];
    return Array.isArray(data) ? data.join(' ') : data;
  });

  // Stable per-instance id for the <title>/aria-labelledby pair.
  const titleId = `svg-inline--fa-title-${useId()}`;

  const svgClass = computed(() => [
    'svg-inline--fa',
    `fa-${iconName.value}`,
    attrs.class,
  ]);

  const svgAttrs = computed<Record<string, unknown>>(() => {
    const { class: _class, style: _style, ...rest } = attrs;
    return {
      ...(props.title
        ? { 'aria-labelledby': titleId }
        : { 'aria-hidden': 'true', focusable: 'false' }),
      'data-prefix': 'fas',
      'data-icon': iconName.value,
      role: 'img',
      xmlns: 'http://www.w3.org/2000/svg',
      ...rest,
    };
  });
</script>


<style>
  /* The subset of the CSS @fortawesome/fontawesome-svg-core injected
     at runtime that these icons rely on (base sizing/alignment and
     the fa-lg size class used in two places), copied verbatim so
     icons keep their exact size and baseline. */
  svg:not(:root).svg-inline--fa,
  svg:not(:host).svg-inline--fa {
    overflow: visible;
    box-sizing: content-box;
  }

  .svg-inline--fa {
    display: var(--fa-display, inline-block);
    height: 1em;
    overflow: visible;
    vertical-align: -0.125em;
  }

  .svg-inline--fa.fa-lg {
    vertical-align: -0.2em;
  }

  .fa-lg {
    font-size: 1.25em;
    line-height: 0.05em;
    vertical-align: -0.075em;
  }
</style>
