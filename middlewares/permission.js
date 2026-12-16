/**
 * 权限验证中间件
 */
const { response } = require('../utils');
const logger = require('../config/logger');
const db = require('../models');

/**
 * 权限验证中间件
 * @param {String|String[]} permissionCode - 权限代码；传数组时满足任意一个即可
 * @returns {Function} Express中间件
 */
const permission = (permissionCode) => {
  const codes = Array.isArray(permissionCode) ? permissionCode : [permissionCode];
  return async (req, res, next) => {
    try {
      const adminId = req.userId;
      
      if (!adminId) {
        return response.unauthorized(res, '请先登录');
      }
      
      // 查询管理员信息
      const admin = await db.Administrator.findByPk(adminId, {
        include: [
          {
            model: db.Role,
            as: 'role',
            include: [
              {
                model: db.Permission,
                as: 'permissions',
                through: { attributes: [] }
              }
            ]
          }
        ]
      });
      
      if (!admin) {
        return response.unauthorized(res, '账号不存在或已被删除，请重新登录');
      }

      // 账号存在性与禁用状态在 adminAuth 已校验过，这里是纵深防御：
      // 万一将来有路由漏挂 adminAuth，也不会让禁用账号通过。
      // 与 adminAuth 一致返回 401，前端才会清理登录态而不是只弹提示。
      if (admin.status === 0) {
        return response.unauthorized(res, '账号已被禁用，请联系管理员');
      }
      
      // 超级管理员拥有所有权限
      if (admin.role && admin.role.id === 1) {
        return next();
      }
      
      // 检查权限
      if (!admin.role || !admin.role.permissions) {
        return response.forbidden(res, '无权限访问');
      }
      
      const hasPermission = admin.role.permissions.some(
        p => codes.includes(p.code)
      );

      if (!hasPermission) {
        logger.warn(`Permission denied: ${admin.username} attempted to access ${codes.join(' | ')}`);
        return response.forbidden(res, '无权限访问');
      }
      
      next();
    } catch (err) {
      logger.error(`Permission middleware error: ${err.message}`);
      return response.serverError(res, '权限验证失败');
    }
  };
};

module.exports = permission;
