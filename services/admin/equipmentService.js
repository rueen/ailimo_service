/**
 * 管理端设备预约服务
 */
const db = require('../../models');
const logger = require('../../config/logger');
const { Op } = require('sequelize');
const pricingService = require('../common/pricingService');
const priceLogService = require('../common/priceLogService');
const availabilityService = require('../common/equipmentAvailability');
const { parseEquipmentTimeSlots } = require('../../utils/equipmentTimeSlot');
const { parseAmount, isBlank } = require('../../utils/money');
const { timeSlotOnDateSql, timeSlotDateRangeSql } = require('../../utils/timeSlotQuery');

/**
 * 获取设备列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getEquipmentList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name, status } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };
    if (status !== undefined) where.status = status;

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.Equipment.findAndCountAll({
      where,
      offset,
      limit: parseInt(pageSize),
      order: [['created_at', 'DESC']]
    });

    return {
      list: rows,
      total: count,
      page: parseInt(page),
      pageSize: parseInt(pageSize)
    };
  } catch (err) {
    logger.error(`Get equipment list failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取设备详情
 * @param {Number} id - 设备ID
 * @returns {Promise<Object>}
 */
const getEquipmentDetail = async (id) => {
  try {
    const equipment = await db.Equipment.findByPk(id);
    if (!equipment) {
      throw new Error('设备不存在');
    }
    return equipment;
  } catch (err) {
    logger.error(`Get equipment detail failed: ${err.message}`);
    throw err;
  }
};

/**
 * 创建设备
 * @param {Object} data - 设备数据
 * @returns {Promise<Object>}
 */
const createEquipment = async (data) => {
  try {
    const { name, details, status } = data;
    const equipment = await db.Equipment.create({
      name,
      details,
      price: parseAmount(data.price, '设备单价'),
      ...(status !== undefined ? { status } : {})
    });
    logger.info(`Equipment created: ${name}`);
    return equipment;
  } catch (err) {
    logger.error(`Create equipment failed: ${err.message}`);
    throw err;
  }
};

/**
 * 更新设备
 * @param {Number} id - 设备ID
 * @param {Object} data - 设备数据
 * @returns {Promise<void>}
 */
const updateEquipment = async (id, data) => {
  try {
    const equipment = await db.Equipment.findByPk(id);
    if (!equipment) {
      throw new Error('设备不存在');
    }
    const updateData = { ...data };
    delete updateData.id;
    if ('price' in updateData) {
      // 修改单价只影响之后的新订单，已有订单保留下单时的价格快照
      updateData.price = parseAmount(updateData.price, '设备单价');
    }
    await equipment.update(updateData);
    logger.info(`Equipment updated: id=${id}`);
  } catch (err) {
    logger.error(`Update equipment failed: ${err.message}`);
    throw err;
  }
};

/**
 * 删除设备
 * @param {Number} id - 设备ID
 * @returns {Promise<void>}
 */
