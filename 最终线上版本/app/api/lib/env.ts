import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value && process.env.NODE_ENV === "production") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value ?? "";
}

function optional(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}

export const env = {
  appId: required("APP_ID"),
  appSecret: required("APP_SECRET"),
  isProduction: process.env.NODE_ENV === "production",
  databaseUrl: required("DATABASE_URL"),
  inviteCode: optional("INVITE_CODE", "RDFZNB").toUpperCase(),
  adminPassword: optional("ADMIN_PASSWORD"),
  tencentSecretId: optional("TENCENT_SECRET_ID"),
  tencentSecretKey: optional("TENCENT_SECRET_KEY"),
  tencentSmsSdkAppId: optional("TENCENT_SMS_SDK_APP_ID"),
  tencentSmsSignName: optional("TENCENT_SMS_SIGN_NAME"),
  tencentSmsTemplateId: optional("TENCENT_SMS_TEMPLATE_ID"),
  tencentSmsNotifyTemplateId: optional("TENCENT_SMS_NOTIFY_TEMPLATE_ID"),
  tencentSmsRegion: optional("TENCENT_SMS_REGION", "ap-guangzhou"),
  aliyunAccessKeyId: optional("ALIYUN_ACCESS_KEY_ID"),
  aliyunAccessKeySecret: optional("ALIYUN_ACCESS_KEY_SECRET"),
  smsSignName: optional("SMS_SIGN_NAME"),
  smsOtpTemplate: optional("SMS_OTP_TEMPLATE"),
  smsNotifyTemplate: optional("SMS_NOTIFY_TEMPLATE"),
  // 用户照片存储：
  // - PHOTOS_DIR：本地文件系统模式的照片目录。生产环境必须指到代码目录之外
  //   （如 /opt/tongzhuo-data/photos），让代码发布与用户数据目录彻底分离。
  //   不配置时回退 <启动目录>/data/photos（本地开发的默认行为）。
  // - COS_*：配置齐全后照片改存腾讯云 COS（对象存储，S3 兼容接口），
  //   /api/photos/:file 仍由本服务代理回源，前端 URL 不变。
  photosDir: optional("PHOTOS_DIR"),
  cosBucket: optional("COS_BUCKET"),
  cosRegion: optional("COS_REGION"),
  cosSecretId: optional("COS_SECRET_ID"),
  cosSecretKey: optional("COS_SECRET_KEY"),
  // 微信月老机器人（企业微信客服 + LLM）
  wecomCorpid: optional("WECOM_CORPID"),
  wecomKfSecret: optional("WECOM_KF_SECRET"),
  wecomKfOpenid: optional("WECOM_KF_OPENID"),
  wecomToken: optional("WECOM_TOKEN"),
  wecomAesKey: optional("WECOM_AES_KEY"),
  llmApiKey: optional("LLM_API_KEY"),
  llmBaseUrl: optional("LLM_BASE_URL", "https://api.moonshot.cn/v1"),
  llmModel: optional("LLM_MODEL", "kimi-k2-0905-preview"),
  // T5 合规：字段级加密密钥 / 第三方内容安全 API（接口位预留）
  fieldEncryptionKey: optional("FIELD_ENCRYPTION_KEY"),
  contentSafetyUrl: optional("CONTENT_SAFETY_URL"),
};

export function wecomConfigured() {
  return Boolean(env.wecomCorpid && env.wecomKfSecret && env.wecomKfOpenid && env.wecomToken && env.wecomAesKey);
}

export function tencentSmsConfigured() {
  return Boolean(
    env.tencentSecretId &&
      env.tencentSecretKey &&
      env.tencentSmsSdkAppId &&
      env.tencentSmsSignName &&
      env.tencentSmsTemplateId,
  );
}

export function aliyunSmsConfigured() {
  return Boolean(env.aliyunAccessKeyId && env.aliyunAccessKeySecret && env.smsSignName && env.smsOtpTemplate);
}

export function smsConfigured() {
  return tencentSmsConfigured() || aliyunSmsConfigured();
}

/** COS 对象存储是否配置齐全（齐全则照片存 COS，否则存本地文件系统） */
export function cosConfigured() {
  return Boolean(env.cosBucket && env.cosRegion && env.cosSecretId && env.cosSecretKey);
}
