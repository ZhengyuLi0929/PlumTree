// 兼容出口：既有页面可继续从 _shared 引入；具体实现按功能放在 components/。
export { asNumberRecord } from "./components/types";
export type { DatePrefs, MeData, Photo } from "./components/types";
export { Shell } from "./components/Shell";
export { Login } from "./components/Login";
export {
  ArtText,
  fmtMsgTime,
  PaperPlane,
  specificTimeOptions,
  TimeWheel,
  Toast,
} from "./components/ui";
export { PhotoWall } from "./components/PhotoWall";
export { ProfileCard } from "./components/ProfileCard";
export { ChangePasswordCard } from "./components/ChangePasswordCard";
export { DatePrefsCard } from "./components/DatePrefsCard";
export { MateNeedsCard } from "./components/MateNeedsCard";
