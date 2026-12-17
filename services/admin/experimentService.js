/**
 * 管理端实验代操作服务
 */
const db = require('../../models');
const logger = require('../../config/logger');
const { Op } = require('sequelize');
const { timeSlotOnDateSql, timeSlotDateRangeSql } = require('../../utils/timeSlotQuery');
const { parseAmount } = require('../../utils/money');
const pricingService = require('../common/pricingService');
const priceLogService = require('../common/priceLogService');

/**
 * 去掉空白，空字符串视为未填写
 * @param {*} value
 * @param {Number} max
 * @returns {String|null}
 */
const normalizeText = (value, max = 200) => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
};

/**
 * 动物数量必须是 1-99999 的整数
 * @param {*} value
 * @returns {Number}
 */
const parseQuantity = (value) => {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > 99999) {
    throw new Error('动物数量必须是 1-99999 的整数');
  }
  return count;
};

/**
 * 时间段数组是否相同（忽略顺序）
 * @param {Array} left
 * @param {Array} right
 * @returns {Boolean}
 */
const sameSlots = (left, right) => {
  const normalize = (slots) => (Array.isArray(slots) ? slots : [])
    .map((item) => String(item).trim())
    .filter(Boolean)
    .sort();
  const a = normalize(left);
  const b = normalize(right);
  return a.length === b.length && a.every((item, index) => item === b[index]);
};

/**
 * 把操作费说明和加班费说明合成一条日志原因
 * @param {String|null} priceRemark
 * @param {String|null} overtimeRemark
 * @returns {String|null}
 */
const combinePriceReason = (priceRemark, overtimeRemark) => {
  const parts = [];
  if (priceRemark) parts.push(`操作费：${priceRemark}`);
  if (overtimeRemark) parts.push(`加班费：${overtimeRemark}`);
  return parts.length ? parts.join('；') : null;
};

/**
 * 规范化时间段一侧的加班标准。未用到的金额清空，必填项为空则报错。
 * @param {Number} type
 * @param {*} fee
 * @param {*} rate
 * @param {String} label
 * @returns {{ chargeType: Number, fee: Number|null, rate: Number|null }}
 */
const normalizeChargeSide = (type, fee, rate, label) => {
  const chargeType = Number(type) || pricingService.CHARGE_NONE;
  if (![
    pricingService.CHARGE_NONE,
    pricingService.CHARGE_PER_TIME,
    pricingService.CHARGE_HOURLY,
    pricingService.CHARGE_BOTH
  ].includes(chargeType)) {
    throw new Error(`${label}计费方式不正确`);
  }
  const needFee = chargeType === pricingService.CHARGE_PER_TIME || chargeType === pricingService.CHARGE_BOTH;
  const needRate = chargeType === pricingService.CHARGE_HOURLY || chargeType === pricingService.CHARGE_BOTH;
  const parsedFee = needFee ? parseAmount(fee, `${label}每次金额`) : null;
  const parsedRate = needRate ? parseAmount(rate, `${label}小时单价`) : null;
  if (needFee && parsedFee === null) throw new Error(`请填写${label}每次金额`);
  if (needRate && parsedRate === null) throw new Error(`请填写${label}小时单价`);
  return { chargeType, fee: parsedFee, rate: parsedRate };
};

/**
 * 从请求中取出时间段加班字段
 * @param {Object} data
 * @returns {Object}
 */
const buildSlotChargeFields = (data) => {
  const weekday = normalizeChargeSide(data.weekday_charge_type, data.weekday_fee, data.weekday_hourly_rate, '工作日');
  const weekend = normalizeChargeSide(data.weekend_charge_type, data.weekend_fee, data.weekend_hourly_rate, '周末');
  return {
    weekday_charge_type: weekday.chargeType,
    weekday_fee: weekday.fee,
    weekday_hourly_rate: weekday.rate,
    weekend_charge_type: weekend.chargeType,
    weekend_fee: weekend.fee,
    weekend_hourly_rate: weekend.rate
  };
};

// ==================== 实验操作订单管理 ====================

