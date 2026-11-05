// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）

export function asNumberRecord(raw: Record<string, number> | undefined) {
  const out: Record<number, number> = {};
  for (const [key, value] of Object.entries(raw ?? {}))
    out[Number(key)] = value;
  return out;
}

export type Photo = { id: number; url: string };

export type DatePrefs = {
  participate: boolean;
  weekKey?: string;
  locations: string[];
  activities: string[];
  times: string[];
  customLocation?: string;
  customActivity?: string;
};

export type MeData = {
  profile: {
    name: string;
    wechat: string;
    phone: string;
    gender: string;
    birthYear: number;
    city: string;
    gradClass: string;
    mbti: string | null;
    height: number | null;
    job: string | null;
    prefMinHeight: number | null;
    prefBirthFrom: number | null;
    prefBirthTo: number | null;
    acceptDistance: string | null;
    intro: string | null;
    expectation: string | null;
    value: string | null;
    datePrefs: string | null;
    participate: boolean;
  };
  quiz: {
    typeCode: string;
    gender: string;
    answers: Record<string, number>;
    rankings: Record<string, string[]>;
    timings: Record<string, number>;
  } | null;
  photos: Photo[];
  /** 和丘比特聊天沉淀下来的事实：preferences = 择偶需求（含本人确认过的 summary），feedback = 见面/回访记录 */
  chatFacts?: { preferences?: Record<string, unknown>; feedback?: string[] };
};
