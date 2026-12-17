/**
 * 管理端实验代操作控制器
 */
const experimentService = require('../../services/admin/experimentService');
const { response } = require('../../utils');

// ==================== 实验操作订单管理 ====================

/**
 * 获取实验操作订单列表
 */
const getOperationList = async (req, res, next) => {
  try {
    const result = await experimentService.getOperationList(req.query);
    return response.paginate(
      res, 
      result.list, 
      result.total, 
      result.page, 
      result.pageSize
    );
  } catch (err) {
    next(err);
  }
};

/**
 * 获取实验操作订单详情
 */
const getOperationDetail = async (req, res, next) => {
  try {
    const operation = await experimentService.getOperationDetail(req.params.id);
    return response.success(res, operation);
  } catch (err) {
    next(err);
  }
};

/**
 * 创建实验操作订单
 */
const createOperation = async (req, res, next) => {
  try {
    const operation = await experimentService.createOperation(req.body, req.userId);
    return response.success(res, operation, '创建成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 更新实验操作订单
 */
const updateOperation = async (req, res, next) => {
  try {
    await experimentService.updateOperation(req.params.id, req.body, req.userId);
    return response.success(res, null, '更新成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 实验代操作报价
 */
const quoteOperation = async (req, res, next) => {
  try {
    const quote = await experimentService.quoteOperation(req.body);
    return response.success(res, quote);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取订单价格日志
 */
const getOperationPriceLogs = async (req, res, next) => {
  try {
    const logs = await experimentService.getOperationPriceLogs(req.params.id);
    return response.success(res, logs);
  } catch (err) {
    next(err);
  }
};

/**
 * 获取操作价格列表
 */
const getExperimentPriceList = async (req, res, next) => {
  try {
    const result = await experimentService.getExperimentPriceList(req.query);
    return response.paginate(res, result.list, result.total, result.page, result.pageSize);
  } catch (err) {
    next(err);
  }
};

/**
 * 新增操作价格
 */
const createExperimentPrice = async (req, res, next) => {
  try {
    const price = await experimentService.createExperimentPrice(req.body);
    return response.success(res, price, '创建成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 更新操作价格
 */
const updateExperimentPrice = async (req, res, next) => {
  try {
    await experimentService.updateExperimentPrice(req.params.id, req.body);
    return response.success(res, null, '更新成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 删除操作价格
 */
const deleteExperimentPrice = async (req, res, next) => {
  try {
    await experimentService.deleteExperimentPrice(req.params.id);
    return response.success(res, null, '删除成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 审核实验操作订单
 */
const auditOperation = async (req, res, next) => {
  try {
    const { status, reject_reason, handler_id } = req.body;
    await experimentService.auditOperation(
      req.params.id, 
      Number(status), 
      reject_reason, 
      handler_id, 
      req.userId
    );
    return response.success(
      res, 
      null, 
      status == 1 ? '审核通过' : '审核拒绝'
    );
  } catch (err) {
    next(err);
  }
};

/**
 * 批量审核实验操作订单
 */
const batchAuditOperations = async (req, res, next) => {
  try {
    const { ids, status, reject_reason, handler_id } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return response.badRequest(res, '请提供要审核的订单ID列表');
    }
    const result = await experimentService.batchAuditOperations(
      ids,
      Number(status),
      reject_reason,
      handler_id,
      req.userId
    );
    return response.success(res, result, `批量审核完成，成功 ${result.success_count} 条`);
  } catch (err) {
    next(err);
  }
};

/**
 * 完成实验操作订单
 */
const completeOperation = async (req, res, next) => {
  try {
    await experimentService.completeOperation(req.params.id);
    return response.success(res, null, '订单已完成');
  } catch (err) {
    next(err);
  }
};

/**
 * 取消实验操作订单
 */
const cancelOperation = async (req, res, next) => {
  try {
    await experimentService.cancelOperation(req.params.id);
    return response.success(res, null, '订单已取消');
  } catch (err) {
    next(err);
  }
};

// ==================== 操作内容管理 ====================

/**
 * 获取操作内容列表
 */
const getOperationContentList = async (req, res, next) => {
  try {
    const { page, pageSize, name } = req.query;
    const result = await experimentService.getOperationContentList({
      page,
      pageSize,
      name
    });
    return response.success(res, result);
  } catch (err) {
    next(err);
  }
};

/**
 * 创建操作内容
 */
const createOperationContent = async (req, res, next) => {
  try {
    const { name } = req.body;
    const content = await experimentService.createOperationContent(name);
    return response.success(res, content, '创建成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 更新操作内容
 */
const updateOperationContent = async (req, res, next) => {
  try {
    const { name } = req.body;
    await experimentService.updateOperationContent(req.params.id, name);
    return response.success(res, null, '更新成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 删除操作内容
 */
const deleteOperationContent = async (req, res, next) => {
  try {
    await experimentService.deleteOperationContent(req.params.id);
    return response.success(res, null, '删除成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 获取操作内容选项列表（用于下拉选择）
 */
const getOperationContentOptions = async (req, res, next) => {
  try {
    const options = await experimentService.getOperationContentOptions();
    return response.success(res, options);
  } catch (err) {
    next(err);
  }
};

// ==================== 时间段管理 ====================

/**
 * 获取时间段列表
 */
const getTimeSlotList = async (req, res, next) => {
  try {
    const { status } = req.query;
    const list = await experimentService.getTimeSlotList(status);
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

/**
 * 创建时间段
 */
const createTimeSlot = async (req, res, next) => {
  try {
    const {
      start_time,
      end_time,
      description,
      sort_order,
      status,
      weekday_charge_type,
      weekday_fee,
      weekday_hourly_rate,
      weekend_charge_type,
      weekend_fee,
      weekend_hourly_rate
    } = req.body;

    if (!start_time || !end_time) {
      return response.badRequest(res, '开始时间和结束时间不能为空');
    }

    const timeSlot = await experimentService.createTimeSlot({
      start_time,
      end_time,
      description,
      sort_order,
      status,
      weekday_charge_type,
      weekday_fee,
      weekday_hourly_rate,
      weekend_charge_type,
      weekend_fee,
      weekend_hourly_rate
    });
    return response.success(res, timeSlot, '创建成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 更新时间段
 */
const updateTimeSlot = async (req, res, next) => {
  try {
    const timeSlot = await experimentService.updateTimeSlot(req.params.id, req.body);
    return response.success(res, timeSlot, '更新成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 删除时间段
 */
const deleteTimeSlot = async (req, res, next) => {
  try {
    await experimentService.deleteTimeSlot(req.params.id);
    return response.success(res, null, '删除成功');
  } catch (err) {
    next(err);
  }
};

/**
 * 获取实验时间段选项列表（用于下拉选择）
 */
const getTimeSlotOptions = async (req, res, next) => {
  try {
    const options = await experimentService.getTimeSlotOptions();
    return response.success(res, options);
  } catch (err) {
    next(err);
  }
};

/**
 * 导出实验代操作订单列表
 */
const exportOperationList = async (req, res, next) => {
  try {
    const list = await experimentService.exportOperationList(req.query);
    return response.success(res, list);
  } catch (err) {
    next(err);
  }
};

module.exports = {
  // 订单管理
  getOperationList,
  getOperationDetail,
  quoteOperation,
  getOperationPriceLogs,
  createOperation,
  updateOperation,
  auditOperation,
  batchAuditOperations,
  completeOperation,
  cancelOperation,
  exportOperationList,
  
  // 操作内容管理
  getOperationContentList,
  getOperationContentOptions,
  createOperationContent,
  updateOperationContent,
  deleteOperationContent,
  
  // 时间段管理
  getTimeSlotList,
  getTimeSlotOptions,
  createTimeSlot,
  updateTimeSlot,
  deleteTimeSlot,

  getExperimentPriceList,
  createExperimentPrice,
  updateExperimentPrice,
  deleteExperimentPrice
};
