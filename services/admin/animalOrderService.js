/**
 * 管理端动物订购服务
 */
const db = require('../../models');
const logger = require('../../config/logger');
const { Op } = require('sequelize');
const pricingService = require('../common/pricingService');
const priceLogService = require('../common/priceLogService');
const { validator } = require('../../utils');
const { parseAmount, isBlank, toCents } = require('../../utils/money');

/**
 * 取订单运费或包装费。未传或留空时使用报价解析值，0 表示免这项费用。
 * 用于新建订单。
 * @param {Object} input - 请求体
 * @param {String} key - 字段名
 * @param {String} label - 错误提示用的名称
 * @param {Number} fallback - 报价解析出的金额
 * @returns {Number}
 */
const resolveSubmittedFee = (input, key, label, fallback) => {
  if (!(key in input) || isBlank(input[key])) return fallback;
  return parseAmount(input[key], label);
};

/**
 * 编辑订单时读取运费或包装费。留空表示这笔订单不记录该项费用。
 * @param {Object} input - 请求体
 * @param {String} key - 字段名
 * @param {String} label - 错误提示用的名称
 * @returns {Number|null}
 */
const readOptionalFee = (input, key, label) => {
  if (!(key in input) || isBlank(input[key])) return null;
  return parseAmount(input[key], label);
};

/**
 * 换规格后仍提交原来的金额，且这个金额不是新规格的默认费用。
 * 这是管理员把费用改回原订单金额，要记成调价并保留说明。
 * @param {Number|String|null} nextFee
 * @param {Number|String|null} previousFee
 * @param {Number} previousFlag
 * @param {Number|String|null} resolvedFee
 * @param {Boolean} specChanged
 * @returns {Boolean}
 */
const keptOldFeeOnNewSpec = (nextFee, previousFee, previousFlag, resolvedFee, specChanged) => (
  !!specChanged
  && Number(previousFlag) !== 1
  && !isBlank(nextFee)
  && sameFee(nextFee, previousFee)
  && toCents(nextFee) !== toCents(resolvedFee)
);

/**
 * 保存后这项费用的调价标记。
 * 金额没变时保留原标记。换规格后把未调价的费用改回原订单金额，也算调价。
 * 金额变了：清空已记录的费用，或与当前默认不同，都算调价。
 * @param {Number|String|null} nextFee
 * @param {Number|String|null} previousFee
 * @param {Number} previousFlag
 * @param {Number|String|null} resolvedFee
 * @param {Boolean} specChanged
 * @returns {Number}
 */
const nextFeeFlag = (nextFee, previousFee, previousFlag, resolvedFee, specChanged) => {
  if (keptOldFeeOnNewSpec(nextFee, previousFee, previousFlag, resolvedFee, specChanged)) return 1;
  if (sameFee(nextFee, previousFee)) return Number(previousFlag) === 1 ? 1 : 0;
  if (isBlank(nextFee)) return isBlank(previousFee) ? 0 : 1;
  return toCents(nextFee) !== toCents(resolvedFee) ? 1 : 0;
};

/**
 * 两项费用是否相同。空和空相同，空和数字不同。
 * @param {Number|String|null} left
 * @param {Number|String|null} right
 * @returns {Boolean}
 */
const sameFee = (left, right) => {
  if (isBlank(left) && isBlank(right)) return true;
  if (isBlank(left) || isBlank(right)) return false;
  return toCents(left) === toCents(right);
};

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

/** 管理端编辑订单允许修改的业务字段（价格字段由服务端计算） */
const UPDATABLE_FIELDS = [
  'brand_id', 'variety_id', 'specification_id', 'gender',
  'supervisor_name', 'orderer_name', 'contact_phone', 'delivery_date',
  'province_id', 'city_id', 'district_id', 'address',
  'environment_id', 'requirement_id', 'user_id', 'need_ear_tag', 'quantity', 'remark'
];

/**
 * 校验数量
 * @param {*} value
 * @returns {Number}
 */
const parseQuantity = (value) => {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 99999) {
    throw new Error('数量必须是 1-99999 的整数');
  }
  return num;
};

/**
 * 校验性别
 * @param {*} value
 * @returns {Number}
 */
const parseGender = (value) => {
  const num = Number(value);
  if (![0, 1, 2].includes(num)) {
    throw new Error('性别不正确');
  }
  return num;
};

/**
 * 是否打耳标规范为 0/1
 * @param {*} value
 * @returns {Number}
 */
const parseEarTag = (value) => (value === true || value === 1 || value === '1' ? 1 : 0);

/**
 * 校验详细地址非空，并去掉首尾空白
 * @param {*} address
 * @returns {String}
 */
const parseAddress = (address) => {
  const text = String(address ?? '').trim();
  if (!text) {
    throw new Error('请输入详细地址');
  }
  return text.slice(0, 200);
};

/**
 * 校验收货省市区必须同时选择，且省、市、区层级匹配
 * @param {Number} provinceId
 * @param {Number} cityId
 * @param {Number} districtId
 * @returns {Promise<void>}
 */
const assertRegion = async (provinceId, cityId, districtId) => {
  if (!provinceId || !cityId || !districtId) {
    throw new Error('请选择完整的省市区');
  }
  const result = await validator.validateRegionIds(provinceId, cityId, districtId);
  if (!result.valid) {
    throw new Error(result.message);
  }
};

/**
 * 校验品牌、品系、规格是否存在且品系属于该品牌
 * @param {Object} params
 * @returns {Promise<void>}
 */
const assertCatalog = async ({ brand_id, variety_id, specification_id, transaction }) => {
  const brand = await db.AnimalBrand.findByPk(brand_id, { transaction });
  if (!brand) {
    throw new Error('品牌不存在');
  }
  const variety = await db.AnimalVariety.findByPk(variety_id, { transaction });
  if (!variety) {
    throw new Error('品系不存在');
  }
  if (Number(variety.brand_id) !== Number(brand_id)) {
    throw new Error('品系不属于所选品牌');
  }
  const spec = await db.AnimalSpecification.findByPk(specification_id, { transaction });
  if (!spec) {
    throw new Error('规格不存在');
  }
};

