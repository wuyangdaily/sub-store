import '@/assets/styles/fonts.scss';
import '@/assets/styles/global.scss';
import '@/assets/styles/overwritten_css_var.scss';
import SvgIcon from '@/components/SvgIcon.vue';
import i18n, { loadLocaleMessages } from '@/locales';
import { getInitialLocale } from '@/locales/languages';

import nutUi from '@/plugin/nutui';
import router from '@/router';
import '@/plugin/touch.js'
import FontAwesomeIcon from '@/components/FontAwesomeIcon.vue';

import 'modern-css-reset/dist/reset.min.css';
import '@/assets/styles/reduced-motion-fix.scss';
import { createPinia } from 'pinia';
import 'virtual:svg-icons-register';
import { createApp } from 'vue';

import App from './App.vue';
import { installKeyboardClickActivation } from '@/utils/keyboardClick';
import { scheduleEditorPrefetch } from '@/utils/editorPrefetch';

installKeyboardClickActivation();

async function initializeApp() {
  try {
    await loadLocaleMessages(getInitialLocale());
  } catch {
    // Locale chunk failed to load (e.g. offline): fall back to zh so the
    // UI still renders text instead of message keys.
    await loadLocaleMessages('zh').catch(() => undefined);
    i18n.global.locale.value = 'zh';
  }
  // 创建一个回调函数来处理变化
  const callback = function(mutationsList, observer) {
    for(let mutation of mutationsList) {
        if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
            if (document.body.classList.contains('nut-overflow-hidden')) {
                document.body.classList.remove('nut-overflow-hidden');
            }
        }
    }
  };

  // 创建一个观察器实例，将回调函数作为参数
  const observer = new MutationObserver(callback);

  // 开始观察`body`元素上的`class`属性的变化
  observer.observe(document.body, { attributes: true });
  const pinia = createPinia();
  const app = createApp(App);

  nutUi(app);
  app.use(router);
  app.use(pinia);
  app.use(i18n);
  app.component('font-awesome-icon', FontAwesomeIcon);
  app.component('svg-icon', SvgIcon);
  app.mount('#app');
  // Warm the editor route chunks in idle time (Save-Data/2g exempt).
  scheduleEditorPrefetch();
}

// Direct entry (no splash dynamic-import + setTimeout waterfall):
// index.html loads this module, mounting starts as soon as it evaluates.
void initializeApp();
