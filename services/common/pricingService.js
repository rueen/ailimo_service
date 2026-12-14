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
 * 当前已接入：
 *   设备预约（单价为“元/时间段”，原价 = 单价 × 时间段数）
 *   动物订购（单价为“元/只”，原价 = 单价 × 数量）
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

// ==================== 动物订购 ====================

/**
 * 把价格目录中的金额规范成元，空值返回 null
 * @param {*} value
 * @returns {Number|null}
 */
const normalizeUnitPrice = (value) => (isBlank(value) ? null : fromCents(toCents(value)));

/**
 * 按订单性别从价格行取出单价
 * 未按雌雄分开时，雌性、雄性和不限都使用统一单价。
 * 按雌雄分开时：0 取雌性单价，1 取雄性单价；不限仅在两侧都有价且相同时使用该单价。
 * @param {Object|null} row - animal_prices 行
 * @param {Number} gender - 订单性别
 * @returns {{ unitPrice: Number|null, note: String|null, hint: String|null }}
 */
const resolveAnimalUnitPrice = (row, gender) => {
  if (!row) {
    return { unitPrice: null, note: null, hint: '未设置单价（询价）' };
  }

  const note = row.price_note || null;
  if (Number(row.split_by_gender) !== 1) {
    const price = normalizeUnitPrice(row.price);
    return { unitPrice: price, note, hint: price === null ? '未设置单价（询价）' : null };
  }

  const female = normalizeUnitPrice(row.female_price);
  const male = normalizeUnitPrice(row.male_price);

  if (gender === 0) {
    return { unitPrice: female, note, hint: female === null ? '该性别未定价（询价）' : null };
  }
  if (gender === 1) {
    return { unitPrice: male, note, hint: male === null ? '该性别未定价（询价）' : null };
  }
  if (female !== null && male !== null && female === male) {
    return { unitPrice: female, note, hint: null };
  }
  return {
    unitPrice: null,
    note,
    hint: '雌雄单价不同或仅一侧有价，选择「不限」时按询价处理'
  };
};

/**
 * 计算动物订购价格（纯函数）
 * @param {Object} params
 * @param {Number|null} params.unitPrice - 单价（元/只），null 表示未定价
 * @param {Number} params.quantity - 数量（只）
 * @param {Number|null} params.discountRate - 用户动物订购折扣（%）
 * @returns {Object} 价格明细
 */
const calcAnimalPrice = ({ unitPrice, quantity, discountRate }) => {
  const rate = normalizeDiscount(discountRate);
  const count = Number(quantity) || 0;

  if (isBlank(unitPrice)) {
    return {
      priced: false,
      unit_price: null,
      quantity: count,
      original_amount: null,
      discount_rate: rate,
      calculated_amount: null
    };
  }

  const originalCents = toCents(unitPrice) * count;
  if (originalCents > MAX_AMOUNT_CENTS) {
    throw new Error(`订单金额超出系统上限（¥${fromCents(MAX_AMOUNT_CENTS)}），请检查单价或数量`);
  }
  return {
    priced: true,
    unit_price: fromCents(toCents(unitPrice)),
    quantity: count,
    original_amount: fromCents(originalCents),
    discount_rate: rate,
    calculated_amount: fromCents(applyDiscount(originalCents, rate))
  };
};

/**
 * 查询价格目录和用户折扣并计算动物订购价格
 * 品系、规格或性别未选全时不报错，返回未定价结果，便于表单边填边报价。
 * @param {Object} params
 * @param {Number} [params.varietyId] - 品系ID
 * @param {Number} [params.specificationId] - 规格ID
 * @param {Number} [params.gender] - 性别：0 雌性 1 雄性 2 不限
 * @param {Number} [params.quantity] - 数量
 * @param {Number} [params.userId] - 下单用户ID（用于获取折扣）；为空时按无折扣
 * @param {Object} [params.transaction] - 事务
 * @returns {Promise<Object>} 价格明细
 */
const quoteAnimal = async ({ varietyId, specificationId, gender, quantity, userId, transaction }) => {
  const count = Number(quantity) || 0;

  let discountRate = NO_DISCOUNT;
  if (userId) {
    const user = await db.User.findByPk(userId, {
      attributes: ['id', 'animal_discount'],
      transaction
    });
    if (!user) {
      throw new Error('用户不存在');
    }
    discountRate = user.animal_discount;
  }

  if (!varietyId || !specificationId || isBlank(gender)) {
    return {
      ...calcAnimalPrice({ unitPrice: null, quantity: count, discountRate }),
      price_note: null,
      hint: '请选择品系、规格和性别'
    };
  }

  const genderNum = Number(gender);
  if (![0, 1, 2].includes(genderNum)) {
    throw new Error('性别不正确');
  }

  const variety = await db.AnimalVariety.findByPk(varietyId, {
    attributes: ['id'],
    transaction
  });
  if (!variety) {
    throw new Error('品系不存在');
  }

  const row = await db.AnimalPrice.findOne({
    where: { variety_id: varietyId, specification_id: specificationId },
    transaction
  });
  const resolved = resolveAnimalUnitPrice(row, genderNum);
  return {
    ...calcAnimalPrice({
      unitPrice: resolved.unitPrice,
      quantity: count,
      discountRate
    }),
    price_note: resolved.note,
    hint: resolved.hint
  };
};

module.exports = {
  NO_DISCOUNT,
  resolveFinalAmount,
  calcEquipmentPrice,
  quoteEquipment,
  calcAnimalPrice,
  quoteAnimal,
  buildPriceSnapshot
};
