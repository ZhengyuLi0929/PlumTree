// 全覆盖回归：认证/报名/测验/照片/约会倾向/后台/统计/纯函数库。
// 直接打 app.fetch（不占端口），数据写本地 docker MySQL，跑完自清理。
// 运行：npm run db:up && npm run test:all
import fs from "node:fs";

// 强制 dev 通道（不碰真实短信与真实 LLM——LLM 走占位回复和 mock 抽取，确定性测试）
for (const key of ["TENCENT_SECRET_ID","TENCENT_SECRET_KEY","TENCENT_SMS_SDK_APP_ID","TENCENT_SMS_SIGN_NAME","TENCENT_SMS_TEMPLATE_ID","ALIYUN_ACCESS_KEY_ID","ALIYUN_ACCESS_KEY_SECRET","SMS_SIGN_NAME","SMS_OTP_TEMPLATE","LLM_API_KEY","LLM_BASE_URL"]) {
  process.env[key] = "";
}

const P = "ZZ测试"; // 所有测试数据统一前缀
const PH = { A: "13897000001", B: "13897000002", C: "13897000003", NOCRED: "13897000004", MOVE1: "13897000005", MOVE2: "13897000006", CLAIM: "13897000007", X: "13897000999" };
const SIDS = ["zzt-alpha-sess", "zzt-b", "zzt-c", "zzt-nocred", "zzt-move", "zzt-dup-1", "zzt-dup-2", "zzt-quiz", "zzt-enroll-ok", "zzt-enroll-bad", "zzt-x", "zzt-claim", "zzt-claim-retest"];
const PW_A = "testaa11";

let passed = 0;
let failed = 0;
const failures: string[] = [];
function assert(name: string, cond: boolean, extra?: string) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; failures.push(name); console.error(`  ✗ ${name}${extra ? " —— " + extra : ""}`); }
}

