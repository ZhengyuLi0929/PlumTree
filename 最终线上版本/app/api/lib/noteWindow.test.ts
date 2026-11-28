// 约会时间段（周六/周日×四档）解析、见面前后 30 分钟小纸条窗口、双方时间交集的单元测试
import { describe, expect, it } from "vitest";
import { slotHours, slotDow, meetingNoteWindowOpen } from "./webMember";
import { timeSlotsFor, ALL_TIMES, specificTimeValid } from "./invites";

/** 造一个「CST 时间 = 指定周日历日的 hh:mm」的 Date（CST = UTC+8） */
function cst(day: string, hh: number, mm = 0) {
  return new Date(`${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+08:00`);
}

const SAT = "2026-10-17"; // 周六
const SUN = "2026-10-18"; // 周日
const MON = "2026-10-19"; // 周一

describe("slotHours / slotDow", () => {
  it("解析八档新标签的小时", () => {
    expect(slotHours("周六上午（9-11）")).toEqual([9, 11]);
    expect(slotHours("周日午饭时间（11-15）")).toEqual([11, 15]);
    expect(slotHours("周六下午（15-17）")).toEqual([15, 17]);
    expect(slotHours("周日晚饭时间（17以后）")).toEqual([17, 24]);
  });
  it("解析标签里的周六/周日", () => {
    expect(slotDow("周六上午（9-11）")).toBe(6);
    expect(slotDow("周日晚饭时间（17以后）")).toBe(0);
    expect(slotDow("上午（9-11）")).toBeNull(); // 旧标签没写哪天
  });
  it("解析不了的标签/空值 → null", () => {
    expect(slotHours("周六晚上")).toBeNull();
    expect(slotHours(null)).toBeNull();
    expect(slotHours(undefined)).toBeNull();
    expect(slotDow(null)).toBeNull();
  });
});

describe("meetingNoteWindowOpen（见面时间段前后 30 分钟）", () => {
  const satLunch = { state: "dating", dateTimeSlot: "周六午饭时间（11-15）" };
  it("窗口内（10:30–15:30）开放", () => {
    expect(meetingNoteWindowOpen(satLunch, cst(SAT, 10, 30))).toBe(true);
    expect(meetingNoteWindowOpen(satLunch, cst(SAT, 12))).toBe(true);
    expect(meetingNoteWindowOpen(satLunch, cst(SAT, 15, 30))).toBe(true);
  });
  it("窗口外不开放", () => {
    expect(meetingNoteWindowOpen(satLunch, cst(SAT, 10, 29))).toBe(false);
    expect(meetingNoteWindowOpen(satLunch, cst(SAT, 15, 31))).toBe(false);
  });
  it("约的是周六 → 周日同一小时段不开放", () => {
    expect(meetingNoteWindowOpen(satLunch, cst(SUN, 12))).toBe(false);
    const sunLunch = { state: "dating", dateTimeSlot: "周日午饭时间（11-15）" };
    expect(meetingNoteWindowOpen(sunLunch, cst(SUN, 12))).toBe(true);
    expect(meetingNoteWindowOpen(sunLunch, cst(SAT, 12))).toBe(false);
  });
  it("只在周末开放", () => {
    expect(meetingNoteWindowOpen(satLunch, cst(MON, 12))).toBe(false);
  });
  it("未敲定见面（非 dating / 无时间段）不开放", () => {
    expect(meetingNoteWindowOpen({ state: "confirmed", dateTimeSlot: "周六午饭时间（11-15）" }, cst(SAT, 12))).toBe(false);
    expect(meetingNoteWindowOpen({ state: "dating", dateTimeSlot: null }, cst(SAT, 12))).toBe(false);
  });
  it("旧标签（没写哪天）：周末两天都开放", () => {
    const legacy = { state: "dating", dateTimeSlot: "晚饭时间（17以后）" };
    expect(meetingNoteWindowOpen(legacy, cst(SAT, 16, 30))).toBe(true);
    expect(meetingNoteWindowOpen(legacy, cst(SUN, 23, 59))).toBe(true);
    expect(meetingNoteWindowOpen(legacy, cst(SAT, 16, 29))).toBe(false);
  });
});

