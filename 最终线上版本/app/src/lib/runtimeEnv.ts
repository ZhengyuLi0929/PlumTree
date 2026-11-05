/** 前端环境判断只认明确的 staging 域名或本地开发，不认 URL 参数。 */
export const isStagingHost = window.location.hostname.toLowerCase() === "staging.deskcupid.com";
export const isStagingLike = __STAGING_BUILD__ && (isStagingHost || import.meta.env.DEV);

/** 构建期先排除；staging 中再按域名限制，prod 产物不包含模拟请求头逻辑。 */
export const simulationEnabled = isStagingLike;
