import { onActivated } from 'vue';

// Tab pages are kept alive (see layout/AppLayout.vue), so returning
// to a tab no longer remounts it and onMounted does not re-run.
// Register the refresh that onMounted used to do on every visit
// here instead: it runs on each re-activation, but not on the
// first activation right after mount (onMounted already ran).
export function useTabReactivated(callback: () => void) {
  let firstActivation = true;
  onActivated(() => {
    if (firstActivation) {
      firstActivation = false;
      return;
    }
    callback();
  });
}
