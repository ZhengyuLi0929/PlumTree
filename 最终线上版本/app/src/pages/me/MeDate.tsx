// 本周约会倾向：只放和本周约会安排直接相关的卡片（/me/date）
// 资料卡片预览 / 照片 / 资料编辑 / 我的择偶需求 在「我的资料」（/me/profile）
import { DatePrefsCard } from "./_shared";
import { BetaOnly, useMe } from "./ctx";

export default function MeDate() {
  const { data, preview } = useMe();
  const p = data.profile;
  return (
    <BetaOnly>
      <DatePrefsCard raw={p.datePrefs} participate={p.participate === true} preview={preview} />
    </BetaOnly>
  );
}
