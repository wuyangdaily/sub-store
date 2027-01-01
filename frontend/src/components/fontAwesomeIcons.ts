import {
  faAnglesRight,
  faArrowLeft,
  faArrowRotateRight,
  faArrowUpRightFromSquare,
  faArrowsRotate,
  faBan,
  faBars,
  faCheck,
  faCircleQuestion,
  faCircleXmark,
  faClone,
  faCloudArrowDown,
  faCloudArrowUp,
  faCodeMerge,
  faDesktop,
  faEye,
  faEyeSlash,
  faFileExport,
  faFileImport,
  faFloppyDisk,
  faGrip,
  faLanguage,
  faLink,
  faList,
  faListCheck,
  faLocationArrow,
  faMagnifyingGlass,
  faMaximize,
  faMinimize,
  faMobileScreenButton,
  faPaste,
  faPenNib,
  faPenToSquare,
  faPlus,
  faReply,
  faRightFromBracket,
  faShareNodes,
  faSliders,
  faTableColumns,
  faTags,
  faToggleOff,
  faToggleOn,
  faTrashCan,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';

// Only the icon definitions (viewBox + path data) are bundled. The
// FontAwesome SVG runtime (@fortawesome/fontawesome-svg-core) and its
// Vue wrapper (@fortawesome/vue-fontawesome) were dropped: together
// they cost ~18KB gzip on the first screen for what is, for the 43
// solid icons used here, a static <svg><path/></svg> render. The
// lightweight renderer lives in FontAwesomeIcon.vue and reproduces
// the runtime's output (classes, aria attributes, sizing CSS) so the
// ~134 <font-awesome-icon> usages render identically.
//
// Keep this list in sync with the icon names used in templates;
// tests/font-awesome-icon.spec.ts scans the sources and fails on a
// name that is used but not registered here (or registered unused).

export interface FaIconDefinition {
  iconName: string;
  // [width, height, ligatures, unicode, pathData]
  icon: [number, number, unknown, unknown, string | string[]];
}

const definitions = [
  faAnglesRight,
  faArrowLeft,
  faArrowRotateRight,
  faArrowUpRightFromSquare,
  faArrowsRotate,
  faBan,
  faBars,
  faCheck,
  faCircleQuestion,
  faCircleXmark,
  faClone,
  faCloudArrowDown,
  faCloudArrowUp,
  faCodeMerge,
  faDesktop,
  faEye,
  faEyeSlash,
  faFileExport,
  faFileImport,
  faFloppyDisk,
  faGrip,
  faLanguage,
  faLink,
  faList,
  faListCheck,
  faLocationArrow,
  faMagnifyingGlass,
  faMaximize,
  faMinimize,
  faMobileScreenButton,
  faPaste,
  faPenNib,
  faPenToSquare,
  faPlus,
  faReply,
  faRightFromBracket,
  faShareNodes,
  faSliders,
  faTableColumns,
  faTags,
  faToggleOff,
  faToggleOn,
  faTrashCan,
  faXmark,
] as unknown as FaIconDefinition[];

export const faIcons: Record<string, FaIconDefinition> = Object.fromEntries(
  definitions.map((definition) => [definition.iconName, definition]),
);
