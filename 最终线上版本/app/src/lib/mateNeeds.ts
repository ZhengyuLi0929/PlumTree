/** 把丘比特整理的结构化择偶需求渲染成可读文本；本人保存过的 summary 优先。 */
export function prefsToText(pref: Record<string, unknown> | undefined): string {
  if (!pref) return "";
  if (typeof pref.summary === "string" && pref.summary.trim()) return pref.summary.trim();
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  const parts: string[] = [];
  const ageMin = typeof pref.ageMin === "number" ? pref.ageMin : null;
  const ageMax = typeof pref.ageMax === "number" ? pref.ageMax : null;
  if (ageMin !== null || ageMax !== null) parts.push(`希望对方年龄 ${ageMin ?? "不限"}–${ageMax ?? "不限"}`);
  if (typeof pref.heightMin === "number") parts.push(`身高 ≥${pref.heightMin}cm`);
  if (arr(pref.regions).length) parts.push(`希望对方在：${arr(pref.regions).join("、")}`);
  if (arr(pref.personality).length) parts.push(`喜欢的特质：${arr(pref.personality).join("、")}`);
  if (arr(pref.dealbreakers).length) parts.push(`不接受：${arr(pref.dealbreakers).join("、")}`);
  if (typeof pref.longTermGoal === "string" && pref.longTermGoal.trim()) parts.push(pref.longTermGoal.trim());
  if (typeof pref.notes === "string" && pref.notes.trim()) parts.push(pref.notes.trim());
  return parts.join("；");
}