describe("meetingNoteWindowOpen（有具体时间：前后各 30 分钟，共 1 小时）", () => {
  const dinner1830 = { state: "dating", dateTimeSlot: "周六晚饭时间（17以后）", dateTimeSpecific: "18:30" };
  it("18:30 的约会：18:00–19:00 这一小时开放", () => {
    expect(meetingNoteWindowOpen(dinner1830, cst(SAT, 18, 0))).toBe(true);
    expect(meetingNoteWindowOpen(dinner1830, cst(SAT, 18, 30))).toBe(true);
    expect(meetingNoteWindowOpen(dinner1830, cst(SAT, 19, 0))).toBe(true);
  });
  it("窗口外一分钟都不开放", () => {
    expect(meetingNoteWindowOpen(dinner1830, cst(SAT, 17, 59))).toBe(false);
    expect(meetingNoteWindowOpen(dinner1830, cst(SAT, 19, 1))).toBe(false);
  });
  it("仍受星期约束：约的周六，周日同一时刻不开放", () => {
    expect(meetingNoteWindowOpen(dinner1830, cst(SUN, 18, 30))).toBe(false);
  });
  it("旧标签（没写哪天）+ 具体时间：周末两天的该小时都开放", () => {
    const legacy = { state: "dating", dateTimeSlot: "晚饭时间（17以后）", dateTimeSpecific: "18:30" };
    expect(meetingNoteWindowOpen(legacy, cst(SAT, 18, 45))).toBe(true);
    expect(meetingNoteWindowOpen(legacy, cst(SUN, 18, 0))).toBe(true);
    expect(meetingNoteWindowOpen(legacy, cst(MON, 18, 30))).toBe(false);
  });
  it("没有具体时间：退回「时段起止 ±30 分钟」的旧逻辑", () => {
    const noSpecific = { state: "dating", dateTimeSlot: "周六晚饭时间（17以后）", dateTimeSpecific: null };
    expect(meetingNoteWindowOpen(noSpecific, cst(SAT, 16, 30))).toBe(true);
    expect(meetingNoteWindowOpen(noSpecific, cst(SAT, 23, 30))).toBe(true);
    expect(meetingNoteWindowOpen(noSpecific, cst(SAT, 16, 29))).toBe(false);
  });
});

describe("specificTimeValid（邀请里的具体时间校验）", () => {
  it("必须是整点/半点的 HH:MM", () => {
    expect(specificTimeValid("周六晚饭时间（17以后）", "18:30")).toBe(true);
    expect(specificTimeValid("周六晚饭时间（17以后）", "18:15")).toBe(false);
    expect(specificTimeValid("周六晚饭时间（17以后）", "25:00")).toBe(false);
    expect(specificTimeValid("周六晚饭时间（17以后）", "abc")).toBe(false);
  });
  it("必须落在所选时段的小时范围内", () => {
    expect(specificTimeValid("周六上午（9-11）", "09:00")).toBe(true);
    expect(specificTimeValid("周六上午（9-11）", "10:30")).toBe(true);
    expect(specificTimeValid("周六上午（9-11）", "11:00")).toBe(false); // 11 点已属于下一档
    expect(specificTimeValid("周六晚饭时间（17以后）", "16:30")).toBe(false);
    expect(specificTimeValid("周日晚饭时间（17以后）", "23:30")).toBe(true);
  });
  it("解析不出的旧时段标签不强限", () => {
    expect(specificTimeValid("晚上", "20:00")).toBe(true);
  });
});

describe("timeSlotsFor（八档交集）", () => {
  it("八个选项", () => {
    expect(ALL_TIMES).toHaveLength(8);
  });
  it("交集优先", () => {
    const r = timeSlotsFor(
      { times: ["周六上午（9-11）", "周日午饭时间（11-15）"] },
      { times: ["周日午饭时间（11-15）", "周日下午（15-17）"] },
    );
    expect(r).toEqual({ slots: ["周日午饭时间（11-15）"], noOverlap: false });
  });
  it("同名不同时段不算交集（周六上午 ≠ 周日上午）", () => {
    const r = timeSlotsFor({ times: ["周六上午（9-11）"] }, { times: ["周日上午（9-11）"] });
    expect(r.noOverlap).toBe(true);
    expect(r.slots).toHaveLength(8);
  });
  it("一方没填 → 全量", () => {
    expect(timeSlotsFor({ times: [] }, { times: ["周六上午（9-11）"] }).slots).toHaveLength(8);
  });
});