/**
 * 规范化价格备注类文本
 * @param {*} value
 * @returns {String|null}
 */
const normalizePriceText = (value) => {
  if (isBlank(value)) return null;
  const text = String(value).trim();
  return text ? text.slice(0, 200) : null;
};

// ==================== 订单管理 ====================

/**
 * 获取动物订单列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getOrderList = async (params) => {
  try {
    const { 
      page = 1, 
      pageSize = 10, 
      user_id, 
      status,
      brand_id,
      variety_id,
      start_date,
      end_date,
      order_sn
    } = params;
    
    const where = {};
    if (user_id) where.user_id = user_id;
    if (status !== undefined) where.status = status;
    if (brand_id) where.brand_id = brand_id;
    if (variety_id) where.variety_id = variety_id;
    if (start_date && end_date) {
      where.delivery_date = {
        [Op.between]: [start_date, end_date]
      };
    } else if (start_date) {
      where.delivery_date = { [Op.gte]: start_date };
    } else if (end_date) {
      where.delivery_date = { [Op.lte]: end_date };
    }
    if (order_sn) where.order_sn = order_sn;

    const offset = (page - 1) * pageSize;
    const { count, rows } = await db.AnimalOrder.findAndCountAll({
      where,
      include: [
        { 
          model: db.AnimalBrand, 
          as: 'brand', 
          attributes: ['id', 'name'] 
        },
        { 
          model: db.AnimalVariety, 
          as: 'variety', 
          attributes: ['id', 'name'] 
        },
        { 
          model: db.AnimalSpecification, 
          as: 'specification', 
          attributes: ['id', 'name'] 
        },
        { 
          model: db.AnimalRequirement, 
          as: 'requirement', 
          attributes: ['id', 'name'] 
        },
        { 
          model: db.EnvironmentType, 
          as: 'environment', 
          attributes: ['id', 'name'] 
        },
        { 
          model: db.User, 
          as: 'user', 
          attributes: ['id', 'name', 'phone'] 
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
        },
        { model: db.Region, as: 'province', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'city', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'district', attributes: ['id', 'name', 'code'] }
      ],
      offset,
      limit: parseInt(pageSize),
      // 状态优先（待审核=0、进行中=1 排前）；活跃订单按到货日期升序（临近优先）；非活跃订单不参与日期排序，回退到创建时间降序
      order: [
        [db.sequelize.literal('CASE WHEN `AnimalOrder`.`status` IN (0, 1) THEN 0 ELSE 1 END'), 'ASC'],
        [db.sequelize.literal('CASE WHEN `AnimalOrder`.`status` IN (0, 1) THEN `AnimalOrder`.`delivery_date` ELSE NULL END'), 'ASC'],
        ['created_at', 'DESC']
      ]
    });

    return { 
      list: rows, 
      total: count, 
      page: parseInt(page), 
      pageSize: parseInt(pageSize) 
    };
  } catch (error) {
    logger.error('Get animal order list failed:', error);
    throw error;
  }
};

/**
 * 获取动物订单详情
 * @param {Number} id - 订单ID
 * @returns {Promise<Object>}
 */
