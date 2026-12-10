/**
 * 计价服务
 * 统一维护各业务的价格计算规则，H5 端与管理端共用，保证“下单预估价”与“订单金额”口径一致。
 *
 * 金额字段约定（各业务订单表共用）：
 *   unit_price        单价快照
 *   original_amount   原价（折扣前）
 *   discount_rate     折扣快照（%），100 表示无折扣
 *   calculated_amount 系统计算金额 = 原价 × 折扣
 *   manual_amount     管理员手动调整金额（可空）
 *   amount            最终订单金额 = manual_amount ?? calculated_amount
 *
 * 当前已接入：设备预约（单价为“元/时间段”，原价 = 单价 × 时间段数）
 */
const db = require('../../models');
const { toCents, fromCents, isBlank } = require('../../utils/money');

/** 默认折扣（无折扣） */
const NO_DISCOUNT = 100;

/** 金额上限（分），对应数据库 DECIMAL(10,2) 的最大值 99999999.99 */
const MAX_AMOUNT_CENTS = 9999999999;

/**
 * 规范化折扣：空值视为无折扣
 * @param {Number|null} rate
 * @returns {Number}
 */
const normalizeDiscount = (rate) => (isBlank(rate) ? NO_DISCOUNT : Number(rate));

/**
 * 根据原价（分）和折扣计算折后金额（分），四舍五入到分
 * @param {Number} originalCents
 * @param {Number} discountRate - 百分比
 * @returns {Number}
 */
const applyDiscount = (originalCents, discountRate) => Math.round(originalCents * discountRate / 100);

/**
 * 计算最终订单金额：有手动调整金额时取手动金额，否则取系统计算金额
 * @param {Number|null} calculatedAmount
 * @param {Number|null} manualAmount
 * @returns {Number|null}
 */
const resolveFinalAmount = (calculatedAmount, manualAmount) => (
  isBlank(manualAmount) ? (isBlank(calculatedAmount) ? null : calculatedAmount) : manualAmount
);

// ==================== 设备预约 ====================

/**
 * 计算设备预约价格（纯函数）
 * @param {Object} params
 * @param {Number|null} params.unitPrice - 设备单价（元/时间段），null 表示未定价
 * @param {Number} params.slotCount - 时间段数量
 * @param {Number|null} params.discountRate - 用户设备预约折扣（%）
 * @returns {Object} 价格明细
 */
const calcEquipmentPrice = ({ unitPrice, slotCount, discountRate }) => {
  const rate = normalizeDiscount(discountRate);
  const count = Number(slotCount) || 0;

  if (isBlank(unitPrice)) {
    return {
      priced: false,
      unit_price: null,
      slot_count: count,
      original_amount: null,
      discount_rate: rate,
      calculated_amount: null
    };
  }

  const originalCents = toCents(unitPrice) * count;
  // 金额字段为 DECIMAL(10,2)，超出范围会直接导致数据库报错，这里提前给出明确提示
  if (originalCents > MAX_AMOUNT_CENTS) {
    throw new Error(`订单金额超出系统上限（¥${fromCents(MAX_AMOUNT_CENTS)}），请检查单价或时间段数量`);
  }
  return {
    priced: true,
    unit_price: fromCents(toCents(unitPrice)),
    slot_count: count,
    original_amount: fromCents(originalCents),
    discount_rate: rate,
    calculated_amount: fromCents(applyDiscount(originalCents, rate))
  };
};

/**
 * 查询设备和用户信息并计算设备预约价格
 * @param {Object} params
 * @param {Number} params.equipmentId - 设备ID
 * @param {Number} params.userId - 下单用户ID（用于获取折扣）
 * @param {Array<String>} params.timeSlots - 时间段数组
 * @param {Object} [params.transaction] - 事务
 * @returns {Promise<Object>} 价格明细
 */
const quoteEquipment = async ({ equipmentId, userId, timeSlots, transaction }) => {
  const equipment = await db.Equipment.findByPk(equipmentId, {
    attributes: ['id', 'name', 'price'],
    transaction
  });
  if (!equipment) {
    throw new Error('设备不存在');
  }

  let discountRate = NO_DISCOUNT;
  if (userId) {
    const user = await db.User.findByPk(userId, {
      attributes: ['id', 'equipment_discount'],
      transaction
    });
    if (!user) {
      throw new Error('用户不存在');
    }
    discountRate = user.equipment_discount;
  }

  return calcEquipmentPrice({
    unitPrice: equipment.price,
    slotCount: Array.isArray(timeSlots) ? timeSlots.length : 0,
    discountRate
  });
};

/**
 * 根据报价结果生成订单价格快照字段
 * @param {Object} quote - calcEquipmentPrice / quoteEquipment 的返回值
 * @param {Number|null} manualAmount - 手动调整金额
 * @returns {Object} 可直接写入订单表的字段
 */
const buildPriceSnapshot = (quote, manualAmount = null) => ({
  unit_price: quote.unit_price,
  original_amount: quote.original_amount,
  discount_rate: quote.discount_rate,
  calculated_amount: quote.calculated_amount,
  manual_amount: isBlank(manualAmount) ? null : manualAmount,
  amount: resolveFinalAmount(quote.calculated_amount, manualAmount)
});

module.exports = {
  NO_DISCOUNT,
  resolveFinalAmount,
  calcEquipmentPrice,
  quoteEquipment,
  buildPriceSnapshot
};