async function main() {
  const { default: app } = await import("../api/boot");
  const { ensureTable, getDb, hasDatabase } = await import("../api/queries/connection");
  const schema = await import("../db/schema");
  const enrollLib = await import("../api/lib/enroll");
  const credLib = await import("../api/lib/credentials");
  const { eq, or, like, inArray } = await import("drizzle-orm");

  if (!hasDatabase()) { console.error("需要 DATABASE_URL"); process.exit(1); }

  type Res = { ok: boolean; code: string; message: string; data: any; headers?: Headers };
  let stagingTestCookie = "";
  const QUERIES = new Set(["memberMe", "roster", "adminMe", "visitStats", "stats", "statsV2", "statsV3", "poolList", "airdropQueue", "merchantsList", "redemptionsList", "export", "exportOps", "ping", "memberMatchInfo", "memberBotHistory", "dsGetPrompt", "dsGetTunables", "dsMatchStatus", "dsMatchResult", "dsMatchWeeks", "airdropPreview", "userDetail", "memberDateOptions", "memberInvites", "adminMessages", "adminMessageUsers"]);
  async function call(proc: string, input?: unknown, cookie?: string, auth?: string, extraHeaders: Record<string, string> = {}): Promise<Res> {
    const isQuery = QUERIES.has(proc);
    const url = `http://test.local/api/trpc/responses.${proc}${isQuery && input !== undefined ? `?input=${encodeURIComponent(JSON.stringify({ json: input }))}` : ""}`;
    const res = await app.fetch(new Request(url, {
      method: isQuery ? "GET" : "POST",
      headers: { "content-type": "application/json", ...((cookie || stagingTestCookie) ? { cookie: [cookie, stagingTestCookie].filter(Boolean).join("; ") } : {}), ...(auth ? { authorization: auth } : {}), ...extraHeaders },
      body: isQuery ? undefined : JSON.stringify({ json: input ?? {} }),
    }));
    const body = (await res.json()) as any;
    if (body.error) return { ok: false, code: body.error.json?.data?.code ?? "", message: body.error.json?.message ?? "", data: null };
    return { ok: true, code: "", message: "", data: body.result?.data?.json, headers: res.headers };
  }
  async function getCookie(proc: string, input: unknown): Promise<string> {
    const r = await call(proc, input);
    const setCookie = r.headers?.get("set-cookie") ?? "";
    return setCookie.split(";")[0];
  }

  await ensureTable();
  const db = getDb();

  async function cleanup() {
    await db.delete(schema.photos).where(like(schema.photos.file, "zzt%"));
    const profs = await db.select().from(schema.profiles).where(like(schema.profiles.name, `${P}%`));
    for (const pr of profs) {
      await db.delete(schema.matchPool).where(eq(schema.matchPool.profileId, pr.id));
      await db.delete(schema.photos).where(eq(schema.photos.profileId, pr.id));
      await db.delete(schema.webMessages).where(eq(schema.webMessages.fromProfileId, pr.id));
      await db.delete(schema.webMessages).where(eq(schema.webMessages.toProfileId, pr.id));
      await db.delete(schema.matches).where(or(eq(schema.matches.manProfileId, pr.id), eq(schema.matches.womanProfileId, pr.id)));
    }
    await db.delete(schema.profiles).where(or(like(schema.profiles.name, `${P}%`), inArray(schema.profiles.sessionId, SIDS)));
    await db.delete(schema.responsesV3).where(inArray(schema.responsesV3.sessionId, SIDS));
    await db.delete(schema.memberCredentials).where(like(schema.memberCredentials.phone, "13897000%"));
    await db.delete(schema.otpCodes).where(like(schema.otpCodes.phone, "13897000%"));
    await db.delete(schema.matchPairs).where(like(schema.matchPairs.note, `${P}%`));
    await db.delete(schema.merchants).where(like(schema.merchants.name, `${P}%`));
  }
  await cleanup();

  try {
    // ============ A. 密码登录与会员 ============
    console.log("A. 密码登录与会员");
    await db.insert(schema.profiles).values([
      { sessionId: "zzt-alpha-sess", name: `${P}甲`, wechat: "zzt_wx_a", phone: PH.A, gender: "男", birthYear: 1997, city: "北京", gradClass: "2016届1班", intro: "会员测试用自我介绍，三十个字三十个字三十个字三十个字。", consentAt: new Date() },
      { sessionId: "zzt-nocred", name: `${P}无密码`, wechat: "zzt_wx_nc", phone: PH.NOCRED, gender: "女", birthYear: 1998, city: "北京", gradClass: "2016届2班", intro: "会员测试用自我介绍，三十个字三十个字三十个字三十个字。", consentAt: new Date() },
    ]);
    await credLib.setPassword(PH.A, PW_A);

    assert("A1 手机号格式错 → BAD_REQUEST", !(await call("memberLoginPassword", { name: `${P}甲`, phone: "123", password: PW_A })).ok);
    assert("A2 手机号未报名 → NOT_FOUND", (await call("memberLoginPassword", { name: `${P}甲`, phone: PH.X, password: PW_A })).code === "NOT_FOUND");
    assert("A3 姓名对不上 → NOT_FOUND", (await call("memberLoginPassword", { name: "不是甲", phone: PH.A, password: PW_A })).code === "NOT_FOUND");
    const noCred = await call("memberLoginPassword", { name: `${P}无密码`, phone: PH.NOCRED, password: PW_A });
    assert("A4 未发初始密码 → PRECONDITION_FAILED", noCred.code === "PRECONDITION_FAILED", noCred.message);
    assert("A5 密码错误 → UNAUTHORIZED", (await call("memberLoginPassword", { name: `${P}甲`, phone: PH.A, password: "wrongp88" })).code === "UNAUTHORIZED");
    const loginA = await call("memberLoginPassword", { name: `${P}甲`, phone: PH.A, password: PW_A });
    assert("A6 正确登录 → ok", loginA.ok && loginA.data.ok === true);
    const cookieA = loginA.headers?.get("set-cookie")?.split(";")[0] ?? "";
    assert("A7 签发 member_session cookie", cookieA.startsWith("member_session="));
    assert("A8 无 cookie 访问 memberMe → UNAUTHORIZED", (await call("memberMe", undefined, undefined, "POST")).code === "UNAUTHORIZED");
    const meA = await call("memberMe", undefined, cookieA, "POST");
    assert("A9 带 cookie memberMe → 返回档案", meA.ok && meA.data.profile.name === `${P}甲`);

    assert("A10 旧密码错误 → 拒改密", !(await call("memberChangePassword", { oldPassword: "wrongp88", newPassword: "newpass99" }, cookieA)).ok);
    assert("A11 弱密码（纯数字）→ 拒", (await call("memberChangePassword", { oldPassword: PW_A, newPassword: "12345678" }, cookieA)).code === "BAD_REQUEST");
    assert("A12 正常改密 → ok", (await call("memberChangePassword", { oldPassword: PW_A, newPassword: "newpass99" }, cookieA)).ok);
    assert("A13 改密后新密码可登录", (await call("memberLoginPassword", { name: `${P}甲`, phone: PH.A, password: "newpass99" })).ok);

    // 改手机号 → 凭证随迁
    await db.insert(schema.profiles).values({ sessionId: "zzt-move", name: `${P}迁移`, wechat: "zzt_wx_mv", phone: PH.MOVE1, gender: "女", birthYear: 1998, city: "北京", gradClass: "2016届2班", intro: "会员测试用自我介绍，三十个字三十个字三十个字三十个字。", consentAt: new Date() });
    await credLib.setPassword(PH.MOVE1, PW_A);
    const cookieMv = await getCookie("memberLoginPassword", { name: `${P}迁移`, phone: PH.MOVE1, password: PW_A });
    const updPhone = await call("memberUpdate", { phone: PH.MOVE2 }, cookieMv);
    assert("A14 memberUpdate 改手机号 → ok", updPhone.ok);
    assert("A15 新手机号可登录（凭证随迁）", (await call("memberLoginPassword", { name: `${P}迁移`, phone: PH.MOVE2, password: PW_A })).ok);
    assert("A16 旧手机号不再有凭证", (await credLib.verifyPassword(PH.MOVE1, PW_A)) === null);

    assert("A17 未登录 memberUpdate → UNAUTHORIZED", (await call("memberUpdate", { city: "上海" })).code === "UNAUTHORIZED");
    assert("A18 出生年范围颠倒 → BAD_REQUEST", !(await call("memberUpdate", { prefBirthFrom: 2000, prefBirthTo: 1994 }, cookieA)).ok);
    assert("A19 改城市生效", (await call("memberUpdate", { city: "上海" }, cookieA)).ok);

    await db.insert(schema.profiles).values({ sessionId: "zzt-claim", name: `${P}认领`, wechat: "zzt_claim_wx", phone: "", gender: "女", birthYear: 1998, city: "香港", gradClass: "2016届2班", intro: "待认领档案的完整自我介绍，注册时必须原样保留而不是重新创建空白账号。", consentAt: new Date() });
    await db.insert(schema.responsesV3).values({ sessionId: "zzt-claim", typeCode: "FSRH", gender: "女", answers: JSON.stringify({ "2": 5 }), rankings: JSON.stringify({}), timings: JSON.stringify({ "2": 3000 }) });
    const claimRegister = await call("memberRegisterPassword", { name: `${P}认领`, phone: PH.CLAIM, password: PW_A, passwordAgain: PW_A });
    const claimProfiles = await db.select().from(schema.profiles).where(eq(schema.profiles.name, `${P}认领`));
    assert("A20 注册认领唯一待绑定档案而非新建账号", claimRegister.ok && claimRegister.data.claimed === true && claimProfiles.length === 1 && claimProfiles[0].phone === PH.CLAIM && claimProfiles[0].city === "香港");
    const claimQuizRows = await db.select().from(schema.responsesV3).where(eq(schema.responsesV3.sessionId, "zzt-claim"));
    assert("A21 认领后历史测试绑定账号", claimQuizRows[0]?.profileId === claimProfiles[0]?.id);
    const claimCookie = claimRegister.headers?.get("set-cookie")?.split(";")[0] ?? "";
    const claimRetest = await call("submitV3", { sessionId: "zzt-claim-retest", typeCode: "RFTS", gender: "女", answers: { "2": 6 }, rankings: { rank1: ["words", "time", "gifts", "acts", "touch"] }, timings: { "2": 2000 } }, claimCookie);
    const retestRows = await db.select().from(schema.responsesV3).where(eq(schema.responsesV3.sessionId, "zzt-claim-retest"));
    assert("A22 已登录重新测试直接绑定当前账号", claimRetest.ok && retestRows[0]?.profileId === claimProfiles[0]?.id);
    const claimMe = await call("memberMe", undefined, claimCookie, "POST");
    assert("A23 会员页读取账号下最新一次测试", claimMe.ok && claimMe.data.quiz?.typeCode === "RFTS");

    // ============ B. 报名（邀请码流程） ============
    console.log("B. 报名流程");
    const badInvite = await call("startEnroll", { sessionId: "zzt-enroll-bad", wechat: "zzt_wx", inviteCode: "WRONG" });
    assert("B1 错邀请码 → BAD_REQUEST", !badInvite.ok && badInvite.code === "BAD_REQUEST");
    const goodInvite = await call("startEnroll", { sessionId: "zzt-enroll-ok", wechat: "zzt_wx", inviteCode: process.env.INVITE_CODE || "RDFZNB" });
    assert("B2 对邀请码 → 发 token", goodInvite.ok && typeof goodInvite.data.token === "string");
    assert("B3 无 token 报名 → 拒", !(await call("register", { token: "bad-token-that-is-long", sessionId: "zzt-x", name: "x", gender: "男", birthYear: 1997, city: "北京", gradClass: "2016届1班", intro: "x".repeat(35), consent: true })).ok);
    const enrollTok = goodInvite.ok ? goodInvite.data.token : "";
    const underage = await call("register", { token: enrollTok, sessionId: "zzt-enroll-ok", name: `${P}未成年`, gender: "男", birthYear: new Date().getFullYear() - 20, city: "北京", gradClass: "2016届1班", intro: "x".repeat(35), consent: true });
    assert("B4 男未满22 → 拒", !underage.ok && underage.message.includes("婚龄"));
    assert("B5 未勾选隐私 → 拒", !(await call("register", { token: enrollTok, sessionId: "zzt-enroll-ok", name: `${P}无同意`, gender: "男", birthYear: 1997, city: "北京", gradClass: "2016届1班", intro: "x".repeat(35) })).ok);
    assert("B6 介绍不足30字 → 拒", !(await call("register", { token: enrollTok, sessionId: "zzt-enroll-ok", name: `${P}短介绍`, gender: "男", birthYear: 1997, city: "北京", gradClass: "2016届1班", intro: "太短", consent: true })).ok);
    const regOk = await call("register", { token: enrollTok, sessionId: "zzt-enroll-ok", name: `${P}正常`, gender: "男", birthYear: 1997, city: "北京", gradClass: "2016届1班", intro: "这是正常报名的自我介绍，用来测试报名流程，字数一定要超过三十个字才可以提交。", consent: true });
    assert("B7 正常报名 → ok", regOk.ok);
    const poolRow = await db.select().from(schema.matchPool).where(like(schema.matchPool.orgTag, "default"));
    assert("B8 报名自动入匹配池", poolRow.length > 0);

    // 重复报名取最新
    await db.insert(schema.profiles).values([
      { sessionId: "zzt-dup-1", name: `${P}重复`, wechat: "zzt_wx_dup", phone: PH.B, gender: "女", birthYear: 1998, city: "北京", gradClass: "2016届2班", intro: "第一次报名，三十个字三十个字三十个字三十个字三十个。", consentAt: new Date() },
      { sessionId: "zzt-dup-2", name: `${P}重复`, wechat: "zzt_wx_dup", phone: PH.B, gender: "女", birthYear: 1998, city: "上海", gradClass: "2016届2班", intro: "第二次报名，三十个字三十个字三十个字三十个字三十个。", consentAt: new Date() },
    ]);
    await credLib.setPassword(PH.B, PW_A);
    const cookieDup = await getCookie("memberLoginPassword", { name: `${P}重复`, phone: PH.B, password: PW_A });
    const meDup = await call("memberMe", undefined, cookieDup, "POST");
    assert("B9 重复报名以最新一条为准", meDup.ok && meDup.data.profile.city === "上海");

    // ============ C. 测验提交 ============
    console.log("C. 测验提交");
    const badSubmit = await call("submitV3", { sessionId: "zzt-quiz", typeCode: "FSRH", gender: "女", answers: { "2": 99 }, rankings: {}, timings: {} });
    assert("C1 超量程答案 → 拒", !badSubmit.ok);
    const goodSubmit = await call("submitV3", { sessionId: "zzt-quiz", typeCode: "FSRH", gender: "女", answers: { "2": 5 }, rankings: { rank1: ["words", "time", "gifts", "acts", "touch"] }, timings: { "2": 3000 } });
    assert("C2 正常提交 → stored", goodSubmit.ok && goodSubmit.data.stored === true);

    // ============ D. 照片 ============
    console.log("D. 照片");
    const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const up1 = await call("memberUploadPhoto", { mime: "image/png", dataBase64: png1x1 }, cookieA);
    assert("D1 传 png → ok", up1.ok && up1.data.photo.url.startsWith("/api/photos/"));
    assert("D2 非法 mime → 拒", !(await call("memberUploadPhoto", { mime: "text/html", dataBase64: png1x1 }, cookieA)).ok);
    const photoUrl = up1.ok ? up1.data.photo.url : "";
    const read = await app.fetch(new Request(`http://test.local${photoUrl}`));
    assert("D3 读取照片 → 200 image/png", read.status === 200 && read.headers.get("content-type") === "image/png");
    const traversal = await app.fetch(new Request("http://test.local/api/photos/..%2F..%2Fboot.js"));
    assert("D4 路径穿越 → 404", traversal.status === 404);
    assert("D5 删别人的照片 → NOT_FOUND", (await call("memberDeletePhoto", { id: up1.data.photo.id }, cookieDup)).code === "NOT_FOUND");
    assert("D6 删自己的 → ok", (await call("memberDeletePhoto", { id: up1.data.photo.id }, cookieA)).ok);
    assert("D7 删后读取 → 404", (await app.fetch(new Request(`http://test.local${photoUrl}`))).status === 404);
    // 9 张上限
    for (let i = 0; i < 9; i++) await call("memberUploadPhoto", { mime: "image/png", dataBase64: png1x1 }, cookieA);
    const tenth = await call("memberUploadPhoto", { mime: "image/png", dataBase64: png1x1 }, cookieA);
    assert("D8 第 10 张被拒（上限 9）", !tenth.ok && tenth.message.includes("9"));
    const myPhotos = await call("memberMe", undefined, cookieA, "POST");
    for (const ph of myPhotos.data.photos) await call("memberDeletePhoto", { id: ph.id }, cookieA);

    // ============ E. 约会倾向 ============
    console.log("E. 约会倾向");
    const dp = await call("memberSaveDatePrefs", { participate: true, locations: ["五棵松"], activities: ["一起吃顿饭"], times: ["周六晚饭时间（17以后）"] }, cookieA);
    assert("E1 保存倾向 → ok", dp.ok);
    const meDp = await call("memberMe", undefined, cookieA, "POST");
    assert("E2 memberMe 回读 participate=true", meDp.data.profile.participate === true);
    assert("E3 倾向带本周周键", (JSON.parse(meDp.data.profile.datePrefs).weekKey ?? "").match(/^20\d\d-W\d\d$/) !== null);
    assert("E4 地点超 17 项 → 拒", !(await call("memberSaveDatePrefs", { participate: true, locations: Array(18).fill("x"), activities: [], times: [] }, cookieA)).ok);
    const dpOff = await call("memberSaveDatePrefs", { participate: false, locations: [], activities: [], times: [] }, cookieA);
    const meOff = await call("memberMe", undefined, cookieA, "POST");
    assert("E5 关掉开关 → participate=false", dpOff.ok && meOff.data.profile.participate === false);

    // ============ F. 管理后台 ============
    console.log("F. 管理后台");
    assert("F1 无 token roster → UNAUTHORIZED", (await call("roster", undefined, undefined, "POST")).code === "UNAUTHORIZED");
    assert("F2 错密码 → UNAUTHORIZED", !(await call("adminLogin", { password: "wrong-password" })).ok);
    const adminTokRes = await call("adminLogin", { password: process.env.ADMIN_PASSWORD || "" });
    assert("F3 对密码 → token", adminTokRes.ok && !!adminTokRes.data.token);
    const adminAuth = `Bearer ${adminTokRes.data?.token ?? ""}`;
    const adminWithBasic = await call("adminMe", undefined, undefined, "Basic c3RhZ2luZzpyZXZpZXdlcg==", { "x-tz-admin-token": adminTokRes.data.token });
    assert("F3b admin 独立令牌头可与 staging Basic Auth 同时工作", adminWithBasic.ok && adminWithBasic.data.ok === true);
    const roster = await app.fetch(new Request("http://test.local/api/trpc/responses.roster", { headers: { authorization: adminAuth } }));
    const rosterJson = (await roster.json()) as any;
    assert("F4 roster 返回 users 数组", Array.isArray(rosterJson.result?.data?.json?.users));
    const profRows = await db.select().from(schema.profiles).where(like(schema.profiles.name, `${P}%`));
    const [pA, pB] = profRows;
    const samePair = await app.fetch(new Request("http://test.local/api/trpc/responses.savePair", { method: "POST", headers: { "content-type": "application/json", authorization: adminAuth }, body: JSON.stringify({ json: { leftSession: pA.sessionId, rightSession: pA.sessionId, note: `${P}note` } }) }));
    const samePairJson = (await samePair.json()) as any;
    assert("F5 自己配自己 → 拒", !!samePairJson.error);
    const goodPair = await app.fetch(new Request("http://test.local/api/trpc/responses.savePair", { method: "POST", headers: { "content-type": "application/json", authorization: adminAuth }, body: JSON.stringify({ json: { leftSession: pA.sessionId, rightSession: pB.sessionId, note: `${P}note` } }) }));
    const goodPairJson = (await goodPair.json()) as any;
    assert("F6 正常配对 → ok", goodPairJson.result?.data?.json?.ok === true);
    const merch = await call("merchantSave", { name: `${P}咖啡馆`, address: "五棵松", rebateCents: 1000, status: "active" }, undefined, adminAuth);
    assert("F7 商户创建 → ok", merch.ok, merch.message);
    assert("F8 无 token exportOps → UNAUTHORIZED", (await call("exportOps", undefined, undefined, "POST")).code === "UNAUTHORIZED");
    assert("F9 无 token 重置成员密码 → UNAUTHORIZED", (await call("adminResetMemberPassword", { profileId: pA.id }, undefined, "POST")).code === "UNAUTHORIZED");
    const resetPw = await call("adminResetMemberPassword", { profileId: pA.id }, undefined, adminAuth);
    const generatedPassword = resetPw.data?.password ?? "";
    assert("F10 admin 重置成员密码 → 返回 8 位新密码", resetPw.ok && generatedPassword.length === 8 && /[a-z]/.test(generatedPassword) && /\d/.test(generatedPassword));
    assert("F11 重置后的新密码可验证", await credLib.verifyPassword(PH.A, generatedPassword) === true);
    // 后续 N 组仍要验证“重复注册不覆盖原密码”，这里把测试账号甲恢复到 F 组前的新密码。
    await credLib.setPassword(PH.A, "newpass99");

    // ============ G. 统计与访问 ============
    console.log("G. 统计与访问");
    const stats = await app.fetch(new Request("http://test.local/api/trpc/responses.statsV3"));
    const statsJson = (await stats.json()) as any;
    assert("G1 statsV3 公开可读且结构正确", typeof statsJson.result?.data?.json?.total === "number");
    const v1 = await call("trackVisit", { path: "/" });
    const v2 = await call("trackVisit", { path: "/admin" });
    assert("G2 首页访问记录 stored:true", v1.ok && v1.data.stored === true);
    assert("G3 /admin 不计访问", v2.ok && v2.data.stored === false);
    const vs = await app.fetch(new Request("http://test.local/api/trpc/responses.visitStats", { headers: { authorization: adminAuth } }));
    const vsJson = (await vs.json()) as any;
    const vsDays = vsJson.result?.data?.json?.days ?? [];
    assert("G4 visitStats 默认全部范围：覆盖首末天且含今天的访问", vsDays.length >= 1 && vsDays[vsDays.length - 1]?.count >= 1);
    const vs30 = await call("visitStats", { range: "30" }, undefined, adminAuth);
    assert("G4b visitStats range=30 返回 30 天数组", vs30.ok && vs30.data.days?.length === 30);

    // ============ H. 纯函数与库 ============
    console.log("H. 纯函数与库");
    const { computeScoresFinal, FINAL_QUESTIONS } = await import("../src/data/questions-final");
    const { getTypeCode, DIM_META } = await import("../src/data/questions");
    const allMid: Record<number, number> = {};
    for (const q of FINAL_QUESTIONS) allMid[q.id] = 4;
    const tieScores = computeScoresFinal(allMid, {}, Object.fromEntries(FINAL_QUESTIONS.map((q) => [q.id, 1000])));
    assert("H1 全选中间项+等时 → 每维 49/51", Object.values(tieScores.FI).sort((a, b) => a - b).join(",") === "49,51");
    const fAll: Record<number, number> = {};
    for (const q of FINAL_QUESTIONS) fAll[q.id] = (q.dim === "FI" && q.pole === "F") ? 7 : (q.dim === "FI" ? 1 : 4);
    const sg: Record<number, number> = {};
    for (const q of FINAL_QUESTIONS) sg[q.id] = q.dim === "SG" ? (q.pole === "S" ? 7 : 1) : 4;
    const rp: Record<number, number> = {};
    for (const q of FINAL_QUESTIONS) rp[q.id] = q.dim === "RP" ? (q.pole === "R" ? 7 : 1) : 4;
    const hc: Record<number, number> = {};
    for (const q of FINAL_QUESTIONS) hc[q.id] = q.dim === "HC" ? (q.pole === "H" ? 7 : 1) : 4;
    const tm: Record<number, number> = {};
    for (const q of FINAL_QUESTIONS) tm[q.id] = 4;
    const merged: Record<number, number> = {};
    for (const q of FINAL_QUESTIONS) merged[q.id] = q.dim === "FI" ? fAll[q.id] : q.dim === "SG" ? sg[q.id] : q.dim === "RP" ? rp[q.id] : q.dim === "HC" ? hc[q.id] : 4;
    assert("H2 全左极答案 → FSRH", getTypeCode(computeScoresFinal(merged, {})) === "FSRH");
    assert("H3 DIM_META 五维齐", DIM_META.length === 5);

    const { parseFeedback } = await import("../api/lib/feedback");
    assert("H4 回访解析「成了 4分 想继续」", JSON.stringify(parseFeedback("成了，4分，想继续")) === JSON.stringify({ met: 1, score: 4, willing: "想" }));
    assert("H5 回访解析「没见 2分」", parseFeedback("没见到人，2分")?.met === 0);
    assert("H6 垃圾文本 → null", parseFeedback("今天天气不错") === null);

    const { classifySms, applyInboundSms } = await import("../api/lib/smsMatch");
    assert("H7 短信分类【匹配】", classifySms("【匹配】") === "yes" && classifySms(" 匹配 ") === "yes" && classifySms("晚上吃火锅") === "note");
    const basePair = { manReply: null, womanReply: null, manNoteDays: [], womanNoteDays: [], manPhone: PH.A, womanPhone: PH.B, manWechat: "wxm", womanWechat: "wxw" } as any;
    const note1 = applyInboundSms(basePair, PH.A, "你好呀", "2026-10-14", true);
    assert("H8 小纸条转发给对方", note1.outbound.some((o: any) => o.to === PH.B && o.text.includes("你好呀")));
    const note2 = applyInboundSms(note1.pair, PH.A, "第二条", "2026-10-14", true);
    assert("H9 同日第二条 → 额度用完", note2.outbound.length === 1 && note2.outbound[0].text.includes("用完"));
    const yes1 = applyInboundSms(basePair, PH.A, "匹配", "2026-10-16", true);
    const yes2 = applyInboundSms(yes1.pair, PH.B, "匹配", "2026-10-16", true);
    assert("H10 双方匹配 → 交换微信号", yes2.outbound.some((o: any) => o.text.includes("wxw")) && yes2.outbound.some((o: any) => o.text.includes("wxm")));
    const no1 = applyInboundSms(yes1.pair, PH.B, "不匹配", "2026-10-16", true);
    assert("H11 一方拒绝 → 双方都被通知", no1.outbound.length === 2);

    const { wecomEncrypt, wecomDecrypt, wecomSignature } = await import("../api/lib/wecomCrypto");
    const aesK = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
    const enc = wecomEncrypt("{\"a\":1}", aesK, "ww1234567890");
    assert("H12 企微加解密往返", wecomDecrypt(enc, aesK, "ww1234567890") === "{\"a\":1}");
    assert("H13 企微 corpid 不匹配 → 抛错", (() => { try { wecomDecrypt(enc, aesK, "wwwrong"); return false; } catch { return true; } })());
    assert("H14 企微签名 40 位 hex", /^[0-9a-f]{40}$/.test(wecomSignature("t", "1", "n", "e")));

    const { encryptText, decryptText } = await import("../api/lib/fieldCrypto");
    process.env.FIELD_ENCRYPTION_KEY = "zzt-field-key";
    const encT = encryptText("敏感内容123")!;
    assert("H15 字段加密往返 + 密文不含明文", decryptText(encT) === "敏感内容123" && !encT.includes("敏感"));
    delete process.env.FIELD_ENCRYPTION_KEY;
    assert("H16 无密钥时明文直通且向后兼容", encryptText("明文") === "明文" && decryptText("明文") === "明文");

    const { screenText } = await import("../api/lib/safety");
    assert("H17 内容安全拦截「约炮吗」", (await screenText("约炮吗")).ok === false);
    assert("H18 正常内容放行", (await screenText("周末一起去爬山吧")).ok === true);

    const { MockPaymentProvider } = await import("../api/lib/payments");
    const pay = new MockPaymentProvider();
    const order = await pay.createOrder({ orderId: "zzt", amountCents: 399, description: "t" });
    await pay.handleCallback({ orderId: "zzt", paid: true });
    const rf = await pay.refund("zzt", 399, "no-show");
    assert("H19 Mock 支付 下单→回调→退款 闭环", order.status === "pending" && rf.refundId === "refund_zzt" && (await pay.queryOrder("zzt")).status === "refunded");

    const { isoWeekKey } = enrollLib;
    const { cstDayKey, shiftDayKey } = await import("../api/lib/visit");
    assert("H20 isoWeekKey 周三归属本周", isoWeekKey(new Date("2026-10-14T12:00:00Z")) === isoWeekKey(new Date("2026-10-12T12:00:00Z")));
    assert("H21 shiftDayKey 加一天", shiftDayKey("2026-10-12", 1) === "2026-10-13");
    assert("H22 cstDayKey 输出 YYYY-MM-DD", /^\d{4}-\d{2}-\d{2}$/.test(cstDayKey()));

    const { computeMatches, scorePair } = await import("../api/lib/matching");
    const mu = (id: number, gender: "男" | "女", extra: any = {}) => ({
      profileId: id, name: `t${id}`, gender, birthYear: 1997, city: "北京", orgTag: "t", priority: 0,
      typeCode: null, height: gender === "男" ? 178 : 165, job: null, intro: null, expectation: null, value: null,
      prefMinHeight: null, prefBirthFrom: null, prefBirthTo: null, acceptDistance: null, chatText: null, ...extra,
    });
    assert("H23 身高雷区：女要求185，男178 → 不可配", scorePair(mu(1, "男"), mu(2, "女", { prefMinHeight: 185 })) === null);
    assert("H24 身高达标 → 可配", scorePair(mu(1, "男"), mu(2, "女", { prefMinHeight: 175 })) !== null);
    assert("H25 年龄差>5 → 不可配", scorePair(mu(1, "男", { birthYear: 1988 }), mu(2, "女", { birthYear: 1997 })) === null);
    assert("H26 异地+不接受 → 不可配", scorePair(mu(1, "男", { city: "上海" }), mu(2, "女", { acceptDistance: "不接受" })) === null);
    const cp = scorePair(mu(3, "男", { typeCode: "FSRH" }), mu(4, "女", { typeCode: "FSPH" }))!;
    const noCp = scorePair(mu(3, "男", { typeCode: "FSRH" }), mu(4, "女", { typeCode: "IGPC" }))!;
    assert("H27 官配 CP 加分", cp.score > noCp.score);
    const cap = computeMatches([mu(1, "男"), mu(2, "男"), mu(3, "女")]);
    assert("H28 性别比决定容量（2男1女→1对，1男轮空）", cap.pairs.length === 1 && cap.unmatched.length === 1);
    const prio = computeMatches([mu(1, "男"), mu(2, "男"), mu(3, "女", { priority: 0 }), mu(4, "男", { priority: 3 })].filter(Boolean) as any);
    assert("H29 轮空优先进配对", prio.pairs[0]?.man.profileId === 4);
    const { TYPES } = await import("../src/data/types");
    assert("H30 16 型官配表引用的类型都存在", Object.values(TYPES).every((t) => TYPES[t.matchCode]));

    // ============ I. 网页互动（/me 月老 tab）与配对调整 ============
    console.log("I. 网页互动与配对调整");
    const week = enrollLib.isoWeekKey();
    const [pM] = await db.select().from(schema.profiles).where(eq(schema.profiles.sessionId, "zzt-alpha-sess"));
    const [pW] = await db.select().from(schema.profiles).where(eq(schema.profiles.sessionId, "zzt-dup-2"));
    const [pX] = await db.select().from(schema.profiles).where(eq(schema.profiles.sessionId, "zzt-move"));
    const [pY] = await db.select().from(schema.profiles).where(eq(schema.profiles.sessionId, "zzt-enroll-ok"));
    // 两对本周待发送配对
    const m1 = await db.insert(schema.matches).values({ weekKey: week, manProfileId: pM.id, womanProfileId: pW.id, state: "sent", reason: "测试配对1" });
    const m2 = await db.insert(schema.matches).values({ weekKey: week, manProfileId: pX.id, womanProfileId: pY.id, state: "pending_send", reason: "测试配对2" });
    const m1id = Number(m1[0].insertId), m2id = Number(m2[0].insertId);

    // 推荐语：mock LLM 下应优雅报错（不崩溃）
    const bless = await call("pairBlessing", { matchId: m2id }, undefined, adminAuth);
    assert("I5 推荐语生成（LLM 在线）或优雅报错", (bless.ok && bless.data.forMan.length > 10) || (!bless.ok && bless.message.length > 0), bless.ok ? "" : bless.message);

    // 小纸条（强制周三传话期）
    process.env.BOT_FORCE_PHASE = "chatting";
    const info0 = await call("memberMatchInfo", undefined, cookieA);
    assert("I6 memberMatchInfo 返回配对与额度", info0.ok && info0.data.match?.id === m1id && info0.data.quotaLeft === 1, info0.ok ? JSON.stringify({ match: info0.data.match?.id, quota: info0.data.quotaLeft }) : `${info0.code} ${info0.message}`);
    const n1 = await call("memberSendNote", { text: "你好呀，周末见？" }, cookieA);
    assert("I7 第一张纸条 → ok", n1.ok && n1.data.ok === true);
    const n2 = await call("memberSendNote", { text: "第二条" }, cookieA);
    assert("I8 当天第二张 → 额度提示", n2.ok && n2.data.ok === false && n2.data.error.includes("额度"));
    const n3 = await call("memberSendNote", { text: "约炮吗" }, cookieA);
    assert("I9 敏感纸条 → 拦截", n3.ok && n3.data.ok === false);
    const infoDup = await call("memberMatchInfo", undefined, cookieDup);
    assert("I10 对方（乙）能看到纸条", infoDup.ok && infoDup.data.notes.some((n: any) => n.content.includes("你好呀")), infoDup.ok ? JSON.stringify(infoDup.data.notes) : infoDup.message);

    // 月老网页对话（无 LLM key → 占位回复但仍落库）
    const chatRes = await call("memberBotChat", { text: "我想找个爱爬山的人" }, cookieA);
    assert("I11 网页对话有回复", chatRes.ok && typeof chatRes.data.reply === "string" && chatRes.data.reply.length > 0);
    const hist = await call("memberBotHistory", undefined, cookieA);
    assert("I12 对话历史已落库", hist.ok && hist.data.length >= 2, hist.ok ? `len=${hist.data.length}` : hist.message);
    // 时区回归：消息 createdAt 必须是真实时刻（drizzle 会话时区若为 +8 会整体偏 8 小时）
    const lastTs = new Date(hist.ok ? hist.data[hist.data.length - 1].createdAt : 0).getTime();
    assert("I12b 消息时间戳是真实时刻（无 +8h 偏移）", Math.abs(Date.now() - lastTs) < 5 * 60 * 1000, `createdAt=${new Date(lastTs).toISOString()} now=${new Date().toISOString()}`);
    await new Promise((r) => setTimeout(r, 1200));
    const [profA] = await db.select().from(schema.profiles).where(eq(schema.profiles.id, pM.id));
    assert("I13 对话沉淀到 chat_facts", Boolean(profA.chatFacts && profA.chatFacts.includes("mock-extract")), profA.chatFacts ?? "空");

    // 回访（强制周一周二）
    process.env.BOT_FORCE_PHASE = "feedback";
    await db.update(schema.matches).set({ state: "dating" }).where(eq(schema.matches.id, m1id));
    const fb = await call("memberWebFeedback", { score: 4, suggestion: "希望下次推荐更近的地方" }, cookieA);
    assert("I14 回访提交 → ok", fb.ok && fb.data.ok === true);
    const [m1Fb] = await db.select().from(schema.matches).where(eq(schema.matches.id, m1id));
    assert("I15 回访写入 matches（score=4, done, 改进意见落库）", m1Fb.score === 4 && m1Fb.state === "done" && m1Fb.feedbackNote === "希望下次推荐更近的地方");
    const fbBad = await call("memberWebFeedback", { score: 2 }, cookieDup);
    assert("I16 差评回访 → 也收（出池由调度侧查）", fbBad.ok);
    // 被轮空（cancelled）的配对也要能回访：很多对线下自行见了面，没走网页确认流程
    await db.update(schema.matches).set({ state: "cancelled" }).where(eq(schema.matches.id, m1id));
    const fbCancelled = await call("memberWebFeedback", { score: 5, suggestion: "我们自己约上了" }, cookieA);
    assert("I17 轮空的配对也能回访", fbCancelled.ok && fbCancelled.data.ok === true);
    const [m1Cancelled] = await db.select().from(schema.matches).where(eq(schema.matches.id, m1id));
    assert("I17b 轮空回访：分数落库但状态保持 cancelled（不影响重复匹配口径）", m1Cancelled.score === 5 && m1Cancelled.state === "cancelled");
    delete process.env.BOT_FORCE_PHASE;

    // ============ J. 约会邀请与偏好强制 ============
    console.log("J. 约会邀请与偏好强制");
    process.env.BOT_FORCE_PHASE = "dating"; // 约会安排只在周五-周日相位开放，测试与当天真实星期解耦
    // J1 开开关但三类偏好全空 → 拒
    const dpBad = await call("memberSaveDatePrefs", { participate: true, locations: [], activities: [], times: [] }, cookieA);
    assert("J1 参加开关但偏好空 → 拒", !dpBad.ok && dpBad.message.includes("填齐"));
    const dpGood = await call("memberSaveDatePrefs", { participate: true, locations: ["五棵松"], activities: ["一起吃顿饭"], times: ["周六晚饭时间（17以后）"] }, cookieA);
    assert("J2 偏好填齐 → ok", dpGood.ok);

    // 邀请流程（新造一对 confirmed）
    const [pI1] = await db.select().from(schema.profiles).where(eq(schema.profiles.sessionId, "zzt-alpha-sess"));
    const [pI2] = await db.select().from(schema.profiles).where(eq(schema.profiles.sessionId, "zzt-dup-2"));
    const mi = await db.insert(schema.matches).values({ weekKey: week, manProfileId: pI1.id, womanProfileId: pI2.id, state: "confirmed", reason: "邀请测试", manReply: "yes", womanReply: "yes" });
    const miid = Number(mi[0].insertId);
    const optsR = await call("memberDateOptions", undefined, cookieA);
    assert("J3 约会选项返回商家与时间槽", optsR.ok && optsR.data.ok === true && optsR.data.merchants.length > 0 && optsR.data.time.slots.length > 0);
    const merchTop = optsR.data.merchants[0];
    const slot = optsR.data.time.slots[0];
    // 具体时间：从时段标签的第一个数字推出范围内的一个半点（如「…（17以后）」→ 17:30；「…（9-11）」→ 09:30）
    const slotStart = Number(slot.match(/(\d{1,2})/)![1]);
    const specificTime = `${String(slotStart).padStart(2, "0")}:30`;
    const outOfRangeTime = `${String((slotStart + 12) % 24).padStart(2, "0")}:00`;
    const noTime = await call("memberSendInvite", { merchantId: merchTop.id, timeSlot: slot }, cookieA);
    assert("J3b 缺具体时间 → 拒", !noTime.ok || noTime.data?.ok === false);
    const badTime = await call("memberSendInvite", { merchantId: merchTop.id, timeSlot: slot, specificTime: outOfRangeTime }, cookieA);
    assert("J3c 具体时间不在时段内 → 拒", badTime.ok && badTime.data.ok === false);
    const inv = await call("memberSendInvite", { merchantId: merchTop.id, timeSlot: slot, specificTime, signal: "穿白色卫衣" }, cookieA);
    assert("J4 发出邀请（含具体时间+暗号）→ ok", inv.ok && inv.ok === undefined ? true : inv.ok && inv.data.ok === true);
    const invBad = await call("memberAnswerInvite", { inviteId: 1, accept: true }, cookieA);
    // 自己发的邀请不能自己接：先拿邀请 id
    const invList = await call("memberInvites", undefined, cookieDup);
    const incoming = invList.data.invites.find((i: any) => !i.fromMe && i.status === "pending");
    assert("J5 对方看到 pending 邀请", !!incoming);
    assert("J5b 邀请携带完整商户名称与地址", incoming?.merchant === merchTop.name && incoming?.merchantAddress === merchTop.address && !String(incoming?.merchant ?? "").includes("…"), JSON.stringify({ incoming, merchTop }));
    const selfAns = await call("memberAnswerInvite", { inviteId: incoming.id, accept: true }, cookieA);
    assert("J6 自己接自己的邀请 → 拒", selfAns.ok && selfAns.data.ok === false);
    const ans = await call("memberAnswerInvite", { inviteId: incoming.id, accept: true }, cookieDup);
    assert("J7 对方接受 → 锁定", ans.ok && ans.data.accepted === true);
    const after = await call("memberDateOptions", undefined, cookieA);
    assert("J8 定案写入 matches（merchant+timeSlot+具体时间+暗号）",
      after.data.locked?.merchantId === merchTop.id && after.data.locked?.timeSlot === slot
      && after.data.locked?.specificTime === specificTime && after.data.locked?.signal === "穿白色卫衣");
    assert("J8b 邀请列表也带具体时间与暗号", incoming.specificTime === specificTime && incoming.signal === "穿白色卫衣");
    const infoLocation = await call("memberMatchInfo", undefined, cookieA);
    assert("J8c 双方同意且地点定案 → 小纸条不限量", infoLocation.ok && infoLocation.data.unlimitedNotes === true && infoLocation.data.unlimitedReason === "location");
    const locationNote1 = await call("memberSendNote", { text: "地点确定后的第一条补充消息" }, cookieA);
    const locationNote2 = await call("memberSendNote", { text: "地点确定后的第二条补充消息" }, cookieA);
    assert("J8d 地点定案后当天可连续递两张小纸条", locationNote1.ok && locationNote1.data.ok === true && locationNote2.ok && locationNote2.data.ok === true,
      `${JSON.stringify(locationNote1.data)} / ${JSON.stringify(locationNote2.data)}`);
    const again = await call("memberSendInvite", { merchantId: merchTop.id, timeSlot: slot, specificTime }, cookieA);
    assert("J9 定案后不能再发邀请", again.ok && again.data.ok === false);
    // ============ K. 匹配生成规则：手动优先 & 历史不重复 & 确认发送可见 ============
    console.log("K. 匹配生成规则");
    const { and: andK } = await import("drizzle-orm");
    const schedulerLib = await import("../api/lib/scheduler");
    const reconcileLib = await import("../api/lib/reconcile");
    const botStoreLib = await import("../api/lib/botStore");
    const airdropLib = await import("../api/lib/airdrop");
    const dsMatchLib = await import("../api/lib/dsMatch");
    const kDprefs = JSON.stringify({ participate: true, weekKey: week, locations: ["五棵松"], activities: ["一起吃顿饭"], times: ["周六晚饭时间（17以后）"] });
    await db.insert(schema.profiles).values([
      { sessionId: "zzt-k-m1", name: `${P}凯男一`, wechat: "zzt_k_m1", phone: "13897000011", gender: "男", birthYear: 1997, city: "北京", gradClass: "2016届1班", datePrefs: kDprefs, consentAt: new Date() },
      { sessionId: "zzt-k-w1", name: `${P}凯女一`, wechat: "zzt_k_w1", phone: "13897000012", gender: "女", birthYear: 1998, city: "北京", gradClass: "2016届2班", datePrefs: kDprefs, consentAt: new Date() },
      { sessionId: "zzt-k-m2", name: `${P}凯男二`, wechat: "zzt_k_m2", phone: "13897000013", gender: "男", birthYear: 1997, city: "北京", gradClass: "2016届1班", datePrefs: kDprefs, consentAt: new Date() },
      { sessionId: "zzt-k-w2", name: `${P}凯女二`, wechat: "zzt_k_w2", phone: "13897000014", gender: "女", birthYear: 1998, city: "北京", gradClass: "2016届2班", datePrefs: kDprefs, consentAt: new Date() },
    ]);
    const kProfs = await db.select().from(schema.profiles).where(inArray(schema.profiles.sessionId, ["zzt-k-m1", "zzt-k-w1", "zzt-k-m2", "zzt-k-w2"]));
    const kid: Record<string, number> = Object.fromEntries(kProfs.map((p) => [p.sessionId, p.id]));
    await db.insert(schema.matchPool).values([
      { profileId: kid["zzt-k-m1"], orgTag: "zzt-k-tag", gender: "男" },
      { profileId: kid["zzt-k-w1"], orgTag: "zzt-k-tag", gender: "女" },
      { profileId: kid["zzt-k-m2"], orgTag: "zzt-k-tag", gender: "男" },
      { profileId: kid["zzt-k-w2"], orgTag: "zzt-k-tag", gender: "女" },
    ]);
    // 上周配过且被轮空（cancelled）的组合：本周起也不再重复
    const prevWeek = enrollLib.isoWeekKey(new Date(Date.now() - 7 * 86400000));
    await db.insert(schema.matches).values({ weekKey: prevWeek, manProfileId: kid["zzt-k-m1"], womanProfileId: kid["zzt-k-w1"], state: "cancelled", reason: `${P}历史轮空` });
    const prevKeys = await botStoreLib.previousPairKeys(week);
    assert("K1 上周配过的组合（即使被轮空）本周也排除", prevKeys.has(`${kid["zzt-k-m1"]}:${kid["zzt-k-w1"]}`));
    // 手动配对锁：match_pairs 涉及的人视为已匹配完毕
    await db.insert(schema.matchPairs).values({ weekKey: week, leftSession: "zzt-k-m2", rightSession: "zzt-k-w2", note: `${P}手动` });
    const locks = await reconcileLib.manualLocks(week);
    assert("K2 手动配对锁定两人（视为匹配完毕）", locks.ids.has(kid["zzt-k-m2"]) && locks.ids.has(kid["zzt-k-w2"]) && locks.keys.has(`${kid["zzt-k-m2"]}:${kid["zzt-k-w2"]}`));
    await reconcileLib.reconcileManualPairs(week);
    const manualRows = await db.select().from(schema.matches).where(andK(eq(schema.matches.weekKey, week), eq(schema.matches.manProfileId, kid["zzt-k-m2"]), eq(schema.matches.womanProfileId, kid["zzt-k-w2"])));
    assert("K3 手动配对同步进 matches（pending_send · 手动匹配）", manualRows.length === 1 && manualRows[0].state === "pending_send" && (manualRows[0].reason ?? "").includes("手动匹配"));
    const manualMatchId = manualRows[0]?.id ?? 0;
    // 周三自动匹配：手动的人不介入；唯一候选是历史组合的凯男一/凯女一只能轮空
    await schedulerLib.runWeeklyMatching(week);
    const kIds = [kid["zzt-k-m1"], kid["zzt-k-w1"], kid["zzt-k-m2"], kid["zzt-k-w2"]];
    const involvingK = await db.select().from(schema.matches).where(andK(eq(schema.matches.weekKey, week), or(inArray(schema.matches.manProfileId, kIds), inArray(schema.matches.womanProfileId, kIds))));
    const autoRows = involvingK.filter((m) => m.id !== manualMatchId);
    assert("K4 自动匹配：手动者不介入 + 历史组合不重复（四人无新配对）", autoRows.length === 0, JSON.stringify(autoRows.map((r) => [r.manProfileId, r.womanProfileId, r.reason])));
    // AI 重跑清空上一轮 AI 行，但保留手动配对行
    const staleAi = await db.insert(schema.matches).values({ weekKey: week, manProfileId: kid["zzt-k-m1"], womanProfileId: kid["zzt-k-w1"], state: "pending_send", reason: "AI匹配 · 和谐 88（男 90 / 女 86）" });
    const staleAiId = Number(staleAi[0].insertId);
    // 本周已有配对行（非轮空）的人，自动匹配不再重复生成新行
    await schedulerLib.runWeeklyMatching(week);
    const involvingK2 = await db.select().from(schema.matches).where(andK(eq(schema.matches.weekKey, week), or(inArray(schema.matches.manProfileId, kIds), inArray(schema.matches.womanProfileId, kIds))));
    const autoRows2 = involvingK2.filter((m) => m.id !== manualMatchId && m.id !== staleAiId);
    assert("K4b 本周已有配对行的人不再被自动匹配重复生成", autoRows2.length === 0, JSON.stringify(autoRows2.map((r) => [r.manProfileId, r.womanProfileId, r.reason])));
    await dsMatchLib.clearStaleAiMatches(week, locks.keys);
    const [staleGone] = await db.select().from(schema.matches).where(eq(schema.matches.id, staleAiId));
    const [manualKept] = await db.select().from(schema.matches).where(eq(schema.matches.id, manualMatchId));
    assert("K5 AI 重跑只清 AI 行，手动配对行保留", !staleGone && Boolean(manualKept) && manualKept.state === "pending_send");
    // 确认发送：短信未配置（测试环境）也要标记已发送，让用户在网页端看到配对；且已发送的可补发
    const air = await airdropLib.sendAirdrop(manualMatchId);
    const [afterAir] = await db.select().from(schema.matches).where(eq(schema.matches.id, manualMatchId));
    assert("K6 确认发送后对用户可见（state→sent，不因短信未配置卡住）", afterAir.state === "sent" && air.sent === 0, JSON.stringify(air.details));
    // 网页端主通道：双方信箱收到丘比特的「本周同桌出炉」消息
    const matchMsgs = await db.select().from(schema.webMessages).where(or(eq(schema.webMessages.fromProfileId, kid["zzt-k-m2"]), eq(schema.webMessages.fromProfileId, kid["zzt-k-w2"])));
    const readyMsgs = matchMsgs.filter((m) => m.notify === 1 && m.content.includes("本周的同桌出炉"));
    assert("K6b 确认发送后双方信箱收到丘比特匹配提示", readyMsgs.length === 2 && readyMsgs.some((m) => m.fromProfileId === kid["zzt-k-m2"]) && readyMsgs.some((m) => m.fromProfileId === kid["zzt-k-w2"]), JSON.stringify(matchMsgs.map((m) => m.content.slice(0, 20))));
    const air2 = await airdropLib.sendAirdrop(manualMatchId);
    const readyMsgs2 = (await db.select().from(schema.webMessages).where(or(eq(schema.webMessages.fromProfileId, kid["zzt-k-m2"]), eq(schema.webMessages.fromProfileId, kid["zzt-k-w2"])))).filter((m) => m.notify === 1 && m.content.includes("本周的同桌出炉"));
    assert("K7 已发送的配对可再次补发短信（不重复发信箱消息）", air2.total === 2 && readyMsgs2.length === 2);
    // 撤掉手动配对：match_pairs 与未发送的 matches 行一起清，两人回到匹配池
    await db.update(schema.matches).set({ state: "pending_send" }).where(eq(schema.matches.id, manualMatchId));
    const [pairRow] = await db.select().from(schema.matchPairs).where(andK(eq(schema.matchPairs.weekKey, week), eq(schema.matchPairs.leftSession, "zzt-k-m2")));
    const rmPair = await call("removePair", { id: pairRow.id }, undefined, adminAuth);
    const [manualGone] = await db.select().from(schema.matches).where(eq(schema.matches.id, manualMatchId));
    const locksAfter = await reconcileLib.manualLocks(week);
    assert("K8 撤掉手动配对：未发送行同步清除，锁解除", rmPair.ok && !manualGone && !locksAfter.ids.has(kid["zzt-k-m2"]));

    // ============ L. 后台消息查看 / 轮空通知 / 异地交换微信 ============
    console.log("L. 消息后台 · 轮空通知 · 异地换微信");
    const { and: andL } = await import("drizzle-orm");
    const webMemberLib = await import("../api/lib/webMember");
    const notifyLib = await import("../api/lib/notify");
    const invitesLib = await import("../api/lib/invites");
    // 本周五/周六的日历日期（作为模拟日期，让测试在一周任何一天跑都不受真实星期几影响）
    const cstNowL = new Date(Date.now() + 8 * 3600 * 1000);
    const dowL = cstNowL.getUTCDay();
    const dayStrL = (d: Date) => d.toISOString().slice(0, 10);
    const friL = dayStrL(new Date(cstNowL.getTime() + (((5 - dowL) + 7) % 7) * 86400000));
    const satL = dayStrL(new Date(cstNowL.getTime() + (((6 - dowL) + 7) % 7) * 86400000));
    const lDprefs = JSON.stringify({ participate: true, weekKey: week, locations: ["五棵松"], activities: ["一起吃饭"], times: ["周六晚饭时间（17以后）"] });
    await db.insert(schema.profiles).values([
      // L 对1：异地（上海男×北京女），双方都接受异地 → 走换微信全流程
      { sessionId: "zzt-l-m1", name: `${P}埃男一`, wechat: "zzt_l_m1_wx", phone: "13897000021", gender: "男", birthYear: 1997, city: "上海", acceptDistance: "接受", datePrefs: lDprefs, simDate: friL, consentAt: new Date() },
      { sessionId: "zzt-l-w1", name: `${P}埃女一`, wechat: "zzt_l_w1_wx", phone: "13897000022", gender: "女", birthYear: 1998, city: "北京", acceptDistance: "看情况", datePrefs: lDprefs, simDate: friL, consentAt: new Date() },
      // L 对2：异地，男方不愿意 → declined
      { sessionId: "zzt-l-m2", name: `${P}埃男二`, wechat: "zzt_l_m2_wx", phone: "13897000023", gender: "男", birthYear: 1997, city: "上海", acceptDistance: "接受", datePrefs: lDprefs, simDate: friL, consentAt: new Date() },
      { sessionId: "zzt-l-w2", name: `${P}埃女二`, wechat: "zzt_l_w2_wx", phone: "13897000024", gender: "女", birthYear: 1998, city: "北京", acceptDistance: "接受", datePrefs: lDprefs, simDate: friL, consentAt: new Date() },
      // L 对3：参加者但没有任何配对行 → 轮空通知
      { sessionId: "zzt-l-m3", name: `${P}埃男三`, wechat: "zzt_l_m3_wx", phone: "13897000025", gender: "男", birthYear: 1997, city: "北京", datePrefs: lDprefs, simDate: friL, consentAt: new Date() },
      // L 对4：未参加者 → 不显示轮空通知
      { sessionId: "zzt-l-w3", name: `${P}埃女三`, wechat: "zzt_l_w3_wx", phone: "13897000026", gender: "女", birthYear: 1998, city: "北京", datePrefs: JSON.stringify({ participate: false, weekKey: week }), simDate: friL, consentAt: new Date() },
      // L 对5：同城配对（先 pending_send 验证不误报轮空，后转 sent 验证 LD 接口拒绝同城）
      { sessionId: "zzt-l-m4", name: `${P}埃男四`, wechat: "zzt_l_m4_wx", phone: "13897000027", gender: "男", birthYear: 1997, city: "北京", datePrefs: lDprefs, simDate: friL, consentAt: new Date() },
      { sessionId: "zzt-l-w4", name: `${P}埃女四`, wechat: "zzt_l_w4_wx", phone: "13897000028", gender: "女", birthYear: 1998, city: "北京", datePrefs: lDprefs, simDate: friL, consentAt: new Date() },
      // L 对6：异地 + 模拟周六 + 双方都没表态 → 自动视为不交换（declined）
      { sessionId: "zzt-l-m5", name: `${P}埃男五`, wechat: "zzt_l_m5_wx", phone: "13897000029", gender: "男", birthYear: 1997, city: "上海", acceptDistance: "接受", datePrefs: lDprefs, simDate: satL, consentAt: new Date() },
      { sessionId: "zzt-l-w5", name: `${P}埃女五`, wechat: "zzt_l_w5_wx", phone: "13897000030", gender: "女", birthYear: 1998, city: "北京", acceptDistance: "接受", datePrefs: lDprefs, simDate: satL, consentAt: new Date() },
    ]);
    const lProfs = await db.select().from(schema.profiles).where(inArray(schema.profiles.sessionId, ["zzt-l-m1", "zzt-l-w1", "zzt-l-m2", "zzt-l-w2", "zzt-l-m3", "zzt-l-w3", "zzt-l-m4", "zzt-l-w4", "zzt-l-m5", "zzt-l-w5"]));
    const lid: Record<string, number> = Object.fromEntries(lProfs.map((p) => [p.sessionId, p.id]));
    const lprof = (sid: string) => lProfs.find((p) => p.sessionId === sid)!;
    const lp1 = await db.insert(schema.matches).values({ weekKey: week, manProfileId: lid["zzt-l-m1"], womanProfileId: lid["zzt-l-w1"], state: "sent", reason: `${P}异地对1` });
    const lp1id = Number(lp1[0].insertId);
    const lp2 = await db.insert(schema.matches).values({ weekKey: week, manProfileId: lid["zzt-l-m2"], womanProfileId: lid["zzt-l-w2"], state: "sent", reason: `${P}异地对2` });
    const lp2id = Number(lp2[0].insertId);
    const lp4 = await db.insert(schema.matches).values({ weekKey: week, manProfileId: lid["zzt-l-m4"], womanProfileId: lid["zzt-l-w4"], state: "pending_send", reason: `${P}同城待发送` });
    const lp4id = Number(lp4[0].insertId);
    const lp5 = await db.insert(schema.matches).values({ weekKey: week, manProfileId: lid["zzt-l-m5"], womanProfileId: lid["zzt-l-w5"], state: "sent", reason: `${P}异地对6` });
    const lp5id = Number(lp5[0].insertId);

    // L1 异地判定（纯函数）：不同城+双方开放才算；同城/一方拒绝/缺城市都不算
    assert("L1 异地判定边界", webMemberLib.isLongDistancePair(lprof("zzt-l-m1"), lprof("zzt-l-w1")) === true
      && webMemberLib.isLongDistancePair(lprof("zzt-l-m4"), lprof("zzt-l-w4")) === false
      && webMemberLib.isLongDistancePair({ city: "上海", acceptDistance: "不接受" }, lprof("zzt-l-w1")) === false
      && webMemberLib.isLongDistancePair({ city: null, acceptDistance: "接受" }, lprof("zzt-l-w1")) === false);

    // L2 周五提醒：异地配对收到的是「要不要交换微信」版本
    await notifyLib.runDailyTriggers(lprof("zzt-l-m1"));
    const friMsg = await db.select().from(schema.webMessages).where(andL(eq(schema.webMessages.fromProfileId, lid["zzt-l-m1"]), eq(schema.webMessages.tag, "fri-confirm")));
    assert("L2 异地配对的周五提醒是换微信版本", friMsg.length === 1 && (friMsg[0].content ?? "").includes("交换微信"), friMsg[0]?.content?.slice(0, 30));

    // L3 noteHistory：异地配对带 longDistance 标记
    const histLd = await webMemberLib.noteHistory(lprof("zzt-l-m1"));
    assert("L3 异地配对 noteHistory 标记 longDistance", histLd.match?.longDistance === true && histLd.match.wechatExchanged === false);

    // L4 轮空通知：本周配对已发放（对1对2均 sent），参加了却没有配对行的人 → true
    const histUnmatched = await webMemberLib.noteHistory(lprof("zzt-l-m3"));
    assert("L4 参加者轮空 → unmatchedNotice=true", histUnmatched.match === null && histUnmatched.unmatchedNotice === true);

    // L5 未参加者 → 不显示轮空通知
    const histAbsent = await webMemberLib.noteHistory(lprof("zzt-l-w3"));
    assert("L5 未参加者 → unmatchedNotice=false", histAbsent.match === null && histAbsent.unmatchedNotice === false);

    // L6 有 pending_send 配对（待管理员确认）的参加者不算轮空
    const histPending = await webMemberLib.noteHistory(lprof("zzt-l-m4"));
    assert("L6 待发送配对不算轮空", histPending.match === null && histPending.unmatchedNotice === false);

    // L7 换微信：一方表态后不能泄露任何联系方式
    const ex1 = await webMemberLib.exchangeWechat(lprof("zzt-l-m1"), true);
    const afterOne = await db.select().from(schema.matches).where(eq(schema.matches.id, lp1id));
    const leakAfterOne = await db.select().from(schema.webMessages).where(andL(eq(schema.webMessages.fromProfileId, lid["zzt-l-w1"]), eq(schema.webMessages.notify, 1)));
    assert("L7 单方愿意 → 未交换，且对方信箱没有微信号", ex1.ok === true && ex1.exchanged === false && afterOne[0].wechatManReply === "yes" && !leakAfterOne.some((m) => (m.content ?? "").includes("微信号是")), ex1.ok ? "" : ex1.error);

    // L8 双方都愿意 → 丘比特把微信号分别发给对方，配对进入 confirmed
    const ex2 = await webMemberLib.exchangeWechat(lprof("zzt-l-w1"), true);
    const afterBoth = await db.select().from(schema.matches).where(eq(schema.matches.id, lp1id));
    const manInbox = await db.select().from(schema.webMessages).where(andL(eq(schema.webMessages.fromProfileId, lid["zzt-l-m1"]), eq(schema.webMessages.notify, 1)));
    const womanInbox = await db.select().from(schema.webMessages).where(andL(eq(schema.webMessages.fromProfileId, lid["zzt-l-w1"]), eq(schema.webMessages.notify, 1)));
    assert("L8 双方愿意 → 互发微信号 + confirmed", ex2.ok === true && ex2.exchanged === true && afterBoth[0].state === "confirmed" && afterBoth[0].wechatExchangedAt !== null
      && manInbox.some((m) => (m.content ?? "").includes("zzt_l_w1_wx"))
      && womanInbox.some((m) => (m.content ?? "").includes("zzt_l_m1_wx")),
      ex2.ok ? "" : ex2.error);

    // L9 异地配对走完换微信后，约时间地点接口兜底拒绝
    const ldOpts = await invitesLib.dateOptions(lprof("zzt-l-m1"));
    assert("L9 异地配对不能走选时间地点流程", ldOpts.ok === false && ldOpts.error.includes("微信"), ldOpts.ok ? "" : ldOpts.error);

    // L10 任一方不愿意 → declined，双方信箱都不出现微信号
    const exNo = await webMemberLib.exchangeWechat(lprof("zzt-l-m2"), false);
    const afterNo = await db.select().from(schema.matches).where(eq(schema.matches.id, lp2id));
    const w2Inbox = await db.select().from(schema.webMessages).where(andL(eq(schema.webMessages.fromProfileId, lid["zzt-l-w2"]), eq(schema.webMessages.notify, 1)));
    assert("L10 一方不愿意 → declined 且不泄露", exNo.ok === true && afterNo[0].state === "declined" && !w2Inbox.some((m) => (m.content ?? "").includes("微信号是")), exNo.ok ? "" : exNo.error);

    // L11 同城配对调换微信接口 → 拒绝
    await db.update(schema.matches).set({ state: "sent" }).where(eq(schema.matches.id, lp4id));
    const exCity = await webMemberLib.exchangeWechat(lprof("zzt-l-m4"), true);
    assert("L11 同城配对不能交换微信（应走正常约会流程）", exCity.ok === false && (exCity.error ?? "").includes("同一城市"), exCity.ok ? "" : exCity.error);

    // L11b 同城配对的周五提醒仍是「要不要见面」版本（回归）
    await notifyLib.runDailyTriggers(lprof("zzt-l-m4"));
    const friMsgSameCity = await db.select().from(schema.webMessages).where(andL(eq(schema.webMessages.fromProfileId, lid["zzt-l-m4"]), eq(schema.webMessages.tag, "fri-confirm")));
    assert("L11b 同城配对周五提醒文案不变", friMsgSameCity.length === 1 && (friMsgSameCity[0].content ?? "").includes("想和 TA 见面吗"), friMsgSameCity[0]?.content?.slice(0, 30));

    // L12 周末自动不交换：模拟周六、双方都没表态 → declined（且考虑换微信表态，不能误伤）
    const autoDeclined = await webMemberLib.myActiveMatch(lprof("zzt-l-m5"));
    const lp5row = await db.select().from(schema.matches).where(eq(schema.matches.id, lp5id));
    assert("L12 周末未表态自动视为不交换", autoDeclined?.state === "declined" && lp5row[0].state === "declined");

    // L13 后台消息查看：纸条/对话/通知三类都在，分类与双方姓名正确
    const msgsAll = await call("adminMessages", { kind: "all", limit: 500 }, undefined, adminAuth);
    const noteRow = (msgsAll.ok ? msgsAll.data : []).find((m: { content: string }) => m.content === "你好呀，周末见？") as { category: string; fromName: string; toName: string } | undefined;
    const notifyRow = (msgsAll.ok ? msgsAll.data : []).find((m: { content: string }) => m.content.includes("微信号是：zzt_l_w1_wx")) as { category: string; toName: string } | undefined;
    assert("L13 后台能看到纸条与系统通知（分类+姓名）", msgsAll.ok && noteRow?.category === "note" && noteRow.fromName === `${P}甲` && notifyRow?.category === "notify" && notifyRow.toName === `${P}埃男一`,
      msgsAll.ok ? `note=${noteRow?.category}/${noteRow?.fromName} notify=${notifyRow?.category}` : `${msgsAll.code} ${msgsAll.message}`);
    const msgsNoteOnly = await call("adminMessages", { kind: "note", limit: 500 }, undefined, adminAuth);
    assert("L14 类别筛选：kind=note 只返回纸条", msgsNoteOnly.ok && msgsNoteOnly.data.length > 0 && msgsNoteOnly.data.every((m: { category: string }) => m.category === "note"));
    const msgsByUser = await call("adminMessages", { kind: "all", profileId: lid["zzt-l-m1"], limit: 500 }, undefined, adminAuth);
    assert("L15 按用户筛选：只含与该用户相关的消息", msgsByUser.ok && msgsByUser.data.length > 0 && msgsByUser.data.every((m: { fromName: string; toName: string }) => m.fromName === `${P}埃男一` || m.toName === `${P}埃男一`));
    const msgsNoAuth = await call("adminMessages", { kind: "all" });
    assert("L16 未登录管理员 → UNAUTHORIZED", !msgsNoAuth.ok && msgsNoAuth.code === "UNAUTHORIZED");

    // ============ M. staging 人工验收门禁 ============
    console.log("M. staging 人工验收门禁");
    const oldTzEnv = process.env.TZ_ENV;
    const oldApprovalFile = process.env.STAGING_APPROVAL_FILE;
    const oldStagingUser = process.env.STAGING_USERNAME;
    const oldStagingPassword = process.env.STAGING_PASSWORD;
    const approvalTestFile = `/tmp/tz-deploy-approval-${process.pid}.json`;
    process.env.TZ_ENV = "staging";
    process.env.STAGING_APPROVAL_FILE = approvalTestFile;
    process.env.STAGING_USERNAME = "reviewer";
    process.env.STAGING_PASSWORD = "staging-test-password";
    const healthWithoutLogin = await app.fetch(new Request("http://test.local/api/health"));
    assert("M0a staging 健康检查无需登录", healthWithoutLogin.status === 200);
    const apiWithoutLogin = await app.fetch(new Request("http://test.local/api/deploy-approval"));
    assert("M0b staging 业务 API 未登录返回 401 且无 Basic 弹窗头", apiWithoutLogin.status === 401 && !apiWithoutLogin.headers.has("www-authenticate"));
    const wrongLogin = await app.fetch(new Request("http://test.local/api/staging-auth/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "reviewer", password: "wrong" }),
    }));
    assert("M0c staging 错误密码不能登录", wrongLogin.status === 401);
    const stagingLogin = await app.fetch(new Request("http://test.local/api/staging-auth/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "reviewer", password: "staging-test-password" }),
    }));
    const stagingCookie = stagingLogin.headers.get("set-cookie")?.split(";")[0] ?? "";
    stagingTestCookie = stagingCookie;
    assert("M0d staging 正确密码签发 HttpOnly 会话", stagingLogin.status === 200 && stagingCookie.startsWith("tz_staging_session=") && stagingLogin.headers.get("set-cookie")?.toLowerCase().includes("httponly"));
    const approvalGet = async () => app.fetch(new Request("http://test.local/api/deploy-approval", { headers: { cookie: stagingCookie } }));
    const approvalPost = (body: unknown, withSession = true) => app.fetch(new Request("http://test.local/api/deploy-approval", {
      method: "POST",
      headers: { "content-type": "application/json", ...(withSession ? { cookie: stagingCookie } : {}) },
      body: JSON.stringify(body),
    }));
    const initialApproval = await (await approvalGet()).json() as any;
    assert("M1 staging 返回当前构建且初始未验收", initialApproval.ok && initialApproval.buildHash && initialApproval.currentApproved === false);
    assert("M2 没有站内会话不能验收", (await approvalPost({ buildHash: initialApproval.buildHash, approvedBy: "测试员", confirmed: true }, false)).status === 401);
    assert("M3 旧构建哈希不能验收当前版本", (await approvalPost({ buildHash: "stale-build", approvedBy: "测试员", confirmed: true })).status === 409);
    const approvedRes = await approvalPost({ buildHash: initialApproval.buildHash, approvedBy: "测试员", confirmed: true, note: "自动回归" });
    const approvedBody = await approvedRes.json() as any;
    assert("M4 当前版本可写入带身份和时间的验收记录", approvedRes.status === 200 && approvedBody.approval?.buildHash === initialApproval.buildHash && approvedBody.approval?.authUser === "reviewer" && !Number.isNaN(Date.parse(approvedBody.approval?.approvedAt)));
    const afterApproval = await (await approvalGet()).json() as any;
    assert("M5 验收后当前版本状态为已通过", afterApproval.currentApproved === true && afterApproval.approval?.approvedBy === "测试员" && afterApproval.history?.[0]?.note === "自动回归" && afterApproval.history?.[0]?.buildHash === initialApproval.buildHash && !Number.isNaN(Date.parse(afterApproval.history?.[0]?.approvedAt)));
    process.env.TZ_ENV = "prod";
    assert("M6 生产环境不开放验收接口", (await approvalGet()).status === 404);
    if (oldTzEnv === undefined) delete process.env.TZ_ENV; else process.env.TZ_ENV = oldTzEnv;
    if (oldApprovalFile === undefined) delete process.env.STAGING_APPROVAL_FILE; else process.env.STAGING_APPROVAL_FILE = oldApprovalFile;
    if (oldStagingUser === undefined) delete process.env.STAGING_USERNAME; else process.env.STAGING_USERNAME = oldStagingUser;
    if (oldStagingPassword === undefined) delete process.env.STAGING_PASSWORD; else process.env.STAGING_PASSWORD = oldStagingPassword;
    fs.rmSync(approvalTestFile, { force: true });
    fs.rmSync(`${approvalTestFile}.history.json`, { force: true });

    // ============ N. 自助注册 / 持续参与 / 保留同桌 / 时间线 ============
    console.log("N. 自助注册 · 持续参与 · 保留同桌 · 时间线");
    const regPhone1 = "13897000041";
    const regPhone2 = "13897000042";
    const regPassword1 = "register41a";
    const regPassword2 = "register42b";
    const weakRegister = await call("memberRegisterPassword", { name: `${P}新用户一`, phone: regPhone1, password: "12345678", passwordAgain: "12345678" });
    assert("N1 自助注册拒绝纯数字弱密码", !weakRegister.ok && weakRegister.code === "BAD_REQUEST");
    const mismatchRegister = await call("memberRegisterPassword", { name: `${P}新用户一`, phone: regPhone1, password: regPassword1, passwordAgain: `${regPassword1}x` });
    assert("N2 自助注册拒绝两次密码不一致", !mismatchRegister.ok && mismatchRegister.code === "BAD_REQUEST");
    const register1 = await call("memberRegisterPassword", { name: `${P}新用户一`, phone: regPhone1, password: regPassword1, passwordAgain: regPassword1 });
    const register2 = await call("memberRegisterPassword", { name: `${P}新用户二`, phone: regPhone2, password: regPassword2, passwordAgain: regPassword2 });
    const cookieN1 = register1.headers?.get("set-cookie")?.split(";")[0] ?? "";
    const cookieN2 = register2.headers?.get("set-cookie")?.split(";")[0] ?? "";
    assert("N3 两名新用户可用姓名、手机号和双次密码注册", register1.ok && register1.data.created === true && register2.ok && register2.data.created === true);
    const meN1 = await call("memberMe", undefined, cookieN1, "POST");
    assert("N4 注册成功即签发登录态并自动登录", cookieN1.startsWith("member_session=") && meN1.ok && meN1.data.profile.name === `${P}新用户一` && meN1.data.profile.phone === regPhone1);
    const duplicateRegister = await call("memberRegisterPassword", { name: `${P}甲`, phone: PH.A, password: "brandnew88", passwordAgain: "brandnew88" });
    assert("N5 重复手机号注册返回 CONFLICT，不覆盖已有账号", !duplicateRegister.ok && duplicateRegister.code === "CONFLICT");
    assert("N6 重复注册后原密码保持不变", await credLib.verifyPassword(PH.A, "newpass99") === true);
    assert("N7 重复注册提交的新密码不能登录旧账号", (await call("memberLoginPassword", { name: `${P}甲`, phone: PH.A, password: "brandnew88" })).code === "UNAUTHORIZED");

    const oldParticipationWeek = enrollLib.isoWeekKey(new Date(Date.now() - 21 * 86400000));
    assert("N8 上周及更早主动参加者后续周默认继续参与", botStoreLib.participatesThisWeek(JSON.stringify({ participate: true, weekKey: oldParticipationWeek }), week) === true);
    assert("N9 主动退出后后续周保持退出", botStoreLib.participatesThisWeek(JSON.stringify({ participate: false, weekKey: oldParticipationWeek }), week) === false);

    const timelineBase = { state: "sent", reason: "测试", manReply: null, womanReply: null, dateMerchantId: null, dateTimeSlot: null };
    const mondayTimeline = webMemberLib.buildMatchTimeline(new Date("2026-10-26T00:00:00Z"), null, false);
    const fridayTimeline = webMemberLib.buildMatchTimeline(new Date("2026-10-30T00:00:00Z"), { ...timelineBase, state: "dating", manReply: "yes", womanReply: "yes", dateMerchantId: 1 }, false);
    const saturdayTimeline = webMemberLib.buildMatchTimeline(new Date("2026-10-31T00:00:00Z"), { ...timelineBase, state: "dating", dateMerchantId: 1 }, false);
    assert("N10 周一周二时间线提供回访入口并确认本周安排", mondayTimeline.currentStage === 0 && mondayTimeline.action === "review" && mondayTimeline.secondaryAction === "date" && mondayTimeline.steps[0].title.includes("回访") && mondayTimeline.steps[0].status === "current" && mondayTimeline.steps[1].status === "upcoming");
    assert("N11 周五地点定案后时间线引导不限量小纸条", fridayTimeline.currentStage === 2 && fridayTimeline.action === "chat" && fridayTimeline.currentText.includes("不限量") && fridayTimeline.steps[0].status === "done");
    assert("N12 周末只显示见面，不提供回访链接", saturdayTimeline.currentStage === 3 && saturdayTimeline.action === "chat" && !saturdayTimeline.steps[3].title.includes("回访") && saturdayTimeline.steps.slice(0, 3).every((s) => s.status === "done"));
    const sundayWithoutDate = webMemberLib.buildMatchTimeline(new Date("2026-11-01T00:00:00Z"), null, false);
    assert("N12b 周末无约会时也不显示回访链接", sundayWithoutDate.action === null && sundayWithoutDate.currentText.includes("周一、周二"));

    const nProfiles = await db.select().from(schema.profiles).where(inArray(schema.profiles.phone, [regPhone1, regPhone2]));
    const n1Profile = nProfiles.find((p) => p.phone === regPhone1)!;
    const n2Profile = nProfiles.find((p) => p.phone === regPhone2)!;
    await db.insert(schema.matches).values({ weekKey: prevWeek, manProfileId: n1Profile.id, womanProfileId: n2Profile.id, state: "sent", reason: `${P}保留同桌来源` });
    process.env.BOT_FORCE_PHASE = "feedback";
    const keepOne = await call("memberSetKeepLastMatch", { keep: true }, cookieN1);
    const retainedLib = await import("../api/lib/retention");
    const oneSideRetained = await retainedLib.ensureMutualRetainedMatches(week);
    const oneSideRows = await db.select().from(schema.matches).where(andK(eq(schema.matches.weekKey, week), eq(schema.matches.manProfileId, n1Profile.id), eq(schema.matches.womanProfileId, n2Profile.id)));
    assert("N13 周一周二可选择保留上周同桌", keepOne.ok && keepOne.data.ok === true);
    const changeRetainedChoice = await call("memberSetKeepLastMatch", { keep: false }, cookieN1);
    assert("N13b 保留同桌选择提交后不能更改", changeRetainedChoice.ok && changeRetainedChoice.data.ok === false && changeRetainedChoice.data.error.includes("不能更改"));
    assert("N14 只有单方选择时不生成本周配对", oneSideRetained.ids.size === 0 && oneSideRows.length === 0);
    const keepTwo = await call("memberSetKeepLastMatch", { keep: true }, cookieN2);
    const bothStatus = await call("memberMatchInfo", undefined, cookieN1);
    assert("N15 双方选择状态对双方可见", keepTwo.ok && keepTwo.data.ok === true && bothStatus.ok && bothStatus.data.retainLast.hasChosen === true && bothStatus.data.retainLast.myChoice === true && bothStatus.data.retainLast.partnerChoice === true && bothStatus.data.retainLast.mutual === true);
    await retainedLib.ensureMutualRetainedMatches(week);
    await retainedLib.ensureMutualRetainedMatches(week);
    const retainedRows = await db.select().from(schema.matches).where(andK(eq(schema.matches.weekKey, week), eq(schema.matches.manProfileId, n1Profile.id), eq(schema.matches.womanProfileId, n2Profile.id)));
    assert("N16 双方选择后只生成一条保留同桌配对，重复执行幂等", retainedRows.length === 1 && retainedRows[0].reason === retainedLib.RETAINED_MATCH_REASON);
    assert("N17 双方选择保留后直接 sent 可见，无需管理员确认", retainedRows[0]?.state === "sent");
    const retainedInfo = await call("memberMatchInfo", undefined, cookieN1);
    assert("N18 保留同桌立即可见且纸条不限量", retainedInfo.ok && retainedInfo.data.match?.id === retainedRows[0].id && retainedInfo.data.unlimitedNotes === true && retainedInfo.data.unlimitedReason === "retained");
    const retainedNote1 = await call("memberSendNote", { text: "继续和上周同桌聊天的第一条" }, cookieN1);
    const retainedNote2 = await call("memberSendNote", { text: "继续和上周同桌聊天的第二条" }, cookieN1);
    assert("N19 保留同桌当天可连续递两张小纸条", retainedNote1.ok && retainedNote1.data.ok === true && retainedNote2.ok && retainedNote2.data.ok === true);
    const conflictingPhoneUpdate = await call("memberUpdate", { phone: PH.A }, cookieN1);
    const [phoneAfterConflict] = await db.select().from(schema.profiles).where(eq(schema.profiles.id, n1Profile.id));
    assert("N20 换绑已注册手机号整体拒绝，资料和双方密码均不变", !conflictingPhoneUpdate.ok && conflictingPhoneUpdate.code === "CONFLICT" && phoneAfterConflict.phone === regPhone1 && await credLib.verifyPassword(regPhone1, regPassword1) === true && await credLib.verifyPassword(PH.A, "newpass99") === true);

    // 保留配对与手动配对的边界：不同组合手动优先；取消后立即促成；同组合手动待发送直接发布。
    const keepPrefs = (partnerId: number) => JSON.stringify({ participate: true, weekKey: week, keepLastMatch: { weekKey: week, partnerId, keep: true } });
    await db.update(schema.profiles).set({ datePrefs: keepPrefs(kid["zzt-k-w2"]) }).where(eq(schema.profiles.id, kid["zzt-k-m2"]));
    await db.update(schema.profiles).set({ datePrefs: keepPrefs(kid["zzt-k-m2"]) }).where(eq(schema.profiles.id, kid["zzt-k-w2"]));
    await db.insert(schema.matches).values({ weekKey: prevWeek, manProfileId: kid["zzt-k-m2"], womanProfileId: kid["zzt-k-w2"], state: "done", reason: `${P}保留来源二` });
    const differentManual = await db.insert(schema.matchPairs).values({ weekKey: week, leftSession: "zzt-k-m2", rightSession: "zzt-k-w1", note: `${P}不同组合手动优先` });
    await reconcileLib.reconcileManualPairs(week);
    await retainedLib.ensureMutualRetainedMatches(week);
    const blockedRetained = await db.select().from(schema.matches).where(andK(eq(schema.matches.weekKey, week), eq(schema.matches.manProfileId, kid["zzt-k-m2"]), eq(schema.matches.womanProfileId, kid["zzt-k-w2"])));
    assert("N21 双方保留但存在不同组合手动配对时仍由手动优先", blockedRetained.length === 0);
    const removedDifferent = await call("removePair", { id: Number(differentManual[0].insertId) }, undefined, adminAuth);
    const regenerated = await db.select().from(schema.matches).where(andK(eq(schema.matches.weekKey, week), eq(schema.matches.manProfileId, kid["zzt-k-m2"]), eq(schema.matches.womanProfileId, kid["zzt-k-w2"])));
    assert("N22 取消不同组合手动配对后立即生成可见保留配对", removedDifferent.ok && regenerated.length === 1 && regenerated[0].state === "sent" && regenerated[0].reason === retainedLib.RETAINED_MATCH_REASON);

    await db.update(schema.profiles).set({ datePrefs: keepPrefs(kid["zzt-k-w1"]) }).where(eq(schema.profiles.id, kid["zzt-k-m1"]));
    await db.update(schema.profiles).set({ datePrefs: keepPrefs(kid["zzt-k-m1"]) }).where(eq(schema.profiles.id, kid["zzt-k-w1"]));
    await db.insert(schema.matchPairs).values({ weekKey: week, leftSession: "zzt-k-m1", rightSession: "zzt-k-w1", note: `${P}同组合手动` });
    await reconcileLib.reconcileManualPairs(week);
    await retainedLib.ensureMutualRetainedMatches(week);
    const sameManualPublished = await db.select().from(schema.matches).where(andK(eq(schema.matches.weekKey, week), eq(schema.matches.manProfileId, kid["zzt-k-m1"]), eq(schema.matches.womanProfileId, kid["zzt-k-w1"])));
    assert("N23 双方保留遇同组合手动待发送时直接发布且不重复", sameManualPublished.length === 1 && sameManualPublished[0].state === "sent" && sameManualPublished[0].reason === retainedLib.RETAINED_MATCH_REASON);

    const oldDsResult = await dsMatchLib.getSetting(dsMatchLib.DS_RESULT_KEY);
    await dsMatchLib.setSetting(dsMatchLib.DS_RESULT_KEY, JSON.stringify({ weekKey: week, ranAt: new Date().toISOString(), eligibleCount: 0, globalSum: 0, droppedDuplicates: [], skippedCount: { 配对过: 0, 异地: 0, 同班: 0, 时间无交集: 0, 地点无交集: 0 }, scoringFailures: [], globalPairs: [], localMen: [], localWomen: [], unmatchedMen: [], unmatchedWomen: [] }));
    const retainedResult = await call("dsMatchResult", undefined, undefined, adminAuth);
    assert("N24 后台结果独立展示保留配对且不混入 AI 配对", retainedResult.ok && retainedResult.data.globalPairs.length === 0 && retainedResult.data.retainedPairs.some((p: any) => p.man === `${P}凯男一` && p.woman === `${P}凯女一`) && retainedResult.data.retainedPairs.some((p: any) => p.man === `${P}凯男二` && p.woman === `${P}凯女二`));
    const oldWeekArchive = await dsMatchLib.getSetting(`${dsMatchLib.DS_RESULT_WEEK_PREFIX}${week}`);
    await db.delete(schema.settings).where(inArray(schema.settings.key, [dsMatchLib.DS_RESULT_KEY, `${dsMatchLib.DS_RESULT_WEEK_PREFIX}${week}`]));
    const withoutAiArchive = await call("dsMatchResult", undefined, undefined, adminAuth);
    assert("N25 没有 AI 归档也独立显示保留配对和实际配对", withoutAiArchive.ok && withoutAiArchive.data.hasAiResult === false && withoutAiArchive.data.retainedPairs.some((p: any) => p.matchId === retainedRows[0].id) && withoutAiArchive.data.actualPairs.some((p: any) => p.matchId === retainedRows[0].id && p.state === "sent"));
    const historicalActual = await call("dsMatchResult", { weekKey: prevWeek }, undefined, adminAuth);
    const actualWeeks = await call("dsMatchWeeks", undefined, undefined, adminAuth);
    assert("N26 历史结果读实际配对且实际记录周可切换", historicalActual.ok && historicalActual.data.actualPairs.some((p: any) => p.man === `${P}新用户一` && p.woman === `${P}新用户二` && p.state === "sent") && actualWeeks.ok && actualWeeks.data.weeks.includes(prevWeek));
    const priorityProfiles = await db.select().from(schema.profiles).where(inArray(schema.profiles.id, [n1Profile.id, n2Profile.id]));
    const retainedLocks = await retainedLib.ensureMutualRetainedMatches(week);
    const retainedCandidates = dsMatchLib.filterAiMatchRows(priorityProfiles, week, new Set(), retainedLocks.ids);
    const manualCandidates = dsMatchLib.filterAiMatchRows(priorityProfiles, week, new Set([n1Profile.id, n2Profile.id]), new Set());
    assert("N27 手动与双方保留用户在 AI 候选池中均为零", retainedCandidates.length === 0 && manualCandidates.length === 0);
    if (oldDsResult === null) await db.delete(schema.settings).where(eq(schema.settings.key, dsMatchLib.DS_RESULT_KEY));
    else await dsMatchLib.setSetting(dsMatchLib.DS_RESULT_KEY, oldDsResult);
    if (oldWeekArchive !== null) await dsMatchLib.setSetting(`${dsMatchLib.DS_RESULT_WEEK_PREFIX}${week}`, oldWeekArchive);
    delete process.env.BOT_FORCE_PHASE;

    // ============ O. 时间模拟环境边界（只操作本地测试账号） ============
    console.log("O. staging 可模拟 · prod 硬拒绝 · 业务数据保留");
    const { cstDayKey: cstDayKeyLib } = await import("../api/lib/smsMatch");
    process.env.TZ_ENV = "staging";
    const simNoHeader = await call("memberSimStart", undefined, cookieN1);
    assert("O1 staging 缺少模拟请求头也不能开启", simNoHeader.ok && simNoHeader.data.ok === false);
    const simStart = await call("memberSimStart", undefined, cookieN1, undefined, { "x-tz-sim": "1" });
    assert("O2 simDate 为空时可通过接口开启模拟，不依赖预置数据", simStart.ok && simStart.data.ok === true && simStart.data.simDate === cstDayKeyLib());
    const simInfo = await call("memberMatchInfo", undefined, cookieN1, undefined, { "x-tz-sim": "1" });
    assert("O3 staging 会员信息使用已开启的模拟日期", simInfo.ok && simInfo.data.sim?.date === simStart.data.simDate);
    const simNext = await call("memberSimNextDay", undefined, cookieN1, undefined, { "x-tz-sim": "1" });
    assert("O4 staging 可进入下一天", simNext.ok && simNext.data.ok === true && simNext.data.simDate > simStart.data.simDate);
    const { stagingAdminNow } = await import("../api/lib/stagingAdminTime");
    const stagingAdminTime = await stagingAdminNow(new Request("http://test.local", { headers: { "x-tz-sim": "1" } }));
    const expectedSimTime = new Date(`${simNext.data.simDate}T12:00:00+08:00`);
    assert("O4e staging 管理员配对与会员使用同一模拟周", enrollLib.isoWeekKey(stagingAdminTime) === enrollLib.isoWeekKey(expectedSimTime));
    const notesBeforeReset = await db.select().from(schema.webMessages).where(eq(schema.webMessages.fromProfileId, n1Profile.id));
    const matchBeforeReset = await db.select().from(schema.matches).where(eq(schema.matches.id, retainedRows[0].id));
    const simReset = await call("memberSimReset", undefined, cookieN1, undefined, { "x-tz-sim": "1" });
    const notesAfterReset = await db.select().from(schema.webMessages).where(eq(schema.webMessages.fromProfileId, n1Profile.id));
    const matchAfterReset = await db.select().from(schema.matches).where(eq(schema.matches.id, retainedRows[0].id));
    assert("O5 回到本周二只改时间，不删除纸条或清空配对", simReset.ok && simReset.data.ok === true && notesAfterReset.length === notesBeforeReset.length && matchAfterReset[0]?.state === matchBeforeReset[0]?.state && matchAfterReset[0]?.reason === matchBeforeReset[0]?.reason);
    process.env.TZ_ENV = "prod";
    const prodStart = await call("memberSimStart", undefined, cookieN1, undefined, { "x-tz-sim": "1" });
    const prodNext = await call("memberSimNextDay", undefined, cookieN1, undefined, { "x-tz-sim": "1" });
    const prodReset = await call("memberSimReset", undefined, cookieN1, undefined, { "x-tz-sim": "1" });
    assert("O6 prod 即使伪造模拟请求头也拒绝全部模拟写接口", prodStart.data?.ok === false && prodNext.data?.ok === false && prodReset.data?.ok === false);
    const prodInfo = await call("memberMatchInfo", undefined, cookieN1, undefined, { "x-tz-sim": "1" });
    assert("O7 prod 即使账号存在 simDate 也始终按真实时间", prodInfo.ok && prodInfo.data.sim === null);
    if (oldTzEnv === undefined) delete process.env.TZ_ENV; else process.env.TZ_ENV = oldTzEnv;

    // ============ 收尾 ============
    console.log("\n============================");
    console.log(`${passed} 通过, ${failed} 失败`);
    if (failures.length) console.log("失败项:", failures.join(" | "));
  } finally {
    await cleanup();
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
