/**
 * 管理端认证中间件
 *
 * 在通用 JWT 校验之上，额外确认账号在库中仍然存在。
 *
 * 原因：管理员采用软删除（只写 deleted_at，行保留），而 JWT 默认有效期 7 天。
 * 若只校验签名，被删除的管理员手里的旧 token 在过期前仍可访问
 * 那些只挂了 adminAuth、没有挂 permission 的路由（如 /auth/profile、
 * 各类 /options 下拉接口），删除动作就等于没生效。
 */
const auth = require('./auth');
const db = require('../models');
const { response } = require('../utils');
const logger = require('../config/logger');

/** 基础的JWT校验 */
const jwtAuth = auth({
  userType: 'admin',
  errorMsg: '请登录管理端'
});

/**
 * 管理端认证：JWT 校验 + 账号有效性校验
 * @param {Object} req - Express请求对象
 * @param {Object} res - Express响应对象
 * @param {Function} next - 下一个中间件
 * @returns {Promise<void>}
 */
const adminAuth = (req, res, next) => {
  jwtAuth(req, res, async (err) => {
    if (err) return next(err);
    // jwtAuth 校验失败时已经写过响应，未设置 userId 时直接返回
    if (!req.userId) return;

    try {
      // paranoid 模型：已软删除的账号查不到，等价于"账号不存在或已被删除"
      const admin = await db.Administrator.findByPk(req.userId, {
        attributes: ['id', 'status']
      });

      if (!admin) {
        return response.unauthorized(res, '账号不存在或已被删除，请重新登录');
      }

      // 禁用账号也用 401 而不是 403：
      // 401 表示"这份凭证不再有效"，前端据此清理登录态并跳转登录页；
      // 403 会被前端当成"这次操作没权限"，只弹个提示，用户仍停在系统里。
      // 账号被禁用后本来也做不了任何操作，停留没有意义。
      if (admin.status === 0) {
        return response.unauthorized(res, '账号已被禁用，请联系管理员');
      }

      return next();
    } catch (error) {
      logger.error(`Admin auth check failed: ${error.message}`);
      return response.serverError(res, '身份验证失败');
    }
  });
};

module.exports = adminAuth;
