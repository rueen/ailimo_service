/**
 * 统一错误处理中间件
 */
const logger = require('../config/logger');
const { response } = require('../utils');

/**
 * 404错误处理
 */
const notFound = (req, res, next) => {
  logger.warn(`404 Not Found: ${req.method} ${req.originalUrl}`);
  return response.notFound(res, '请求的资源不存在');
};

/**
 * 全局错误处理
 */
const errorHandler = (err, req, res, next) => {
  logger.error(`Error: ${err.message}\nStack: ${err.stack}`);
  
  // Sequelize错误
  if (err.name === 'SequelizeValidationError') {
    const messages = err.errors.map(e => e.message).join(', ');
    return response.badRequest(res, messages);
  }
  
  if (err.name === 'SequelizeUniqueConstraintError') {
    return response.badRequest(res, '数据已存在');
  }
  
  if (err.name === 'SequelizeDatabaseError') {
    return response.serverError(res, '数据库操作失败');
  }

  // 外键约束错误：不要把库名、表名、约束名原样返回前端
  //
  // 父表/子表两个方向的含义完全不同，文案必须分开：
  //   reltype='parent'（errno 1451）：要删/改的记录仍被其他表引用
  //   reltype='child' （errno 1452）：要写入的记录引用了不存在的父记录
  // Sequelize 已在 MySQL 方言里按 errno 填好 reltype，直接用即可。
  if (err.name === 'SequelizeForeignKeyConstraintError') {
    logger.warn(`Foreign key constraint violated: reltype=${err.reltype || '-'}, table=${err.table || '-'}, ${err.message}`);
    if (err.reltype === 'child') {
      return response.badRequest(res, '关联的数据不存在，请刷新后重试');
    }
    return response.badRequest(res, '该记录被其他数据引用，无法执行此操作');
  }
  
  // JWT错误
  if (err.name === 'JsonWebTokenError') {
    return response.unauthorized(res, 'Token无效');
  }
  
  if (err.name === 'TokenExpiredError') {
    return response.unauthorized(res, 'Token已过期');
  }
  
  // Multer错误（文件上传）
  if (err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return response.badRequest(res, '文件大小超出限制');
    }
    return response.badRequest(res, '文件上传失败');
  }
  
  // 默认错误
  const message = err.message || '服务器内部错误';
  const code = err.code || 500;
  
  return response.error(res, message, code);
};

module.exports = {
  notFound,
  errorHandler
};