/**
 * 获取实验操作订单列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getOperationList = async (params) => {
  try {
    const {
      page = 1,
      pageSize = 10,
      user_id,
      user_name,
      user_phone,
      status,
      operation_content_id,
      animal_type_id,
      handler_id,
      reservation_date,
      start_date,
      end_date,
      order_sn,
    } = params;

    const where = {};
    if (user_id) where.user_id = user_id;
    if (status !== undefined) where.status = status;
    if (operation_content_id) where.operation_content_id = operation_content_id;
    if (animal_type_id) where.animal_type_id = animal_type_id;
    if (handler_id) where.handler_id = handler_id;
    if (order_sn) where.order_sn = order_sn;
    if (reservation_date) {
      where[Op.and] = db.sequelize.literal(timeSlotOnDateSql(reservation_date));
    } else if (start_date || end_date) {
      where[Op.and] = db.sequelize.literal(timeSlotDateRangeSql({
        table: 'experiment_operations',
        alias: 'ExperimentOperation',
        startDate: start_date,
        endDate: end_date
      }));
    }

    // 构建用户搜索条件
    const userWhere = {};
    let hasUserWhere = false;
    if (user_name) {
      userWhere.name = { [Op.like]: `%${user_name}%` };
      hasUserWhere = true;
    }
    if (user_phone) {
      userWhere.phone = { [Op.like]: `%${user_phone}%` };
      hasUserWhere = true;
    }

    const offset = (page - 1) * pageSize;
    const { count, rows } = await db.ExperimentOperation.findAndCountAll({
      where,
      include: [
        {
          model: db.OperationContent,
          as: 'operation_content',
          attributes: ['id', 'name']
        },
        {
          model: db.AnimalType,
          as: 'animal_type',
          attributes: ['id', 'name']
        },
        {
          model: db.User,
          as: 'user',
          attributes: ['id', 'name', 'phone'],
          where: hasUserWhere ? userWhere : undefined,
          required: hasUserWhere
        },
        {
          model: db.Handler,
          as: 'handler',
          attributes: ['id', 'name']
        },
        {
          model: db.Administrator,
          as: 'auditBy',
          attributes: ['id', 'username'],
          paranoid: false
        }
      ],
      offset,
      limit: parseInt(pageSize),
      // 状态优先（待审核=0、进行中=1 排前）；活跃订单按预约最早时间升序（临近优先）；非活跃订单不参与日期排序，回退到创建时间降序
      order: [
        [db.sequelize.literal('CASE WHEN `ExperimentOperation`.`status` IN (0, 1) THEN 0 ELSE 1 END'), 'ASC'],
        [db.sequelize.literal('CASE WHEN `ExperimentOperation`.`status` IN (0, 1) THEN JSON_UNQUOTE(JSON_EXTRACT(`ExperimentOperation`.`time_slots`, \'$[0]\')) ELSE NULL END'), 'ASC'],
        ['created_at', 'DESC']
      ],
      // 当在 include 中使用 where 条件时，需要添加 distinct 来确保正确计数
      distinct: true,
      col: 'id'
    });

    return {
      list: rows,
      total: count,
      page: parseInt(page),
      pageSize: parseInt(pageSize)
    };
  } catch (error) {
    logger.error('Get experiment operation list failed:', error);
    throw error;
  }
};

/**
 * 获取实验操作订单详情
 * @param {Number} id - 订单ID
 * @returns {Promise<Object>}
 */