const getOrderDetail = async (id) => {
  try {
    const order = await db.AnimalOrder.findByPk(id, {
      include: [
        { model: db.AnimalBrand, as: 'brand' },
        { model: db.AnimalVariety, as: 'variety' },
        { model: db.AnimalSpecification, as: 'specification' },
        { model: db.AnimalRequirement, as: 'requirement' },
        { model: db.EnvironmentType, as: 'environment' },
        { model: db.User, as: 'user' },
        { model: db.Handler, as: 'handler' },
        { model: db.Administrator, as: 'auditBy', attributes: ['id', 'username'], paranoid: false },
        { model: db.Region, as: 'province', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'city', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'district', attributes: ['id', 'name', 'code'] }
      ]
    });

    if (!order) {
      throw new Error('订单不存在');
    }

    // 转换 auditBy 为 audit_by
    const data = order.toJSON();
    if (data.auditBy) {
      data.audit_by = data.auditBy;
      delete data.auditBy;
    }
    return data;
  } catch (error) {
    logger.error(`Get animal order detail failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 动物订购报价（管理端新增/编辑订单时实时预估价格）
 * @param {Object} data - { variety_id, specification_id, gender, quantity, user_id }
 * @returns {Promise<Object>} 价格明细
 */
const quoteOrder = async (data) => {
  const { variety_id, specification_id, gender, quantity, user_id } = data || {};
  const count = parseQuantity(quantity);
  return pricingService.quoteAnimal({
    varietyId: variety_id,
    specificationId: specification_id,
    gender,
    quantity: count,
    userId: user_id || null
  });
};

/**
 * 获取订单价格日志（调价审计，按时间倒序）
 * @param {Number} id - 订单ID
 * @returns {Promise<Array>}
 */
const getOrderPriceLogs = async (id) => {
  try {
    const exists = await db.AnimalOrder.count({ where: { id } });
    if (!exists) {
      throw new Error('订单不存在');
    }
    return await priceLogService.getOrderLogs(priceLogService.ORDER_TYPE.ANIMAL, id);
  } catch (error) {
    logger.error(`Get animal order price logs failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 创建动物订单（管理端）
 * 价格按当前目录单价和用户折扣计算，不接受客户端直接传入金额。
 * 省市区和详细地址必填。
 * @param {Object} data - 订单数据
 * @param {Number} adminId - 管理员ID（可选）
 * @returns {Promise<Object>}
 */
const createOrder = async (data, adminId = null) => {
  const transaction = await db.sequelize.transaction();
  
  try {
    const input = data || {};
    const manualAmount = parseAmount(input.manual_amount, '调整金额');
    if (!input.user_id) {
      throw new Error('请选择用户');
    }
    await assertRegion(input.province_id, input.city_id, input.district_id);
    const address = parseAddress(input.address);

    const quantity = parseQuantity(input.quantity);
    const gender = parseGender(input.gender);
    await assertCatalog({
      brand_id: input.brand_id,
      variety_id: input.variety_id,
      specification_id: input.specification_id,
      transaction
    });

    const user = await db.User.findByPk(input.user_id, { transaction });
    if (!user) {
      throw new Error('用户不存在');
    }

    const { generateOrderSn, ORDER_PREFIX } = require('../../utils/orderSn');
    const { ORDER_SOURCE } = require('../../utils/constants');
    const orderSn = await generateOrderSn(ORDER_PREFIX.ANIMAL, transaction);

    const quote = await pricingService.quoteAnimal({
      varietyId: input.variety_id,
      specificationId: input.specification_id,
      gender,
      quantity,
      userId: input.user_id,
      transaction
    });

    const shippingFee = resolveSubmittedFee(input, 'shipping_fee', '运费', quote.shipping_fee);
    const packagingFee = resolveSubmittedFee(input, 'packaging_fee', '包装费', quote.packaging_fee);

    const shippingAdjusted = toCents(shippingFee) !== toCents(quote.shipping_fee) ? 1 : 0;
    const packagingAdjusted = toCents(packagingFee) !== toCents(quote.packaging_fee) ? 1 : 0;
    const feeManuallySet = shippingAdjusted === 1 || packagingAdjusted === 1;
    const priceRemark = (manualAmount !== null || feeManuallySet)
      ? normalizePriceRemark(input.price_remark)
      : null;
    if ((manualAmount !== null || feeManuallySet) && !priceRemark) {
      throw new Error('调整订购金额、运费或包装费时必须填写调价说明');
    }

    const order = await db.AnimalOrder.create({
      brand_id: input.brand_id,
      variety_id: input.variety_id,
      specification_id: input.specification_id,
      gender,
      supervisor_name: input.supervisor_name,
      orderer_name: input.orderer_name,
      contact_phone: input.contact_phone,
      delivery_date: input.delivery_date,
      province_id: input.province_id,
      city_id: input.city_id,
      district_id: input.district_id,
      address,
      environment_id: input.environment_id,
      requirement_id: input.requirement_id,
      user_id: input.user_id,
      need_ear_tag: parseEarTag(input.need_ear_tag),
      quantity,
      remark: input.remark,
      ...pricingService.buildPriceSnapshot(quote, manualAmount),
      price_remark: priceRemark,
      shipping_fee: shippingFee,
      packaging_fee: packagingFee,
      shipping_adjusted: shippingAdjusted,
      packaging_adjusted: packagingAdjusted,
      fee_adjusted: (shippingAdjusted || packagingAdjusted) ? 1 : 0,
      order_sn: orderSn,
      status: 0,
      source: adminId ? ORDER_SOURCE.ADMIN : ORDER_SOURCE.USER,
      created_by_admin_id: adminId || null
    }, { transaction });

    await priceLogService.recordCreate({
      orderType: priceLogService.ORDER_TYPE.ANIMAL,
      order,
      count: quantity,
      reason: order.price_remark,
      operatorType: adminId ? priceLogService.OPERATOR_TYPE.ADMIN : priceLogService.OPERATOR_TYPE.USER,
      operatorId: adminId || input.user_id,
      transaction
    });

    await transaction.commit();
    logger.info(`Animal order created: id=${order.id}, sn=${orderSn}, amount=${order.amount}`);
    return order;
  } catch (error) {
    await transaction.rollback();
    logger.error('Create animal order failed:', error);
    throw error;
  }
};

/**
 * 更新动物订单
 * 品系、规格、性别、数量或用户变化时，按当前单价和折扣重新计算订单金额。
 * 调整金额以本次提交为准：留空则用重算金额；填写了则使用该金额，与原来的数字相同也保留。
 * @param {Number} id - 订单ID
 * @param {Object} data - 更新数据
 * @param {Number} [adminId] - 操作管理员ID（用于价格日志）
 * @returns {Promise<void>}
 */
const updateOrder = async (id, data, adminId = null) => {
  const transaction = await db.sequelize.transaction();

  try {
    const order = await db.AnimalOrder.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!order) {
      throw new Error('订单不存在');
    }
    const beforePrice = priceLogService.pickSnapshot(order, order.quantity);

    const input = data || {};
    const updates = {};
    UPDATABLE_FIELDS.forEach((field) => {
      if (field in input) updates[field] = input[field];
    });
    if ('gender' in updates) updates.gender = parseGender(updates.gender);
    if ('quantity' in updates) updates.quantity = parseQuantity(updates.quantity);
    if ('need_ear_tag' in updates) updates.need_ear_tag = parseEarTag(updates.need_ear_tag);
    const regionTouched = ['province_id', 'city_id', 'district_id'].some((field) => field in input);
    if (regionTouched) {
      await assertRegion(input.province_id, input.city_id, input.district_id);
    }
    if ('address' in input) {
      updates.address = parseAddress(input.address);
    }

    let manualAmount = 'manual_amount' in input
      ? parseAmount(input.manual_amount, '调整金额')
      : order.manual_amount;

    const brandId = updates.brand_id || order.brand_id;
    const varietyId = updates.variety_id || order.variety_id;
    const specificationId = updates.specification_id || order.specification_id;
    const gender = updates.gender !== undefined ? updates.gender : order.gender;
    const quantity = updates.quantity !== undefined ? updates.quantity : order.quantity;
    const userId = updates.user_id || order.user_id;

    await assertCatalog({
      brand_id: brandId,
      variety_id: varietyId,
      specification_id: specificationId,
      transaction
    });
    if (updates.user_id) {
      const user = await db.User.findByPk(userId, { transaction });
      if (!user) {
        throw new Error('用户不存在');
      }
    }

    const priceFactorsChanged =
      Number(varietyId) !== Number(order.variety_id) ||
      Number(specificationId) !== Number(order.specification_id) ||
      Number(gender) !== Number(order.gender) ||
      Number(quantity) !== Number(order.quantity) ||
      Number(userId) !== Number(order.user_id);

    const beforeRemark = order.price_remark;
    const resolvedFees = await pricingService.resolveAnimalOrderFees({
      varietyId,
      specificationId,
      transaction
    });
    const quote = priceFactorsChanged
      ? await pricingService.quoteAnimal({
        varietyId,
        specificationId,
        gender,
        quantity,
        userId,
        transaction
      })
      : {
        unit_price: order.unit_price,
        original_amount: order.original_amount,
        discount_rate: order.discount_rate,
        calculated_amount: order.calculated_amount
      };
    Object.assign(updates, pricingService.buildPriceSnapshot(quote, manualAmount));
    const nextShippingFee = 'shipping_fee' in input
      ? readOptionalFee(input, 'shipping_fee', '运费')
      : order.shipping_fee;
    const nextPackagingFee = 'packaging_fee' in input
      ? readOptionalFee(input, 'packaging_fee', '包装费')
      : order.packaging_fee;
    if ('shipping_fee' in input) updates.shipping_fee = nextShippingFee;
    if ('packaging_fee' in input) updates.packaging_fee = nextPackagingFee;
    const specChanged = Number(varietyId) !== Number(order.variety_id)
      || Number(specificationId) !== Number(order.specification_id);
    const nextShippingFlag = nextFeeFlag(
      nextShippingFee,
      order.shipping_fee,
      order.shipping_adjusted,
      resolvedFees.shipping_fee,
      specChanged
    );
    const nextPackagingFlag = nextFeeFlag(
      nextPackagingFee,
      order.packaging_fee,
      order.packaging_adjusted,
      resolvedFees.packaging_fee,
      specChanged
    );
    updates.shipping_adjusted = nextShippingFlag;
    updates.packaging_adjusted = nextPackagingFlag;
    updates.fee_adjusted = (nextShippingFlag || nextPackagingFlag) ? 1 : 0;

    const shippingManuallyChanged = keptOldFeeOnNewSpec(
      nextShippingFee,
      order.shipping_fee,
      order.shipping_adjusted,
      resolvedFees.shipping_fee,
      specChanged
    ) || (!sameFee(nextShippingFee, order.shipping_fee) && nextShippingFlag === 1);
    const packagingManuallyChanged = keptOldFeeOnNewSpec(
      nextPackagingFee,
      order.packaging_fee,
      order.packaging_adjusted,
      resolvedFees.packaging_fee,
      specChanged
    ) || (!sameFee(nextPackagingFee, order.packaging_fee) && nextPackagingFlag === 1);
    const needsPriceRemark = manualAmount !== null || shippingManuallyChanged || packagingManuallyChanged;
    let priceRemark = null;
    if (needsPriceRemark) {
      priceRemark = normalizePriceRemark('price_remark' in input ? input.price_remark : beforeRemark);
      if (!priceRemark) {
        throw new Error('调整订购金额、运费或包装费时必须填写调价说明');
      }
    } else if (nextShippingFlag || nextPackagingFlag) {
      priceRemark = beforeRemark;
    }
    updates.price_remark = priceRemark;

    await order.update(updates, { transaction });

    await priceLogService.recordChange({
      orderType: priceLogService.ORDER_TYPE.ANIMAL,
      order,
      before: beforePrice,
      beforeReason: beforeRemark,
      count: quantity,
      reason: order.price_remark,
      operatorType: priceLogService.OPERATOR_TYPE.ADMIN,
      operatorId: adminId,
      transaction
    });

    await transaction.commit();
    logger.info(`Animal order updated: id=${id}, amount=${order.amount}`);
  } catch (error) {
    await transaction.rollback();
    logger.error(`Update animal order failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 审核动物订单
 * @param {Number} id - 订单ID
 * @param {Number} status - 审核状态（1=通过，2=拒绝）
 * @param {String} rejectReason - 拒绝原因
 * @param {Number} handlerId - 负责人ID
 * @param {Number} adminId - 审核管理员ID
 * @returns {Promise<void>}
 */
const auditOrder = async (id, status, rejectReason, handlerId, adminId) => {
  try {
    const order = await db.AnimalOrder.findByPk(id, {
      include: [{ model: db.User, as: 'user' }]
    });
    if (!order) {
      throw new Error('订单不存在');
    }

    if (order.status !== 0) {
      throw new Error('该订单已审核');
    }

    if (status === 1 && !handlerId) {
      throw new Error('审核通过时必须指定负责人');
    }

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

    await order.update(updateData);
    logger.info(`Animal order audited: id=${id}, status=${status}`);
    
    // 发送短信通知
    if (order.user && order.user.phone) {
      const { sendOrderNotification } = require('../../utils/sms');
      const templateCode = status === 1 ? 'SMS_501095396' : 'SMS_500970389'; // 审核通过/未通过
      await sendOrderNotification(order.user.phone, templateCode, {
        order_type_name: '动物订购'
      });
    }
  } catch (error) {
    logger.error(`Audit animal order failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 批量审核动物订单
 * @param {Number[]} ids - 订单ID列表
 * @param {Number} status - 审核状态（1=通过，2=拒绝）
 * @param {String} rejectReason - 拒绝原因
 * @param {Number} handlerId - 负责人ID
 * @param {Number} adminId - 审核管理员ID
 * @returns {Promise<{success_count: number, failed_ids: number[]}>}
 */
const batchAuditOrders = async (ids, status, rejectReason, handlerId, adminId) => {
  const results = await Promise.allSettled(
    ids.map(id => auditOrder(id, status, rejectReason, handlerId, adminId))
  );

  const failedIds = [];
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      failedIds.push(ids[index]);
      logger.warn(`Batch audit animal order failed: id=${ids[index]}, reason=${result.reason?.message}`);
    }
  });

  const successCount = ids.length - failedIds.length;
  logger.info(`Batch audit animal orders: total=${ids.length}, success=${successCount}`);

  return { success_count: successCount, failed_ids: failedIds };
};

/**
 * 完成动物订单
 * @param {Number} id - 订单ID
 * @returns {Promise<void>}
 */
const completeOrder = async (id) => {
  try {
    const order = await db.AnimalOrder.findByPk(id, {
      include: [{ model: db.User, as: 'user' }]
    });
    if (!order) {
      throw new Error('订单不存在');
    }

    if (order.status !== 1) {
      throw new Error('只有进行中的订单才能完成');
    }

    await order.update({ 
      status: 3, 
      completed_time: new Date() 
    });
    
    logger.info(`Animal order completed: id=${id}`);
    
    // 发送短信通知
    if (order.user && order.user.phone) {
      const { sendOrderNotification } = require('../../utils/sms');
      await sendOrderNotification(order.user.phone, 'SMS_501015384', {
        order_type_name: '动物订购'
      });
    }
  } catch (error) {
    logger.error(`Complete animal order failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 取消动物订单
 * @param {Number} id - 订单ID
 * @returns {Promise<void>}
 */
const cancelOrder = async (id) => {
  try {
    const order = await db.AnimalOrder.findByPk(id, {
      include: [{ model: db.User, as: 'user' }]
    });
    if (!order) {
      throw new Error('订单不存在');
    }

    if (![0, 1].includes(order.status)) {
      throw new Error('只有待审核或进行中的订单才能取消');
    }

    await order.update({ status: 4, cancel_time: new Date() });
    logger.info(`Animal order cancelled: id=${id}`);
    
    // 发送短信通知
    if (order.user && order.user.phone) {
      const { sendOrderNotification } = require('../../utils/sms');
      await sendOrderNotification(order.user.phone, 'SMS_500995405', {
        order_type_name: '动物订购'
      });
    }
  } catch (error) {
    logger.error(`Cancel animal order failed: id=${id}`, error);
    throw error;
  }
};

// ==================== 品牌管理 ====================

/**
 * 获取品牌列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getBrandList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.AnimalBrand.findAndCountAll({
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
    logger.error('Get animal brand list failed:', error);
    throw error;
  }
};

/**
 * 创建品牌
 * @param {String} name - 品牌名称
 * @returns {Promise<Object>}
 */
const createBrand = async (name) => {
  try {
    const existing = await db.AnimalBrand.findOne({ where: { name } });
    if (existing) {
      throw new Error('该品牌已存在');
    }

    const brand = await db.AnimalBrand.create({ name });
    logger.info(`Animal brand created: id=${brand.id}, name=${name}`);
    return brand;
  } catch (error) {
    logger.error('Create animal brand failed:', error);
    throw error;
  }
};

/**
 * 更新品牌
 * @param {Number} id - 品牌ID
 * @param {String} name - 品牌名称
 * @returns {Promise<void>}
 */
const updateBrand = async (id, name) => {
  try {
    const brand = await db.AnimalBrand.findByPk(id);
    if (!brand) {
      throw new Error('品牌不存在');
    }

    const existing = await db.AnimalBrand.findOne({ 
      where: { 
        name,
        id: { [Op.ne]: id }
      } 
    });
    if (existing) {
      throw new Error('该品牌名称已存在');
    }

    await brand.update({ name });
    logger.info(`Animal brand updated: id=${id}`);
  } catch (error) {
    logger.error(`Update animal brand failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 删除品牌
 * @param {Number} id - 品牌ID
 * @returns {Promise<void>}
 */
const deleteBrand = async (id) => {
  try {
    const brand = await db.AnimalBrand.findByPk(id);
    if (!brand) {
      throw new Error('品牌不存在');
    }

    const orderCount = await db.AnimalOrder.count({ where: { brand_id: id } });
    if (orderCount > 0) {
      throw new Error('该品牌存在关联订单，无法删除');
    }

    await brand.destroy();
    logger.info(`Animal brand deleted: id=${id}`);
  } catch (error) {
    logger.error(`Delete animal brand failed: id=${id}`, error);
    throw error;
  }
};

// ==================== 品系管理 ====================

/**
 * 获取品系列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getVarietyList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name, brand_id } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };
    if (brand_id) where.brand_id = brand_id;

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.AnimalVariety.findAndCountAll({
      where,
      include: [
        { model: db.AnimalBrand, as: 'brand', attributes: ['id', 'name'] }
      ],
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
    logger.error('Get animal variety list failed:', error);
    throw error;
  }
};

/**
 * 创建品系
 * @param {Object} data - 品系数据
 * @returns {Promise<Object>}
 */
const createVariety = async (data) => {
  try {
    const existing = await db.AnimalVariety.findOne({ 
      where: { 
        name: data.name,
        brand_id: data.brand_id
      } 
    });
    if (existing) {
      throw new Error('该品系已存在');
    }

    const variety = await db.AnimalVariety.create(data);
    logger.info(`Animal variety created: id=${variety.id}`);
    return variety;
  } catch (error) {
    logger.error('Create animal variety failed:', error);
    throw error;
  }
};

/**
 * 更新品系
 * @param {Number} id - 品系ID
 * @param {Object} data - 更新数据
 * @returns {Promise<void>}
 */
const updateVariety = async (id, data) => {
  try {
    const variety = await db.AnimalVariety.findByPk(id);
    if (!variety) {
      throw new Error('品系不存在');
    }

    if (data.name || data.brand_id) {
      const name = data.name || variety.name;
      const brandId = data.brand_id || variety.brand_id;

      const existing = await db.AnimalVariety.findOne({ 
        where: { 
          name,
          brand_id: brandId,
          id: { [Op.ne]: id }
        } 
      });
      if (existing) {
        throw new Error('该品系已存在');
      }
    }

    await variety.update(data);
    logger.info(`Animal variety updated: id=${id}`);
  } catch (error) {
    logger.error(`Update animal variety failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 删除品系
 * @param {Number} id - 品系ID
 * @returns {Promise<void>}
 */
const deleteVariety = async (id) => {
  try {
    const variety = await db.AnimalVariety.findByPk(id);
    if (!variety) {
      throw new Error('品系不存在');
    }

    const orderCount = await db.AnimalOrder.count({ where: { variety_id: id } });
    if (orderCount > 0) {
      throw new Error('该品系存在关联订单，无法删除');
    }

    await variety.destroy();
    logger.info(`Animal variety deleted: id=${id}`);
  } catch (error) {
    logger.error(`Delete animal variety failed: id=${id}`, error);
    throw error;
  }
};

// ==================== 规格管理 ====================

/**
 * 获取规格列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getSpecificationList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.AnimalSpecification.findAndCountAll({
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
    logger.error('Get animal specification list failed:', error);
    throw error;
  }
};

/**
 * 创建规格
 * @param {String} name - 规格名称
 * @returns {Promise<Object>}
 */
const createSpecification = async (name) => {
  try {
    const existing = await db.AnimalSpecification.findOne({ where: { name } });
    if (existing) {
      throw new Error('该规格已存在');
    }

    const spec = await db.AnimalSpecification.create({ name });
    logger.info(`Animal specification created: id=${spec.id}`);
    return spec;
  } catch (error) {
    logger.error('Create animal specification failed:', error);
    throw error;
  }
};

/**
 * 更新规格
 * @param {Number} id - 规格ID
 * @param {String} name - 规格名称
 * @returns {Promise<void>}
 */
const updateSpecification = async (id, name) => {
  try {
    const spec = await db.AnimalSpecification.findByPk(id);
    if (!spec) {
      throw new Error('规格不存在');
    }

    const existing = await db.AnimalSpecification.findOne({ 
      where: { 
        name,
        id: { [Op.ne]: id }
      } 
    });
    if (existing) {
      throw new Error('该规格名称已存在');
    }

    await spec.update({ name });
    logger.info(`Animal specification updated: id=${id}`);
  } catch (error) {
    logger.error(`Update animal specification failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 删除规格
 * @param {Number} id - 规格ID
 * @returns {Promise<void>}
 */
const deleteSpecification = async (id) => {
  try {
    const spec = await db.AnimalSpecification.findByPk(id);
    if (!spec) {
      throw new Error('规格不存在');
    }

    const orderCount = await db.AnimalOrder.count({ where: { specification_id: id } });
    if (orderCount > 0) {
      throw new Error('该规格存在关联订单，无法删除');
    }

    await spec.destroy();
    logger.info(`Animal specification deleted: id=${id}`);
  } catch (error) {
    logger.error(`Delete animal specification failed: id=${id}`, error);
    throw error;
  }
};

// ==================== 需求管理 ====================

/**
 * 获取需求列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getRequirementList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.AnimalRequirement.findAndCountAll({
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
    logger.error('Get animal requirement list failed:', error);
    throw error;
  }
};

/**
 * 创建需求
 * @param {String} name - 需求名称
 * @returns {Promise<Object>}
 */
const createRequirement = async (name) => {
  try {
    const existing = await db.AnimalRequirement.findOne({ where: { name } });
    if (existing) {
      throw new Error('该需求已存在');
    }

    const req = await db.AnimalRequirement.create({ name });
    logger.info(`Animal requirement created: id=${req.id}`);
    return req;
  } catch (error) {
    logger.error('Create animal requirement failed:', error);
    throw error;
  }
};

/**
 * 更新需求
 * @param {Number} id - 需求ID
 * @param {String} name - 需求名称
 * @returns {Promise<void>}
 */
const updateRequirement = async (id, name) => {
  try {
    const req = await db.AnimalRequirement.findByPk(id);
    if (!req) {
      throw new Error('需求不存在');
    }

    const existing = await db.AnimalRequirement.findOne({ 
      where: { 
        name,
        id: { [Op.ne]: id }
      } 
    });
    if (existing) {
      throw new Error('该需求名称已存在');
    }

    await req.update({ name });
    logger.info(`Animal requirement updated: id=${id}`);
  } catch (error) {
    logger.error(`Update animal requirement failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 删除需求
 * @param {Number} id - 需求ID
 * @returns {Promise<void>}
 */
const deleteRequirement = async (id) => {
  try {
    const req = await db.AnimalRequirement.findByPk(id);
    if (!req) {
      throw new Error('需求不存在');
    }

    const orderCount = await db.AnimalOrder.count({ where: { requirement_id: id } });
    if (orderCount > 0) {
      throw new Error('该需求存在关联订单，无法删除');
    }

    await req.destroy();
    logger.info(`Animal requirement deleted: id=${id}`);
  } catch (error) {
    logger.error(`Delete animal requirement failed: id=${id}`, error);
    throw error;
  }
};

// ==================== Options 函数 ====================

/**
 * 获取动物品牌选项列表（用于下拉选择）
 * @returns {Promise<Array>}
 */
const getBrandOptions = async () => {
  try {
    const brands = await db.AnimalBrand.findAll({
      attributes: ['id', 'name'],
      order: [['name', 'ASC']]
    });
    return brands;
  } catch (error) {
    logger.error('Get animal brand options failed:', error);
    throw error;
  }
};

/**
 * 获取动物品种选项列表（用于下拉选择）
 * @param {Number} brandId - 品牌ID（可选）
 * @returns {Promise<Array>}
 */
const getVarietyOptions = async (brandId) => {
  try {
    const where = brandId ? { brand_id: brandId } : {};
    const varieties = await db.AnimalVariety.findAll({
      where,
      attributes: ['id', 'name', 'brand_id'],
      include: [
        { model: db.AnimalBrand, as: 'brand', attributes: ['id', 'name'] }
      ],
      order: [['name', 'ASC']]
    });
    return varieties;
  } catch (error) {
    logger.error('Get animal variety options failed:', error);
    throw error;
  }
};

/**
 * 获取动物规格选项列表（用于下拉选择）
 * @returns {Promise<Array>}
 */
const getSpecificationOptions = async () => {
  try {
    const specs = await db.AnimalSpecification.findAll({
      attributes: ['id', 'name'],
      order: [['name', 'ASC']]
    });
    return specs;
  } catch (error) {
    logger.error('Get animal specification options failed:', error);
    throw error;
  }
};

/**
 * 获取动物要求选项列表（用于下拉选择）
 * @returns {Promise<Array>}
 */
const getRequirementOptions = async () => {
  try {
    const requirements = await db.AnimalRequirement.findAll({
      attributes: ['id', 'name'],
      order: [['name', 'ASC']]
    });
    return requirements;
  } catch (error) {
    logger.error('Get animal requirement options failed:', error);
    throw error;
  }
};

/**
 * 导出动物订单列表（不分页）
 * @param {Object} params - 查询参数（同 getOrderList，忽略 page/pageSize）
 * @returns {Promise<Array>}
 */
const exportOrderList = async (params) => {
  try {
    const {
      user_id,
      status,
      brand_id,
      variety_id,
      start_date,
      end_date,
      order_sn
    } = params;

    const where = {};
    if (user_id) where.user_id = user_id;
    if (status !== undefined) where.status = status;
    if (brand_id) where.brand_id = brand_id;
    if (variety_id) where.variety_id = variety_id;
    if (start_date && end_date) {
      where.delivery_date = { [Op.between]: [start_date, end_date] };
    } else if (start_date) {
      where.delivery_date = { [Op.gte]: start_date };
    } else if (end_date) {
      where.delivery_date = { [Op.lte]: end_date };
    }
    if (order_sn) where.order_sn = order_sn;

    const rows = await db.AnimalOrder.findAll({
      where,
      include: [
        { model: db.AnimalBrand, as: 'brand', attributes: ['id', 'name'] },
        { model: db.AnimalVariety, as: 'variety', attributes: ['id', 'name'] },
        { model: db.AnimalSpecification, as: 'specification', attributes: ['id', 'name'] },
        { model: db.AnimalRequirement, as: 'requirement', attributes: ['id', 'name'] },
        { model: db.EnvironmentType, as: 'environment', attributes: ['id', 'name'] },
        { model: db.User, as: 'user', attributes: ['id', 'name', 'phone'] },
        { model: db.Handler, as: 'handler', attributes: ['id', 'name'] },
        { model: db.Administrator, as: 'auditBy', attributes: ['id', 'username'], paranoid: false },
        { model: db.Region, as: 'province', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'city', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'district', attributes: ['id', 'name', 'code'] }
      ],
      order: [['created_at', 'DESC']],
    });

    return rows.map(order => {
      const data = order.toJSON();
      if (data.auditBy) {
        data.audit_by = data.auditBy;
        delete data.auditBy;
      }
      return data;
    });
  } catch (error) {
    logger.error('Export animal order list failed:', error);
    throw error;
  }
};

// ==================== 订购价格 ====================

/**
 * 获取订购价格列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getPriceList = async (params) => {
  try {
    const { page = 1, pageSize = 10, brand_id, variety_id, specification_id } = params;
    const varietyWhere = {};
    if (brand_id) varietyWhere.brand_id = brand_id;

    const where = {};
    if (variety_id) where.variety_id = variety_id;
    if (specification_id) where.specification_id = specification_id;

    const offset = (page - 1) * pageSize;
    const hasVarietyWhere = Object.keys(varietyWhere).length > 0;
    const { count, rows } = await db.AnimalPrice.findAndCountAll({
      where,
      include: [
        {
          model: db.AnimalVariety,
          as: 'variety',
          attributes: ['id', 'name', 'brand_id'],
          where: hasVarietyWhere ? varietyWhere : undefined,
          required: hasVarietyWhere,
          include: [{ model: db.AnimalBrand, as: 'brand', attributes: ['id', 'name'] }]
        },
        { model: db.AnimalSpecification, as: 'specification', attributes: ['id', 'name'] }
      ],
      offset,
      limit: parseInt(pageSize),
      order: [['id', 'DESC']],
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
    logger.error('Get animal price list failed:', error);
    throw error;
  }
};

/**
 * 是否按雌雄分别定价
 * @param {*} value
 * @returns {Boolean}
 */
const isSplitByGender = (value) => value === true || value === 1 || value === '1';

/**
 * 组装价格写入字段。未分开时只保留统一单价，分开时只保留雌雄单价。
 * @param {Object} data
 * @returns {Promise<Object>}
 */
const buildPricePayload = async (data) => {
  const variety = await db.AnimalVariety.findByPk(data.variety_id);
  if (!variety) {
    throw new Error('品系不存在');
  }
  const spec = await db.AnimalSpecification.findByPk(data.specification_id);
  if (!spec) {
    throw new Error('规格不存在');
  }
  const split = isSplitByGender(data.split_by_gender);
  return {
    variety_id: variety.id,
    specification_id: spec.id,
    split_by_gender: split ? 1 : 0,
    price: split ? null : parseAmount(data.price, '单价'),
    female_price: split ? parseAmount(data.female_price, '雌性单价') : null,
    male_price: split ? parseAmount(data.male_price, '雄性单价') : null,
    price_note: normalizePriceText(data.price_note),
    shipping_fee: parseAmount(data.shipping_fee, '运费'),
    packaging_fee: parseAmount(data.packaging_fee, '包装费')
  };
};

/**
 * 新增订购价格
 * @param {Object} data
 * @returns {Promise<Object>}
 */
const createPrice = async (data) => {
  try {
    const payload = await buildPricePayload(data);
    const existing = await db.AnimalPrice.findOne({
      where: { variety_id: payload.variety_id, specification_id: payload.specification_id }
    });
    if (existing) {
      throw new Error('该品系和规格的价格已存在');
    }
    const price = await db.AnimalPrice.create(payload);
    logger.info(`Animal price created: id=${price.id}`);
    return price;
  } catch (error) {
    logger.error('Create animal price failed:', error);
    throw error;
  }
};

/**
 * 更新订购价格
 * @param {Number} id
 * @param {Object} data
 * @returns {Promise<void>}
 */
const updatePrice = async (id, data) => {
  try {
    const price = await db.AnimalPrice.findByPk(id);
    if (!price) {
      throw new Error('价格不存在');
    }
    const payload = await buildPricePayload(data);
    const existing = await db.AnimalPrice.findOne({
      where: {
        variety_id: payload.variety_id,
        specification_id: payload.specification_id,
        id: { [Op.ne]: id }
      }
    });
    if (existing) {
      throw new Error('该品系和规格的价格已存在');
    }
    await price.update(payload);
    logger.info(`Animal price updated: id=${id}`);
  } catch (error) {
    logger.error(`Update animal price failed: id=${id}`, error);
    throw error;
  }
};

/**
 * 写入或更新一条系统配置
 * @param {String} key - 配置键
 * @param {Number} amount - 金额（元）
 * @param {String} description - 配置描述
 * @returns {Promise<void>}
 */
const upsertFeeConfig = async (key, amount, description, transaction) => {
  const value = Number(amount).toFixed(2);
  const config = await db.SystemConfig.findOne({ where: { config_key: key }, transaction });
  if (!config) {
    await db.SystemConfig.create({
      config_key: key,
      config_value: value,
      description
    }, { transaction });
    return;
  }
  await config.update({ config_value: value }, { transaction });
};

/**
 * 获取动物订购全局默认运费和包装费
 * @returns {Promise<{shipping_fee: Number, packaging_fee: Number}>}
 */
const getFeeConfig = async () => {
  try {
    return await pricingService.getAnimalFeeDefaults();
  } catch (error) {
    logger.error('Get animal fee config failed:', error);
    throw error;
  }
};

/**
 * 更新动物订购全局默认运费和包装费
 * @param {Object} data
 * @param {Number} data.shipping_fee
 * @param {Number} data.packaging_fee
 * @returns {Promise<{shipping_fee: Number, packaging_fee: Number}>}
 */
const updateFeeConfig = async (data) => {
  const transaction = await db.sequelize.transaction();
  try {
    const input = data || {};
    const shippingFee = parseAmount(input.shipping_fee, '默认运费');
    const packagingFee = parseAmount(input.packaging_fee, '默认包装费');
    if (shippingFee === null || packagingFee === null) {
      throw new Error('请填写默认运费和默认包装费');
    }
    await upsertFeeConfig(
      pricingService.ANIMAL_SHIPPING_FEE_KEY,
      shippingFee,
      '动物订购默认运费（元/单）。品系和规格未单独设置时使用',
      transaction
    );
    await upsertFeeConfig(
      pricingService.ANIMAL_PACKAGING_FEE_KEY,
      packagingFee,
      '动物订购默认包装费（元/单）。品系和规格未单独设置时使用',
      transaction
    );
    await transaction.commit();
    logger.info(`Animal fee config updated: shipping=${shippingFee}, packaging=${packagingFee}`);
    return { shipping_fee: shippingFee, packaging_fee: packagingFee };
  } catch (error) {
    await transaction.rollback();
    logger.error('Update animal fee config failed:', error);
    throw error;
  }
};

/**
 * 删除订购价格（不影响已有订单快照）
 * @param {Number} id
 * @returns {Promise<void>}
 */
const deletePrice = async (id) => {
  try {
    const price = await db.AnimalPrice.findByPk(id);
    if (!price) {
      throw new Error('价格不存在');
    }
    await price.destroy();
    logger.info(`Animal price deleted: id=${id}`);
  } catch (error) {
    logger.error(`Delete animal price failed: id=${id}`, error);
    throw error;
  }
};

module.exports = {
  // 订单管理
  getOrderList,
  getOrderDetail,
  quoteOrder,
  getOrderPriceLogs,
  createOrder,
  updateOrder,
  auditOrder,
  batchAuditOrders,
  completeOrder,
  cancelOrder,
  exportOrderList,
  
  // 品牌管理
  getBrandList,
  getBrandOptions,
  createBrand,
  updateBrand,
  deleteBrand,
  
  // 品系管理
  getVarietyList,
  getVarietyOptions,
  createVariety,
  updateVariety,
  deleteVariety,
  
  // 规格管理
  getSpecificationList,
  getSpecificationOptions,
  createSpecification,
  updateSpecification,
  deleteSpecification,
  
  // 需求管理
  getRequirementList,
  getRequirementOptions,
  createRequirement,
  updateRequirement,
  deleteRequirement,

  // 订购价格
  getPriceList,
  createPrice,
  updatePrice,
  deletePrice,
  getFeeConfig,
  updateFeeConfig
};