const deleteEquipment = async (id) => {
  try {
    const equipment = await db.Equipment.findByPk(id);
    if (!equipment) {
      throw new Error('设备不存在');
    }

    // 检查是否有关联订单
    const orderCount = await db.EquipmentReservation.count({ where: { equipment_id: id } });
    if (orderCount > 0) {
      throw new Error('该设备存在关联订单，无法删除');
    }

    await equipment.destroy();
    logger.info(`Equipment deleted: id=${id}`);
  } catch (err) {
    logger.error(`Delete equipment failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取设备选项列表（用于下拉选择）
 * @returns {Promise<Array>}
 */
const getEquipmentOptions = async () => {
  try {
    const equipment = await db.Equipment.findAll({
      where: { status: 1 }, // 仅返回启用的设备
      attributes: ['id', 'name', 'price'],
      order: [['name', 'ASC']]
    });
    return equipment;
  } catch (err) {
    logger.error(`Get equipment options failed: ${err.message}`);
    throw err;
  }
};

/**
 * 规范化时间段：非空数组 + 严格格式校验 + 去重（与 H5 端同一校验）
 * @param {Array} timeSlots
 * @returns {Array<String>}
 */
const normalizeTimeSlots = (timeSlots) => parseEquipmentTimeSlots(timeSlots);

/**
 * 规范化调价说明：去除首尾空白，空白视为未填写
 * @param {*} remark
 * @returns {String|null}
 */
const normalizePriceRemark = (remark) => {
  if (isBlank(remark)) return null;
  const text = String(remark).trim();
  return text ? text.slice(0, 200) : null;
};

/** 管理端编辑订单允许修改的字段（价格字段由服务端计算，状态/订单号等走专门接口） */
const UPDATABLE_FIELDS = ['equipment_id', 'user_id', 'time_slots', 'remark'];

/**
 * 判断两组时间段是否相同（忽略顺序）
 * @param {Array} a
 * @param {Array} b
 * @returns {Boolean}
 */
const isSameSlots = (a = [], b = []) => {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every(slot => setB.has(slot));
};

/**
 * 设备预约报价（管理端新增/编辑订单时实时预估价格）
 * @param {Object} data - { equipment_id, user_id, time_slots }
 * @returns {Promise<Object>} 价格明细
 */
const quoteReservation = async (data) => {
  const { equipment_id, user_id, time_slots } = data;
  if (!equipment_id) {
    throw new Error('请选择设备');
  }
  const slots = parseEquipmentTimeSlots(time_slots, { allowEmpty: true });
  return pricingService.quoteEquipment({
    equipmentId: equipment_id,
    userId: user_id || null,
    timeSlots: slots
  });
};

/**
 * 构建设备预约订单查询条件（列表、导出、金额合计共用）
 * @param {Object} params - 查询参数
 * @returns {{ where: Object, include: Array }}
 */
const buildReservationQuery = (params = {}) => {
  const {
    equipment_id,
    equipment_name,
    user_id,
    user_name,
    user_phone,
    status,
    reservation_date,
    start_date,
    end_date,
    order_sn,
  } = params;

  const where = {};
  if (equipment_id) where.equipment_id = equipment_id;
  if (user_id) where.user_id = user_id;
  if (status !== undefined && status !== '') where.status = status;
  if (order_sn) where.order_sn = order_sn;

  // 日期筛选：某一天精确匹配；范围则匹配任一时间段日期落在闭区间内的订单
  if (reservation_date) {
    where[Op.and] = db.sequelize.literal(timeSlotOnDateSql(reservation_date));
  } else if (start_date || end_date) {
    where[Op.and] = db.sequelize.literal(timeSlotDateRangeSql({
      table: 'equipment_reservations',
      alias: 'EquipmentReservation',
      startDate: start_date,
      endDate: end_date
    }));
  }

  // 构建关联查询的 where 条件
  const equipmentWhere = {};
  if (equipment_name) {
    equipmentWhere.name = { [Op.like]: `%${equipment_name}%` };
  }

  const userWhere = {};
  if (user_name) {
    userWhere.name = { [Op.like]: `%${user_name}%` };
  }
  if (user_phone) {
    userWhere.phone = { [Op.like]: `%${user_phone}%` };
  }

  const hasEquipmentWhere = Object.keys(equipmentWhere).length > 0;
  const hasUserWhere = Object.keys(userWhere).length > 0;

  const include = [
    {
      model: db.Equipment,
      as: 'equipment',
      attributes: ['id', 'name'],
      where: hasEquipmentWhere ? equipmentWhere : undefined,
      required: hasEquipmentWhere
    },
    {
      model: db.User,
      as: 'user',
      attributes: ['id', 'name', 'phone'],
      where: hasUserWhere ? userWhere : undefined,
      required: hasUserWhere
    },
    { model: db.Handler, as: 'handler', attributes: ['id', 'name'] },
    { model: db.Administrator, as: 'auditBy', attributes: ['id', 'username'] }
  ];

  return { where, include };
};

/**
 * 获取设备预约订单列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getReservationList = async (params) => {
  try {
    const { page = 1, pageSize = 10 } = params;
    const { where, include } = buildReservationQuery(params);

    const offset = (page - 1) * pageSize;

    const { count, rows } = await db.EquipmentReservation.findAndCountAll({
      where,
      include,
      offset,
      limit: parseInt(pageSize),
      // 状态优先（待审核=0、进行中=1 排前）；活跃订单按预约最早时间升序（临近优先）；非活跃订单不参与日期排序，回退到创建时间降序
      order: [
        [db.sequelize.literal('CASE WHEN `EquipmentReservation`.`status` IN (0, 1) THEN 0 ELSE 1 END'), 'ASC'],
        [db.sequelize.literal('CASE WHEN `EquipmentReservation`.`status` IN (0, 1) THEN JSON_UNQUOTE(JSON_EXTRACT(`EquipmentReservation`.`time_slots`, \'$[0]\')) ELSE NULL END'), 'ASC'],
        ['created_at', 'DESC']
      ],
      // 当在 include 中使用 where 条件时，需要添加 distinct 来确保正确计数
      distinct: true,
      col: 'id'
    });

    // 转换 auditBy 为 audit_by
    const list = rows.map(reservation => {
      const data = reservation.toJSON();
      if (data.auditBy) {
        data.audit_by = data.auditBy;
        delete data.auditBy;
      }
      return data;
    });

    return {
      list,
      total: count,
      page: parseInt(page),
      pageSize: parseInt(pageSize)
    };
  } catch (err) {
    logger.error(`Get equipment reservation list failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取订单价格日志（调价审计，按时间倒序）
 * @param {Number} id - 订单ID
 * @returns {Promise<Array>}
 */
const getReservationPriceLogs = async (id) => {
  try {
    const exists = await db.EquipmentReservation.count({ where: { id } });
    if (!exists) {
      throw new Error('订单不存在');
    }
    return await priceLogService.getOrderLogs(priceLogService.ORDER_TYPE.EQUIPMENT, id);
  } catch (err) {
    logger.error(`Get equipment reservation price logs failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取订单详情
 * @param {Number} id - 订单ID
 * @returns {Promise<Object>}
 */
const getReservationDetail = async (id) => {
  try {
    const reservation = await db.EquipmentReservation.findByPk(id, {
      include: [
        { model: db.Equipment, as: 'equipment', attributes: ['id', 'name', 'details'] },
        { model: db.User, as: 'user', attributes: ['id', 'name', 'phone'] },
        { model: db.Handler, as: 'handler', attributes: ['id', 'name'] },
        { model: db.Administrator, as: 'auditBy', attributes: ['id', 'username'] }
      ]
    });

    if (!reservation) {
      throw new Error('订单不存在');
    }

    return reservation;
  } catch (err) {
    logger.error(`Get equipment reservation detail failed: ${err.message}`);
    throw err;
  }
};

/**
 * 创建设备预约订单（管理端）
 * @param {Object} data - 订单数据
 * @param {Number} adminId - 创建订单的管理员ID（可选，管理员创建时传入）
 * @returns {Promise<Object>}
 */
const createReservation = async (data, adminId = null) => {
  const transaction = await db.sequelize.transaction();

  try {
    const { equipment_id, user_id, remark } = data;
    const time_slots = normalizeTimeSlots(data.time_slots);
    const manualAmount = parseAmount(data.manual_amount, '调整金额');
    // 调价说明只在有调整金额时有意义；空白视为未填写
    const priceRemark = manualAmount === null ? null : normalizePriceRemark(data.price_remark);

    if (!user_id) {
      throw new Error('请选择用户');
    }
    if (manualAmount !== null && !priceRemark) {
      throw new Error('填写调整金额时必须填写调价说明');
    }

    // 检查设备是否存在，并加锁防止并发问题
    const equipment = await db.Equipment.findByPk(equipment_id, { 
      transaction,
      lock: transaction.LOCK.UPDATE  // 加悲观锁
    });
    if (!equipment) {
      throw new Error('设备不存在');
    }

    if (equipment.status !== 1) {
      throw new Error('设备不可用');
    }

    // 检查时间段可用性（新格式：包含日期的时间段）
    const isAvailable = await checkEquipmentAvailability(
      equipment_id,
      time_slots,
      null,
      transaction
    );

    if (!isAvailable) {
      throw new Error('所选时间段部分或全部已被预约');
    }

    // 生成订单号
    const { generateOrderSn, ORDER_PREFIX } = require('../../utils/orderSn');
    const { ORDER_SOURCE } = require('../../utils/constants');
    const orderSn = await generateOrderSn(ORDER_PREFIX.EQUIPMENT, transaction);

    // 计算价格快照（按设备当前单价、用户当前折扣）
    const quote = await pricingService.quoteEquipment({
      equipmentId: equipment_id,
      userId: user_id,
      timeSlots: time_slots,
      transaction
    });

    // 创建订单（待审核状态），仅写入白名单字段
    const source = adminId ? ORDER_SOURCE.ADMIN : ORDER_SOURCE.USER;
    const reservation = await db.EquipmentReservation.create({
      equipment_id,
      user_id,
      time_slots,
      remark,
      ...pricingService.buildPriceSnapshot(quote, manualAmount),
      price_remark: priceRemark,
      order_sn: orderSn,
      status: 0,
      source,
      created_by_admin_id: adminId || null
    }, { transaction });

    // 价格日志：记录下单定价（含下单时即填写的调整金额）
    await priceLogService.recordCreate({
      orderType: priceLogService.ORDER_TYPE.EQUIPMENT,
      order: reservation,
      count: time_slots.length,
      reason: reservation.price_remark,
      operatorType: adminId ? priceLogService.OPERATOR_TYPE.ADMIN : priceLogService.OPERATOR_TYPE.USER,
      operatorId: adminId || user_id,
      transaction
    });

    await transaction.commit();
    logger.info(`Equipment reservation created: id=${reservation.id}, sn=${orderSn}, source=${source}, amount=${reservation.amount}`);
    
    return reservation;
  } catch (err) {
    await transaction.rollback();
    logger.error(`Create equipment reservation failed: ${err.message}`);
    throw err;
  }
};

/**
 * 更新设备预约订单（仅限待审核状态）
 * @param {Number} id - 订单ID
 * @param {Object} data - 更新数据
 * @param {Number} adminId - 操作管理员ID（用于价格日志）
 * @returns {Promise<void>}
 */
const updateReservation = async (id, data, adminId = null) => {
  const transaction = await db.sequelize.transaction();

  try {
    // 加行锁，保证价格日志中的“变更前”数据准确（防止并发编辑）
    const reservation = await db.EquipmentReservation.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!reservation) {
      throw new Error('订单不存在');
    }
    const beforePrice = priceLogService.pickSnapshot(reservation, (reservation.time_slots || []).length);

    // if (reservation.status !== 0) {
    //   throw new Error('只有待审核的订单才能修改');
    // }

    // 仅接受白名单字段：价格字段由服务端计算，状态/订单号/审核信息等走专门接口
    const input = data || {};
    data = {};
    UPDATABLE_FIELDS.forEach(field => {
      if (field in input) data[field] = input[field];
    });
    const recalculatePrice = input.recalculate_price === true || input.recalculate_price === 'true';
    const manualAmount = 'manual_amount' in input
      ? parseAmount(input.manual_amount, '调整金额')
      : reservation.manual_amount;

    // 调价说明：无调整金额时清空；有调整金额时必填（空白视为未填写）
    // 保证订单上的说明与日志中的原因始终一致，不能单独把说明改掉或清空而不留痕
    const beforeRemark = reservation.price_remark;
    let priceRemark = null;
    if (manualAmount !== null) {
      priceRemark = normalizePriceRemark('price_remark' in input ? input.price_remark : beforeRemark);
      if (!priceRemark) {
        throw new Error('有调整金额时必须填写调价说明');
      }
    }
    data.price_remark = priceRemark;

    if (data.time_slots !== undefined) {
      data.time_slots = normalizeTimeSlots(data.time_slots);
    }

    // 如果修改了设备或时间段，需要重新检查可用性
    if (data.equipment_id || data.time_slots) {
      const equipmentId = data.equipment_id || reservation.equipment_id;
      const timeSlots = data.time_slots || reservation.time_slots;

      const equipment = await db.Equipment.findByPk(equipmentId, { 
        transaction,
        lock: transaction.LOCK.UPDATE  // 加悲观锁防止并发问题
      });
      if (!equipment) {
        throw new Error('设备不存在');
      }

      if (equipment.status !== 1) {
        throw new Error('设备不可用');
      }

      const isAvailable = await checkEquipmentAvailability(
        equipmentId,
        timeSlots,
        id, // 排除当前订单
        transaction
      );

      if (!isAvailable) {
        throw new Error('所选时间段部分或全部已被预约');
      }
    }

    // 价格处理：
    // - 设备 / 时间段 / 用户发生变化，或明确要求重算时，按设备当前单价、用户当前折扣重新计算
    // - 否则保留原价格快照（修改设备单价、用户折扣不影响已有订单）
    const equipmentId = data.equipment_id || reservation.equipment_id;
    const userId = data.user_id || reservation.user_id;
    const timeSlots = data.time_slots || reservation.time_slots;
    const priceFactorsChanged =
      Number(equipmentId) !== Number(reservation.equipment_id) ||
      Number(userId) !== Number(reservation.user_id) ||
      !isSameSlots(timeSlots, reservation.time_slots);

    let quote;
    if (recalculatePrice || priceFactorsChanged) {
      quote = await pricingService.quoteEquipment({ equipmentId, userId, timeSlots, transaction });
    } else {
      quote = {
        unit_price: reservation.unit_price,
        original_amount: reservation.original_amount,
        discount_rate: reservation.discount_rate,
        calculated_amount: reservation.calculated_amount
      };
    }
    Object.assign(data, pricingService.buildPriceSnapshot(quote, manualAmount));

    await reservation.update(data, { transaction });

    // 价格日志：价格字段或调价说明有变化时记录（与订单更新同一事务）
    const priceLog = await priceLogService.recordChange({
      orderType: priceLogService.ORDER_TYPE.EQUIPMENT,
      order: reservation,
      before: beforePrice,
      beforeReason: beforeRemark,
      count: (reservation.time_slots || []).length,
      reason: reservation.price_remark,
      operatorType: priceLogService.OPERATOR_TYPE.ADMIN,
      operatorId: adminId,
      transaction
    });

    await transaction.commit();

    logger.info(`Equipment reservation updated: id=${id}, amount=${reservation.amount}, recalculated=${recalculatePrice || priceFactorsChanged}, priceLog=${priceLog ? priceLog.action : 'none'}, by=${adminId}`);
  } catch (err) {
    await transaction.rollback();
    logger.error(`Update equipment reservation failed: ${err.message}`);
    throw err;
  }
};

/**
 * 检查设备时间段是否可用（委托公共模块，保持管理端原有调用签名）
 *
 * 实际实现位于 services/common/equipmentAvailability.js，H5 端与管理端共用，
 * 避免两端规则不一致。新增代码请直接调用公共模块并传入 transaction。
 *
 * @param {Number} equipmentId - 设备ID
 * @param {Array} timeSlots - 时间段数组（包含日期），格式：["2026-01-22 09:00-10:00", "2026-01-22 10:00-11:00"]
 * @param {Number} [excludeReservationId] - 排除的订单ID（更新时使用）
 * @param {Object} [transaction] - 事务（推荐传入，与设备行锁保持一致）
 * @returns {Promise<Boolean>}
 */
const checkEquipmentAvailability = async (equipmentId, timeSlots, excludeReservationId = null, transaction = null) => (
  availabilityService.checkEquipmentAvailability(equipmentId, timeSlots, {
    excludeReservationId,
    transaction
  })
);

/**
 * 审核订单
 * @param {Number} id - 订单ID
 * @param {Number} status - 审核状态：1-通过 2-拒绝
 * @param {String} rejectReason - 拒绝原因
 * @param {Number} handlerId - 负责人ID
 * @param {Number} adminId - 审核人ID
 * @returns {Promise<void>}
 */
const auditReservation = async (id, status, rejectReason, handlerId, adminId) => {
  const transaction = await db.sequelize.transaction();
  
  try {
    // 首条语句必须是"锁定读"。
    // MySQL 默认 REPEATABLE-READ：事务内第一次普通 SELECT 会建立一致性快照，
    // 之后即使拿到了行锁，后续普通 SELECT 仍然读旧快照。
    // 若这里用非锁定读，并发审核会双双读到 status=0，可用性校验也会漏检
    // 其他事务刚提交的占用（实测已验证）。
    //
    // 因此：先锁订单行（当前读），再锁设备行，再做可用性校验。
    // 注意不要在这里 include User —— 带 join 的 FOR UPDATE 会连带锁住用户行，
    // 用户信息在后续单独查询即可。
    const reservation = await db.EquipmentReservation.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });

    if (!reservation) {
      throw new Error('订单不存在');
    }

    if (reservation.status !== 0) {
      throw new Error('该订单已审核，无法重复审核');
    }

    // 审核通过时检查设备可用性
    if (status === 1) {
      // 与创建/修改订单一致：锁设备行，把"可用性校验 + 审核写库"串行化。
      const equipment = await db.Equipment.findByPk(reservation.equipment_id, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!equipment) {
        throw new Error('设备不存在');
      }

      // 从数据库取出的 time_slots 属于历史数据，审核前重新做一次严格校验，
      // 避免脏数据（空数组/非数组）绕过可用性检查而静默通过
      const timeSlots = parseEquipmentTimeSlots(reservation.time_slots);

      const isAvailable = await checkEquipmentAvailability(
        reservation.equipment_id,
        timeSlots,
        id,
        transaction
      );

      if (!isAvailable) {
        throw new Error('所选时间段已被预约，审核失败');
      }

      if (!handlerId) {
        throw new Error('审核通过时必须指定负责人');
      }
    }

    const updateData = {
      status,
      audit_time: new Date(),
      audit_by: adminId
    };

    if (status === 1) {
      updateData.handler_id = handlerId;
    } else if (status === 2) {
      if (!rejectReason) {
        throw new Error('拒绝时必须填写拒绝原因');
      }
      updateData.reject_reason = rejectReason;
    }

    await reservation.update(updateData, { transaction });
    await transaction.commit();
    
    logger.info(`Equipment reservation audited: id=${id}, status=${status}, by=${adminId}`);
    
    // 发送短信通知
    // 注意：上面的锁定读没有 include User（避免 FOR UPDATE 连带锁住用户行），
    // 这里单独查询下单用户的手机号
    try {
      const user = await db.User.findByPk(reservation.user_id, { attributes: ['id', 'phone'] });
      if (user && user.phone) {
        const { sendOrderNotification } = require('../../utils/sms');
        const templateCode = status === 1 ? 'SMS_501095396' : 'SMS_500970389'; // 审核通过/未通过
        await sendOrderNotification(user.phone, templateCode, {
          order_type_name: '设备预约'
        });
      }
    } catch (smsErr) {
      // 短信失败不影响审核结果（订单已提交，不能因为通知失败而回滚）
      logger.error(`Send audit notification failed: reservationId=${id}, err=${smsErr.message}`);
    }
  } catch (err) {
    await transaction.rollback();
    logger.error(`Audit equipment reservation failed: ${err.message}`);
    throw err;
  }
};

/**
 * 批量审核设备预约订单
 * @param {Number[]} ids - 订单ID列表
 * @param {Number} status - 审核状态（1=通过，2=拒绝）
 * @param {String} rejectReason - 拒绝原因
 * @param {Number} handlerId - 负责人ID
 * @param {Number} adminId - 审核管理员ID
 * @returns {Promise<{success_count: number, failed_ids: number[]}>}
 */
const batchAuditReservations = async (ids, status, rejectReason, handlerId, adminId) => {
  const results = await Promise.allSettled(
    ids.map(id => auditReservation(id, status, rejectReason, handlerId, adminId))
  );

  const failedIds = [];
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      failedIds.push(ids[index]);
      logger.warn(`Batch audit equipment reservation failed: id=${ids[index]}, reason=${result.reason?.message}`);
    }
  });

  const successCount = ids.length - failedIds.length;
  logger.info(`Batch audit equipment reservations: total=${ids.length}, success=${successCount}`);

  return { success_count: successCount, failed_ids: failedIds };
};

/**
 * 完成订单
 * @param {Number} id - 订单ID
 * @returns {Promise<void>}
 */
const completeReservation = async (id) => {
  try {
    const reservation = await db.EquipmentReservation.findByPk(id, {
      include: [{ model: db.User, as: 'user' }]
    });
    
    if (!reservation) {
      throw new Error('订单不存在');
    }

    if (reservation.status !== 1) {
      throw new Error('只有进行中的订单才能完成');
    }

    await reservation.update({
      status: 3,
      completed_time: new Date()
    });
    
    logger.info(`Equipment reservation completed: id=${id}`);
    
    // 发送短信通知
    if (reservation.user && reservation.user.phone) {
      const { sendOrderNotification } = require('../../utils/sms');
      await sendOrderNotification(reservation.user.phone, 'SMS_501015384', {
        order_type_name: '设备预约'
      });
    }
  } catch (err) {
    logger.error(`Complete equipment reservation failed: ${err.message}`);
    throw err;
  }
};

/**
 * 取消订单
 * @param {Number} id - 订单ID
 * @returns {Promise<void>}
 */
const cancelReservation = async (id) => {
  try {
    const reservation = await db.EquipmentReservation.findByPk(id, {
      include: [{ model: db.User, as: 'user' }]
    });
    
    if (!reservation) {
      throw new Error('订单不存在');
    }

    if (![0, 1].includes(reservation.status)) {
      throw new Error('只有待审核或进行中的订单才能取消');
    }

    await reservation.update({ status: 4, cancel_time: new Date() });
    
    logger.info(`Equipment reservation cancelled: id=${id}`);
    
    // 发送短信通知
    if (reservation.user && reservation.user.phone) {
      const { sendOrderNotification } = require('../../utils/sms');
      await sendOrderNotification(reservation.user.phone, 'SMS_500995405', {
        order_type_name: '设备预约'
      });
    }
  } catch (err) {
    logger.error(`Cancel equipment reservation failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取时间段列表
 * @returns {Promise<Array>}
 */
const getTimeSlotList = async (status) => {
  try {
    const where = {};
    if (status !== undefined) {
      where.status = parseInt(status);
    }
    
    const slots = await db.EquipmentTimeSlot.findAll({
      where,
      order: [['sort_order', 'ASC'], ['start_time', 'ASC']]
    });
    
    // 添加 display_time 字段
    const { formatTimeSlot } = require('../../utils/dateFormat');
    return slots.map(slot => {
      const slotData = slot.toJSON();
      slotData.display_time = formatTimeSlot(slotData.start_time, slotData.end_time);
      return slotData;
    });
  } catch (err) {
    logger.error(`Get equipment time slot list failed: ${err.message}`);
    throw err;
  }
};

/**
 * 创建时间段
 * @param {Object} data - 时间段数据
 * @returns {Promise<Object>}
 */
const createTimeSlot = async (data) => {
  try {
    const { start_time, end_time, description, sort_order } = data;
    
    // 参数验证
    if (!start_time || !end_time) {
      throw new Error('开始时间和结束时间不能为空');
    }

    const slot = await db.EquipmentTimeSlot.create({
      start_time,
      end_time,
      description,
      sort_order
    });
    logger.info(`Equipment time slot created`);
    
    // 添加 display_time 字段
    const { formatTimeSlot } = require('../../utils/dateFormat');
    const slotData = slot.toJSON();
    slotData.display_time = formatTimeSlot(slotData.start_time, slotData.end_time);
    return slotData;
  } catch (err) {
    logger.error(`Create equipment time slot failed: ${err.message}`);
    throw err;
  }
};

/**
 * 更新时间段
 * @param {Number} id - 时间段ID
 * @param {Object} data - 时间段数据
 * @returns {Promise<void>}
 */
const updateTimeSlot = async (id, data) => {
  try {
    const slot = await db.EquipmentTimeSlot.findByPk(id);
    if (!slot) {
      throw new Error('时间段不存在');
    }

    const updateData = {};
    if (data.start_time !== undefined) updateData.start_time = data.start_time;
    if (data.end_time !== undefined) updateData.end_time = data.end_time;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.status !== undefined) updateData.status = data.status;
    if (data.sort_order !== undefined) updateData.sort_order = data.sort_order;

    await slot.update(updateData);
    logger.info(`Equipment time slot updated: id=${id}`);
    
    // 重新加载数据以获取更新后的值
    await slot.reload();
    
    // 添加 display_time 字段
    const { formatTimeSlot } = require('../../utils/dateFormat');
    const slotData = slot.toJSON();
    slotData.display_time = formatTimeSlot(slotData.start_time, slotData.end_time);
    return slotData;
  } catch (err) {
    logger.error(`Update equipment time slot failed: ${err.message}`);
    throw err;
  }
};

/**
 * 删除时间段
 * @param {Number} id - 时间段ID
 * @returns {Promise<void>}
 */
const deleteTimeSlot = async (id) => {
  try {
    const slot = await db.EquipmentTimeSlot.findByPk(id);
    if (!slot) {
      throw new Error('时间段不存在');
    }

    await slot.destroy();
    logger.info(`Equipment time slot deleted: id=${id}`);
  } catch (err) {
    logger.error(`Delete equipment time slot failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取时间段选项列表（用于下拉选择）
 * @returns {Promise<Array>}
 */
const getTimeSlotOptions = async () => {
  try {
    const slots = await db.EquipmentTimeSlot.findAll({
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
    return slots;
  } catch (err) {
    logger.error(`Get equipment time slot options failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取设备在指定日期的可用时间段
 * @param {Number} equipmentId - 设备ID
 * @param {String} date - 日期（格式：YYYY-MM-DD）
 * @returns {Promise<Array>}
 */
const getAvailableSlots = async (equipmentId, date) => {
  try {
    // 获取所有启用的时间段
    const allSlots = await db.EquipmentTimeSlot.findAll({
      where: { status: 1 },
      order: [['sort_order', 'ASC'], ['start_time', 'ASC']]
    });

    // 查询该设备的所有有效订单（待审核或进行中）
    const reservations = await db.EquipmentReservation.findAll({
      where: {
        equipment_id: equipmentId,
        status: { [Op.in]: [0, 1] } // 待审核或进行中
      },
      attributes: ['time_slots']
    });

    // 提取该日期已预约的时间段
    const bookedSlots = [];
    reservations.forEach(reservation => {
      if (reservation.time_slots && Array.isArray(reservation.time_slots)) {
        // 筛选出指定日期的时间段
        const dateSlotsForDate = reservation.time_slots.filter(slot => {
          return slot.startsWith(date + ' ');
        });
        // 提取时间部分（去掉日期前缀）
        dateSlotsForDate.forEach(slot => {
          const timeStr = slot.substring(11); // 提取 "09:00-10:00" 部分
          bookedSlots.push(timeStr);
        });
      }
    });

    // 标记可用性
    const result = allSlots.map(slot => {
      const slotStr = `${slot.start_time.substring(0, 5)}-${slot.end_time.substring(0, 5)}`;
      return {
        id: slot.id,
        startTime: slot.start_time,
        endTime: slot.end_time,
        display_time: slotStr,
        description: slot.description,
        available: !bookedSlots.includes(slotStr)
      };
    });

    return result;
  } catch (err) {
    logger.error(`Get available slots failed: ${err.message}`);
    throw err;
  }
};

/**
 * 导出设备预约订单列表（不分页）
 * @param {Object} params - 查询参数（同 getReservationList，忽略 page/pageSize）
 * @returns {Promise<Array>}
 */
const exportReservationList = async (params) => {
  try {
    const { where, include } = buildReservationQuery(params);

    const rows = await db.EquipmentReservation.findAll({
      where,
      include,
      order: [['created_at', 'DESC']],
    });

    return rows.map(reservation => {
      const data = reservation.toJSON();
      if (data.auditBy) {
        data.audit_by = data.auditBy;
        delete data.auditBy;
      }
      return data;
    });
  } catch (err) {
    logger.error(`Export equipment reservation list failed: ${err.message}`);
    throw err;
  }
};

module.exports = {
  getEquipmentList,
  getEquipmentDetail,
  getEquipmentOptions,
  createEquipment,
  updateEquipment,
  deleteEquipment,
  getReservationList,
  getReservationPriceLogs,
  getReservationDetail,
  quoteReservation,
  createReservation,
  updateReservation,
  auditReservation,
  batchAuditReservations,
  completeReservation,
  cancelReservation,
  exportReservationList,
  getTimeSlotList,
  getTimeSlotOptions,
  createTimeSlot,
  updateTimeSlot,
  deleteTimeSlot,
  getAvailableSlots,
  checkEquipmentAvailability
};