const getOperationDetail = async (id) => {
  try {
    const operation = await db.ExperimentOperation.findByPk(id, {
      include: [
        { 
          model: db.OperationContent, 
          as: 'operation_content'
        },
        { 
          model: db.AnimalType, 
          as: 'animal_type'
        },
        { 
          model: db.User, 
          as: 'user'
        },
        { 
          model: db.Handler, 
          as: 'handler'
        },
        {
          model: db.Administrator,
          as: 'auditBy',
          attributes: ['id', 'username'],
          paranoid: false
        }
      ]
    });

    if (!operation) {
      throw new Error('订单不存在');
    }

    // 转换 auditBy 为 audit_by
    const data = operation.toJSON();
    if (data.auditBy) {
      data.audit_by = data.auditBy;
      delete data.auditBy;
    }
    return data;
  } catch (error) {
    logger.error(`Get experiment operation detail failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 创建实验操作订单（管理端）
 * @param {Object} data - 订单数据
 * @param {Number} adminId - 管理员ID（可选）
 * @returns {Promise<Object>}
 */
const createOperation = async (data, adminId = null) => {
  const transaction = await db.sequelize.transaction();

  try {
    const input = data || {};
    const manualAmount = parseAmount(input.manual_amount, '操作费调整金额');
    const overtimeManualAmount = parseAmount(input.overtime_manual_amount, '加班费调整金额');
    const priceRemark = manualAmount === null ? null : normalizeText(input.price_remark);
    const overtimeRemark = overtimeManualAmount === null ? null : normalizeText(input.overtime_remark);
    if (manualAmount !== null && !priceRemark) {
      throw new Error('填写操作费调整金额时必须填写调价说明');
    }
    if (overtimeManualAmount !== null && !overtimeRemark) {
      throw new Error('填写加班费调整金额时必须填写调整说明');
    }
    if (!input.user_id) throw new Error('请选择用户');
    if (!Array.isArray(input.time_slots) || input.time_slots.length === 0) {
      throw new Error('请选择预约时间段');
    }

    const operationContent = await db.OperationContent.findByPk(input.operation_content_id, { transaction });
    if (!operationContent) throw new Error('操作内容不存在');
    const animalType = await db.AnimalType.findByPk(input.animal_type_id, { transaction });
    if (!animalType) throw new Error('动物类型不存在');
    const user = await db.User.findByPk(input.user_id, { transaction });
    if (!user) throw new Error('用户不存在');

    const quantity = parseQuantity(input.quantity);
    const quote = await pricingService.quoteExperiment({
      operationContentId: input.operation_content_id,
      animalTypeId: input.animal_type_id,
      quantity,
      userId: input.user_id,
      timeSlots: input.time_slots,
      transaction
    });

    const { generateOrderSn, ORDER_PREFIX } = require('../../utils/orderSn');
    const { ORDER_SOURCE } = require('../../utils/constants');
    const orderSn = await generateOrderSn(ORDER_PREFIX.EXPERIMENT, transaction);

    const operation = await db.ExperimentOperation.create({
      operation_content_id: input.operation_content_id,
      animal_type_id: input.animal_type_id,
      quantity,
      user_id: input.user_id,
      time_slots: input.time_slots,
      remark: normalizeText(input.remark, 500),
      ...pricingService.buildExperimentSnapshot(quote, manualAmount, overtimeManualAmount),
      price_remark: priceRemark,
      overtime_remark: overtimeRemark,
      order_sn: orderSn,
      status: 0,
      source: adminId ? ORDER_SOURCE.ADMIN : ORDER_SOURCE.USER,
      created_by_admin_id: adminId || null
    }, { transaction });

    await priceLogService.recordCreate({
      orderType: priceLogService.ORDER_TYPE.EXPERIMENT,
      order: operation,
      count: operation.billable_quantity,
      reason: combinePriceReason(operation.price_remark, operation.overtime_remark),
      operatorType: adminId ? priceLogService.OPERATOR_TYPE.ADMIN : priceLogService.OPERATOR_TYPE.USER,
      operatorId: adminId || input.user_id,
      transaction
    });

    await transaction.commit();
    logger.info(`Experiment operation created: id=${operation.id}, sn=${orderSn}, amount=${operation.amount}`);
    return operation;
  } catch (error) {
    await transaction.rollback();
    logger.error('Create experiment operation failed:', error);
    throw error;
  }
};

/**
 * 更新实验操作订单（仅限待审核状态）
 * @param {Number} id - 订单ID
 * @param {Object} data - 更新数据
 * @returns {Promise<void>}
 */
const updateOperation = async (id, data, adminId = null) => {
  const transaction = await db.sequelize.transaction();

  try {
    const operation = await db.ExperimentOperation.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!operation) throw new Error('订单不存在');
    const beforePrice = priceLogService.pickSnapshot(operation, operation.billable_quantity);

    const input = data || {};
    const operationContentId = input.operation_content_id || operation.operation_content_id;
    const animalTypeId = input.animal_type_id || operation.animal_type_id;
    const quantity = 'quantity' in input ? parseQuantity(input.quantity) : operation.quantity;
    const userId = input.user_id || operation.user_id;
    const timeSlots = 'time_slots' in input ? input.time_slots : operation.time_slots;
    if (!Array.isArray(timeSlots) || timeSlots.length === 0) {
      throw new Error('请选择预约时间段');
    }

    const operationContent = await db.OperationContent.findByPk(operationContentId, { transaction });
    if (!operationContent) throw new Error('操作内容不存在');
    const animalType = await db.AnimalType.findByPk(animalTypeId, { transaction });
    if (!animalType) throw new Error('动物类型不存在');
    if (input.user_id) {
      const user = await db.User.findByPk(userId, { transaction });
      if (!user) throw new Error('用户不存在');
    }

    const factorsChanged = Number(operationContentId) !== Number(operation.operation_content_id)
      || Number(animalTypeId) !== Number(operation.animal_type_id)
      || Number(quantity) !== Number(operation.quantity)
      || Number(userId) !== Number(operation.user_id);
    const slotsChanged = !sameSlots(operation.time_slots, timeSlots);

    const manualAmount = 'manual_amount' in input
      ? parseAmount(input.manual_amount, '操作费调整金额')
      : operation.manual_amount;
    const overtimeManualAmount = 'overtime_manual_amount' in input
      ? parseAmount(input.overtime_manual_amount, '加班费调整金额')
      : operation.overtime_manual_amount;
    const beforeReason = combinePriceReason(operation.price_remark, operation.overtime_remark);
    const priceRemark = manualAmount === null
      ? null
      : normalizeText('price_remark' in input ? input.price_remark : operation.price_remark);
    const overtimeRemark = overtimeManualAmount === null
      ? null
      : normalizeText('overtime_remark' in input ? input.overtime_remark : operation.overtime_remark);
    if (manualAmount !== null && !priceRemark) {
      throw new Error('有操作费调整金额时必须填写调价说明');
    }
    if (overtimeManualAmount !== null && !overtimeRemark) {
      throw new Error('有加班费调整金额时必须填写调整说明');
    }

    const operationQuote = factorsChanged
      ? await pricingService.quoteExperiment({
        operationContentId,
        animalTypeId,
        quantity,
        userId,
        timeSlots: [],
        transaction
      })
      : {
        unit_price: operation.unit_price,
        billable_quantity: operation.billable_quantity,
        original_amount: operation.original_amount,
        discount_rate: operation.discount_rate,
        calculated_amount: operation.calculated_amount
      };

    let overtimeQuote;
    if (slotsChanged) {
      const quoted = await pricingService.quoteExperiment({
        operationContentId,
        animalTypeId,
        quantity,
        userId,
        timeSlots,
        transaction
      });
      overtimeQuote = quoted;
    } else if (!operation.overtime_detail) {
      overtimeQuote = {
        overtime_detail: null,
        overtime_calculated: operation.overtime_calculated
      };
    } else {
      overtimeQuote = pricingService.applyOvertimeHours(operation.overtime_detail, input.overtime_hours);
    }

    const snapshot = pricingService.buildExperimentSnapshot({
      ...operationQuote,
      overtime_detail: overtimeQuote.overtime_detail,
      overtime_calculated: overtimeQuote.overtime_calculated
    }, manualAmount, overtimeManualAmount);

    await operation.update({
      operation_content_id: operationContentId,
      animal_type_id: animalTypeId,
      quantity,
      user_id: userId,
      time_slots: timeSlots,
      remark: 'remark' in input ? normalizeText(input.remark, 500) : operation.remark,
      ...snapshot,
      price_remark: priceRemark,
      overtime_remark: overtimeRemark
    }, { transaction });

    await priceLogService.recordChange({
      orderType: priceLogService.ORDER_TYPE.EXPERIMENT,
      order: operation,
      before: beforePrice,
      beforeReason,
      count: operation.billable_quantity,
      reason: combinePriceReason(operation.price_remark, operation.overtime_remark),
      operatorType: priceLogService.OPERATOR_TYPE.ADMIN,
      operatorId: adminId,
      transaction
    });

    await transaction.commit();
    logger.info(`Experiment operation updated: id=${id}, amount=${operation.amount}`);
  } catch (error) {
    await transaction.rollback();
    logger.error(`Update experiment operation failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 审核实验操作订单
 * @param {Number} id - 订单ID
 * @param {Number} status - 审核状态（1=通过，2=拒绝）
 * @param {String} rejectReason - 拒绝原因
 * @param {Number} handlerId - 负责人ID
 * @param {Number} adminId - 审核管理员ID
 * @returns {Promise<void>}
 */
const auditOperation = async (id, status, rejectReason, handlerId, adminId) => {
  try {
    const operation = await db.ExperimentOperation.findByPk(id, {
      include: [{ model: db.User, as: 'user' }]
    });
    if (!operation) {
      throw new Error('订单不存在');
    }

    if (operation.status !== 0) {
      throw new Error('该订单已审核');
    }

    // 审核通过时必须指定负责人
    if (status === 1 && !handlerId) {
      throw new Error('审核通过时必须指定负责人');
    }

    // 审核拒绝时必须填写拒绝原因
    if (status === 2) {
      if (!rejectReason || rejectReason.trim() === '') {
        throw new Error('拒绝时必须填写拒绝原因');
      }
    }

    const updateData = { 
      status, 
      audit_time: new Date(), 
      audit_by: adminId 
    };
    
    if (status === 1) {
      updateData.handler_id = handlerId;
    }
    
    if (status === 2) {
      updateData.reject_reason = rejectReason;
    }

    await operation.update(updateData);
    logger.info(`Experiment operation audited: id=${id}, status=${status}`);
    
    // 发送短信通知
    if (operation.user && operation.user.phone) {
      const { sendOrderNotification } = require('../../utils/sms');
      const templateCode = status === 1 ? 'SMS_501095396' : 'SMS_500970389'; // 审核通过/未通过
      await sendOrderNotification(operation.user.phone, templateCode, {
        order_type_name: '实验代操作'
      });
    }
  } catch (error) {
    logger.error(`Audit experiment operation failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 批量审核实验操作订单
 * @param {Number[]} ids - 订单ID列表
 * @param {Number} status - 审核状态（1=通过，2=拒绝）
 * @param {String} rejectReason - 拒绝原因
 * @param {Number} handlerId - 负责人ID
 * @param {Number} adminId - 审核管理员ID
 * @returns {Promise<{success_count: number, failed_ids: number[]}>}
 */
const batchAuditOperations = async (ids, status, rejectReason, handlerId, adminId) => {
  const results = await Promise.allSettled(
    ids.map(id => auditOperation(id, status, rejectReason, handlerId, adminId))
  );

  const failedIds = [];
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      failedIds.push(ids[index]);
      logger.warn(`Batch audit experiment operation failed: id=${ids[index]}, reason=${result.reason?.message}`);
    }
  });

  const successCount = ids.length - failedIds.length;
  logger.info(`Batch audit experiment operations: total=${ids.length}, success=${successCount}`);

  return { success_count: successCount, failed_ids: failedIds };
};

/**
 * 完成实验操作订单
 * @param {Number} id - 订单ID
 * @returns {Promise<void>}
 */
const completeOperation = async (id) => {
  try {
    const operation = await db.ExperimentOperation.findByPk(id, {
      include: [{ model: db.User, as: 'user' }]
    });
    if (!operation) {
      throw new Error('订单不存在');
    }

    if (operation.status !== 1) {
      throw new Error('只有进行中的订单才能完成');
    }

    await operation.update({ 
      status: 3, 
      completed_time: new Date() 
    });
    
    logger.info(`Experiment operation completed: id=${id}`);
    
    // 发送短信通知
    if (operation.user && operation.user.phone) {
      const { sendOrderNotification } = require('../../utils/sms');
      await sendOrderNotification(operation.user.phone, 'SMS_501015384', {
        order_type_name: '实验代操作'
      });
    }
  } catch (error) {
    logger.error(`Complete experiment operation failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 取消实验操作订单
 * @param {Number} id - 订单ID
 * @returns {Promise<void>}
 */
const cancelOperation = async (id) => {
  try {
    const operation = await db.ExperimentOperation.findByPk(id, {
      include: [{ model: db.User, as: 'user' }]
    });
    if (!operation) {
      throw new Error('订单不存在');
    }

    if (![0, 1].includes(operation.status)) {
      throw new Error('只有待审核或进行中的订单才能取消');
    }

    await operation.update({ status: 4, cancel_time: new Date() });
    logger.info(`Experiment operation cancelled: id=${id}`);
    
    // 发送短信通知
    if (operation.user && operation.user.phone) {
      const { sendOrderNotification } = require('../../utils/sms');
      await sendOrderNotification(operation.user.phone, 'SMS_500995405', {
        order_type_name: '实验代操作'
      });
    }
  } catch (error) {
    logger.error(`Cancel experiment operation failed: id=${id}`, error);
    throw error;
  }
};

// ==================== 操作内容管理 ====================

/**
 * 获取操作内容列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getOperationContentList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };

    const offset = (page - 1) * pageSize;
    const { count, rows } = await db.OperationContent.findAndCountAll({
      where,
      offset,
      limit: parseInt(pageSize),
      order: [['created_at', 'DESC']]
    });

    return {
      list: rows,
      total: count,
      page: parseInt(page),
      pageSize: parseInt(pageSize),
      totalPages: Math.ceil(count / pageSize)
    };
  } catch (error) {
    logger.error('Get operation content list failed:', error);
    throw error;
  }
};

/**
 * 创建操作内容
 * @param {String} name - 内容名称
 * @returns {Promise<Object>}
 */
const createOperationContent = async (name) => {
  try {
    // 检查是否重复
    const existing = await db.OperationContent.findOne({ where: { name } });
    if (existing) {
      throw new Error('该操作内容已存在');
    }

    const content = await db.OperationContent.create({ name });
    logger.info(`Operation content created: id=${content.id}, name=${name}`);
    return content;
  } catch (error) {
    logger.error('Create operation content failed:', error);
    throw error;
  }
};

/**
 * 更新操作内容
 * @param {Number} id - 内容ID
 * @param {String} name - 内容名称
 * @returns {Promise<void>}
 */
const updateOperationContent = async (id, name) => {
  try {
    const content = await db.OperationContent.findByPk(id);
    if (!content) {
      throw new Error('操作内容不存在');
    }

    // 检查名称是否与其他内容重复
    const existing = await db.OperationContent.findOne({ 
      where: { 
        name,
        id: { [Op.ne]: id }
      } 
    });
    if (existing) {
      throw new Error('该操作内容名称已存在');
    }

    await content.update({ name });
    logger.info(`Operation content updated: id=${id}`);
  } catch (error) {
    logger.error(`Update operation content failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 删除操作内容
 * @param {Number} id - 内容ID
 * @returns {Promise<void>}
 */
const deleteOperationContent = async (id) => {
  try {
    const content = await db.OperationContent.findByPk(id);
    if (!content) {
      throw new Error('操作内容不存在');
    }

    // 检查是否有关联订单
    const orderCount = await db.ExperimentOperation.count({ 
      where: { operation_content_id: id } 
    });
    if (orderCount > 0) {
      throw new Error('该操作内容存在关联订单，无法删除');
    }

    const priceCount = await db.ExperimentPrice.count({
      where: { operation_content_id: id }
    });
    if (priceCount > 0) {
      throw new Error('该操作内容存在价格，请先删除价格');
    }

    await content.destroy();
    logger.info(`Operation content deleted: id=${id}`);
  } catch (error) {
    logger.error(`Delete operation content failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 获取操作内容选项列表（用于下拉选择）
 * @returns {Promise<Array>}
 */
const getOperationContentOptions = async () => {
  try {
    const contents = await db.OperationContent.findAll({
      attributes: ['id', 'name'],
      order: [['name', 'ASC']]
    });
    return contents;
  } catch (error) {
    logger.error('Get operation content options failed:', error);
    throw error;
  }
};

// ==================== 时间段管理 ====================

/**
 * 获取时间段列表（所有或仅启用）
 * @param {Boolean} onlyActive - 是否仅获取启用的时间段
 * @returns {Promise<Array>}
 */
const getTimeSlotList = async (status) => {
  try {
    const where = {};
    if (status !== undefined) {
      where.status = parseInt(status);
    }
    
    const slots = await db.ExperimentTimeSlot.findAll({
      where,
      order: [['sort_order', 'ASC']]
    });
    
    // 添加 display_time 字段
    const { formatTimeSlot } = require('../../utils/dateFormat');
    return slots.map(slot => {
      const slotData = slot.toJSON();
      slotData.display_time = formatTimeSlot(slotData.start_time, slotData.end_time);
      return slotData;
    });
  } catch (error) {
    logger.error('Get experiment time slot list failed:', error);
    throw error;
  }
};

/**
 * 创建时间段
 * @param {Object} data - 时间段数据
 * @returns {Promise<Object>}
 */
const createTimeSlot = async (data) => {
  try {
    // 参数验证
    if (!data.start_time || !data.end_time) {
      throw new Error('开始时间和结束时间不能为空');
    }

    // 检查时间段是否重复
    const existing = await db.ExperimentTimeSlot.findOne({
      where: {
        start_time: data.start_time,
        end_time: data.end_time
      }
    });
    if (existing) {
      throw new Error('该时间段已存在');
    }

    const timeSlot = await db.ExperimentTimeSlot.create({
      start_time: data.start_time,
      end_time: data.end_time,
      description: data.description,
      status: data.status,
      sort_order: data.sort_order,
      ...buildSlotChargeFields(data)
    });
    logger.info(`Experiment time slot created: id=${timeSlot.id}`);
    
    // 添加 display_time 字段
    const { formatTimeSlot } = require('../../utils/dateFormat');
    const slotData = timeSlot.toJSON();
    slotData.display_time = formatTimeSlot(slotData.start_time, slotData.end_time);
    return slotData;
  } catch (error) {
    logger.error('Create experiment time slot failed:', error);
    throw error;
  }
};

/**
 * 更新时间段
 * @param {Number} id - 时间段ID
 * @param {Object} data - 更新数据
 * @returns {Promise<void>}
 */
const updateTimeSlot = async (id, data) => {
  try {
    const timeSlot = await db.ExperimentTimeSlot.findByPk(id);
    if (!timeSlot) {
      throw new Error('时间段不存在');
    }

    // 如果修改了时间，检查是否与其他时间段重复
    if (data.start_time || data.end_time) {
      const startTime = data.start_time || timeSlot.start_time;
      const endTime = data.end_time || timeSlot.end_time;

      const existing = await db.ExperimentTimeSlot.findOne({
        where: {
          start_time: startTime,
          end_time: endTime,
          id: { [Op.ne]: id }
        }
      });
      if (existing) {
        throw new Error('该时间段已存在');
      }
    }

    const updates = {};
    ['start_time', 'end_time', 'description', 'status', 'sort_order'].forEach((field) => {
      if (field in data) updates[field] = data[field];
    });
    if ('weekday_charge_type' in data || 'weekend_charge_type' in data) {
      Object.assign(updates, buildSlotChargeFields({
        weekday_charge_type: 'weekday_charge_type' in data ? data.weekday_charge_type : timeSlot.weekday_charge_type,
        weekday_fee: 'weekday_fee' in data ? data.weekday_fee : timeSlot.weekday_fee,
        weekday_hourly_rate: 'weekday_hourly_rate' in data ? data.weekday_hourly_rate : timeSlot.weekday_hourly_rate,
        weekend_charge_type: 'weekend_charge_type' in data ? data.weekend_charge_type : timeSlot.weekend_charge_type,
        weekend_fee: 'weekend_fee' in data ? data.weekend_fee : timeSlot.weekend_fee,
        weekend_hourly_rate: 'weekend_hourly_rate' in data ? data.weekend_hourly_rate : timeSlot.weekend_hourly_rate
      }));
    }
    await timeSlot.update(updates);
    logger.info(`Experiment time slot updated: id=${id}`);
    
    // 重新加载数据以获取更新后的值
    await timeSlot.reload();
    
    // 添加 display_time 字段
    const { formatTimeSlot } = require('../../utils/dateFormat');
    const slotData = timeSlot.toJSON();
    slotData.display_time = formatTimeSlot(slotData.start_time, slotData.end_time);
    return slotData;
  } catch (error) {
    logger.error(`Update experiment time slot failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 删除时间段
 * @param {Number} id - 时间段ID
 * @returns {Promise<void>}
 */
const deleteTimeSlot = async (id) => {
  try {
    const timeSlot = await db.ExperimentTimeSlot.findByPk(id);
    if (!timeSlot) {
      throw new Error('时间段不存在');
    }

    await timeSlot.destroy();
    logger.info(`Experiment time slot deleted: id=${id}`);
  } catch (error) {
    logger.error(`Delete experiment time slot failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 获取实验时间段选项列表（用于下拉选择）
 * @returns {Promise<Array>}
 */
const getTimeSlotOptions = async () => {
  try {
    const slots = await db.ExperimentTimeSlot.findAll({
      where: { status: 1 }, // 仅返回启用的时间段
      attributes: ['id', 'start_time', 'end_time', 'description', 'sort_order', 'status'],
      order: [['sort_order', 'ASC'], ['start_time', 'ASC']]
    });
    
    // 添加 display_time 字段
    const { formatTimeSlot } = require('../../utils/dateFormat');
    return slots.map(slot => {
      const slotData = slot.toJSON();
      slotData.display_time = formatTimeSlot(slotData.start_time, slotData.end_time);
      return slotData;
    });
  } catch (error) {
    logger.error('Get experiment time slot options failed:', error);
    throw error;
  }
};

/**
 * 导出实验代操作订单列表（不分页）
 * @param {Object} params - 查询参数（同 getOperationList，忽略 page/pageSize）
 * @returns {Promise<Array>}
 */
const exportOperationList = async (params) => {
  try {
    const {
      user_id,
      user_name,
      user_phone,
      status,
      operation_content_id,
      animal_type_id,
      handler_id,
      reservation_date,
      start_date,
      end_date,
      order_sn,
    } = params;

    const where = {};
    if (user_id) where.user_id = user_id;
    if (status !== undefined) where.status = status;
    if (operation_content_id) where.operation_content_id = operation_content_id;
    if (animal_type_id) where.animal_type_id = animal_type_id;
    if (handler_id) where.handler_id = handler_id;
    if (order_sn) where.order_sn = order_sn;
    if (reservation_date) {
      where[Op.and] = db.sequelize.literal(timeSlotOnDateSql(reservation_date));
    } else if (start_date || end_date) {
      where[Op.and] = db.sequelize.literal(timeSlotDateRangeSql({
        table: 'experiment_operations',
        alias: 'ExperimentOperation',
        startDate: start_date,
        endDate: end_date
      }));
    }

    const userWhere = {};
    let hasUserWhere = false;
    if (user_name) {
      userWhere.name = { [Op.like]: `%${user_name}%` };
      hasUserWhere = true;
    }
    if (user_phone) {
      userWhere.phone = { [Op.like]: `%${user_phone}%` };
      hasUserWhere = true;
    }

    const rows = await db.ExperimentOperation.findAll({
      where,
      include: [
        { model: db.OperationContent, as: 'operation_content', attributes: ['id', 'name'] },
        { model: db.AnimalType, as: 'animal_type', attributes: ['id', 'name'] },
        {
          model: db.User,
          as: 'user',
          attributes: ['id', 'name', 'phone'],
          where: hasUserWhere ? userWhere : undefined,
          required: hasUserWhere
        },
        { model: db.Handler, as: 'handler', attributes: ['id', 'name'] },
        { model: db.Administrator, as: 'auditBy', attributes: ['id', 'username'], paranoid: false }
      ],
      order: [['created_at', 'DESC']],
    });

    return rows.map(operation => {
      const data = operation.toJSON();
      if (data.auditBy) {
        data.audit_by = data.auditBy;
        delete data.auditBy;
      }
      return data;
    });
  } catch (error) {
    logger.error('Export experiment operation list failed:', error);
    throw error;
  }
};

/**
 * 实验代操作报价。编辑已有订单时，未改动的部分沿用订单快照。
 * @param {Object} data
 * @returns {Promise<Object>}
 */
const quoteOperation = async (data) => {
  const input = data || {};
  if (!input.order_id) {
    return pricingService.quoteExperiment({
      operationContentId: input.operation_content_id,
      animalTypeId: input.animal_type_id,
      quantity: input.quantity ? parseQuantity(input.quantity) : 0,
      userId: input.user_id || null,
      timeSlots: input.time_slots || []
    });
  }

  const operation = await db.ExperimentOperation.findByPk(input.order_id);
  if (!operation) throw new Error('订单不存在');
  const operationContentId = input.operation_content_id || operation.operation_content_id;
  const animalTypeId = input.animal_type_id || operation.animal_type_id;
  const quantity = 'quantity' in input && input.quantity !== '' && input.quantity !== null
    ? parseQuantity(input.quantity)
    : operation.quantity;
  const userId = input.user_id || operation.user_id;
  const timeSlots = input.time_slots || operation.time_slots;
  const factorsChanged = Number(operationContentId) !== Number(operation.operation_content_id)
    || Number(animalTypeId) !== Number(operation.animal_type_id)
    || Number(quantity) !== Number(operation.quantity)
    || Number(userId) !== Number(operation.user_id);
  const slotsChanged = !sameSlots(operation.time_slots, timeSlots);

  const fresh = await pricingService.quoteExperiment({
    operationContentId,
    animalTypeId,
    quantity,
    userId,
    timeSlots: slotsChanged ? timeSlots : []
  });
  const operationPart = factorsChanged ? fresh : {
    priced: operation.unit_price !== null && operation.unit_price !== undefined,
    unit_price: operation.unit_price,
    quantity: operation.quantity,
    billable_quantity: operation.billable_quantity,
    original_amount: operation.original_amount,
    discount_rate: operation.discount_rate,
    calculated_amount: operation.calculated_amount,
    hint: operation.unit_price === null || operation.unit_price === undefined ? '未设置单价（询价）' : null
  };
  const overtimePart = slotsChanged
    ? fresh
    : (
      operation.overtime_detail
        ? pricingService.applyOvertimeHours(operation.overtime_detail, input.overtime_hours)
        : {
          overtime_priced: operation.overtime_calculated !== null && operation.overtime_calculated !== undefined,
          overtime_detail: operation.overtime_detail,
          overtime_calculated: operation.overtime_calculated,
          overtime_hint: null
        }
    );

  const manualAmount = parseAmount(input.manual_amount, '操作费调整金额');
  const overtimeManualAmount = parseAmount(input.overtime_manual_amount, '加班费调整金额');
  const snapshot = pricingService.buildExperimentSnapshot({
    ...operationPart,
    overtime_detail: overtimePart.overtime_detail,
    overtime_calculated: overtimePart.overtime_calculated
  }, manualAmount, overtimeManualAmount);

  return {
    ...operationPart,
    price_note: factorsChanged ? fresh.price_note : null,
    unit_label: factorsChanged ? fresh.unit_label : null,
    overtime_priced: overtimePart.overtime_priced,
    overtime_detail: overtimePart.overtime_detail,
    overtime_calculated: overtimePart.overtime_calculated,
    overtime_hint: overtimePart.overtime_hint,
    ...snapshot,
    factors_changed: factorsChanged,
    slots_changed: slotsChanged
  };
};

/**
 * 获取订单价格日志
 * @param {Number} id
 * @returns {Promise<Array>}
 */
const getOperationPriceLogs = async (id) => {
  const exists = await db.ExperimentOperation.count({ where: { id } });
  if (!exists) throw new Error('订单不存在');
  return priceLogService.getOrderLogs(priceLogService.ORDER_TYPE.EXPERIMENT, id);
};

/**
 * 获取操作价格列表
 * @param {Object} params
 * @returns {Promise<Object>}
 */
const getExperimentPriceList = async (params) => {
  const { page = 1, pageSize = 10, operation_content_id, animal_type_id } = params || {};
  const where = {};
  if (operation_content_id) where.operation_content_id = operation_content_id;
  if (animal_type_id) where.animal_type_id = animal_type_id;
  const offset = (page - 1) * pageSize;
  const { count, rows } = await db.ExperimentPrice.findAndCountAll({
    where,
    include: [
      { model: db.OperationContent, as: 'operation_content', attributes: ['id', 'name'] },
      { model: db.AnimalType, as: 'animal_type', attributes: ['id', 'name'] }
    ],
    offset,
    limit: parseInt(pageSize, 10),
    order: [['id', 'DESC']]
  });
  return { list: rows, total: count, page: parseInt(page, 10), pageSize: parseInt(pageSize, 10) };
};

/**
 * 组装操作价格写入字段
 * @param {Object} data
 * @returns {Promise<Object>}
 */
const buildExperimentPricePayload = async (data) => {
  const content = await db.OperationContent.findByPk(data.operation_content_id);
  if (!content) throw new Error('操作内容不存在');
  const animalType = await db.AnimalType.findByPk(data.animal_type_id);
  if (!animalType) throw new Error('动物类型不存在');
  let minQuantity = null;
  if (data.min_quantity !== null && data.min_quantity !== undefined && data.min_quantity !== '') {
    const count = Number(data.min_quantity);
    if (!Number.isInteger(count) || count < 1 || count > 99999) {
      throw new Error('最低计费数量必须是 1-99999 的整数');
    }
    minQuantity = count;
  }
  return {
    operation_content_id: content.id,
    animal_type_id: animalType.id,
    price: parseAmount(data.price, '单价'),
    min_quantity: minQuantity,
    unit_label: normalizeText(data.unit_label, 20),
    price_note: normalizeText(data.price_note, 200)
  };
};

/**
 * 新增操作价格
 * @param {Object} data
 * @returns {Promise<Object>}
 */
const createExperimentPrice = async (data) => {
  const payload = await buildExperimentPricePayload(data);
  const existing = await db.ExperimentPrice.findOne({
    where: {
      operation_content_id: payload.operation_content_id,
      animal_type_id: payload.animal_type_id
    }
  });
  if (existing) throw new Error('该操作内容和动物类型的价格已存在');
  const price = await db.ExperimentPrice.create(payload);
  logger.info(`Experiment price created: id=${price.id}`);
  return price;
};

/**
 * 更新操作价格
 * @param {Number} id
 * @param {Object} data
 * @returns {Promise<void>}
 */
const updateExperimentPrice = async (id, data) => {
  const price = await db.ExperimentPrice.findByPk(id);
  if (!price) throw new Error('价格不存在');
  const payload = await buildExperimentPricePayload(data);
  const existing = await db.ExperimentPrice.findOne({
    where: {
      operation_content_id: payload.operation_content_id,
      animal_type_id: payload.animal_type_id,
      id: { [Op.ne]: id }
    }
  });
  if (existing) throw new Error('该操作内容和动物类型的价格已存在');
  await price.update(payload);
  logger.info(`Experiment price updated: id=${id}`);
};

/**
 * 删除操作价格。已有订单快照不受影响。
 * @param {Number} id
 * @returns {Promise<void>}
 */
const deleteExperimentPrice = async (id) => {
  const price = await db.ExperimentPrice.findByPk(id);
  if (!price) throw new Error('价格不存在');
  await price.destroy();
  logger.info(`Experiment price deleted: id=${id}`);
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
