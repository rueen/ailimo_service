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
 *   实验代操作（操作费 = 单价 × 计费数量 × 折扣；加班费按时间段另算，不乘折扣）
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

/** 全局默认运费、包装费缺失或非法时的回退值（元/单） */
const DEFAULT_ANIMAL_FEE = 50;

/** 系统配置键：默认运费 */
const ANIMAL_SHIPPING_FEE_KEY = 'animal_shipping_fee';

/** 系统配置键：默认包装费 */
const ANIMAL_PACKAGING_FEE_KEY = 'animal_packaging_fee';

/**
 * 把配置里的金额解析成元。空值或非法值回退为 50。
 * @param {*} value
 * @returns {Number}
 */
const parseConfiguredFee = (value) => {
  if (isBlank(value)) return DEFAULT_ANIMAL_FEE;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 99999999.99) return DEFAULT_ANIMAL_FEE;
  return fromCents(toCents(num));
};

/**
 * 读取动物订购的全局默认运费和包装费
 * @param {Object} [transaction] - 事务
 * @returns {Promise<{shipping_fee: Number, packaging_fee: Number}>}
 */
const getAnimalFeeDefaults = async (transaction) => {
  const configs = await db.SystemConfig.findAll({
    where: { config_key: [ANIMAL_SHIPPING_FEE_KEY, ANIMAL_PACKAGING_FEE_KEY] },
    transaction
  });
  const map = {};
  configs.forEach((config) => {
    map[config.config_key] = config.config_value;
  });
  return {
    shipping_fee: parseConfiguredFee(map[ANIMAL_SHIPPING_FEE_KEY]),
    packaging_fee: parseConfiguredFee(map[ANIMAL_PACKAGING_FEE_KEY])
  };
};

/**
 * 解析某一品系 + 规格的运费和包装费。
 * 价格行该项有值就用该值，否则用全局默认。没有价格行时同样用全局默认。
 * @param {Object|null} row - animal_prices 行，只需 shipping_fee、packaging_fee
 * @param {{shipping_fee: Number, packaging_fee: Number}} defaults - 全局默认
 * @returns {Object}
 */
const resolveAnimalFees = (row, defaults) => {
  const shippingFromPrice = !!(row && !isBlank(row.shipping_fee));
  const packagingFromPrice = !!(row && !isBlank(row.packaging_fee));
  return {
    shipping_fee: shippingFromPrice ? fromCents(toCents(row.shipping_fee)) : defaults.shipping_fee,
    packaging_fee: packagingFromPrice ? fromCents(toCents(row.packaging_fee)) : defaults.packaging_fee,
    shipping_fee_from_price: shippingFromPrice,
    packaging_fee_from_price: packagingFromPrice
  };
};

/**
 * 按品系和规格解析下单时应写入的运费、包装费
 * @param {Object} params
 * @param {Number} [params.varietyId]
 * @param {Number} [params.specificationId]
 * @param {Object} [params.transaction]
 * @returns {Promise<Object>}
 */
const resolveAnimalOrderFees = async ({ varietyId, specificationId, transaction } = {}) => {
  const defaults = await getAnimalFeeDefaults(transaction);
  if (!varietyId || !specificationId) {
    return resolveAnimalFees(null, defaults);
  }
  const row = await db.AnimalPrice.findOne({
    where: { variety_id: varietyId, specification_id: specificationId },
    attributes: ['shipping_fee', 'packaging_fee'],
    transaction
  });
  return resolveAnimalFees(row, defaults);
};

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
  const feeDefaults = await getAnimalFeeDefaults(transaction);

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
      hint: '请选择品系、规格和性别',
      ...resolveAnimalFees(null, feeDefaults)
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
    hint: resolved.hint,
    ...resolveAnimalFees(row, feeDefaults)
  };
};

// ==================== 实验代操作 ====================

/** 加班计费方式：不计、按次、按小时、按次加小时 */
const CHARGE_NONE = 0;
const CHARGE_PER_TIME = 1;
const CHARGE_HOURLY = 2;
const CHARGE_BOTH = 3;

const DAY_TYPE_TEXT = {
  weekday: '工作日',
  weekend: '周末',
  holiday_rest: '节假日休息',
  holiday_work: '调休上班'
};

/**
 * 把时刻解析成分钟。24:00 表示当天结束。
 * @param {String} time
 * @returns {Number|null}
 */
const toMinutes = (time) => {
  const match = String(time || '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour === 24 && minute === 0) return 24 * 60;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
};

/**
 * 规范为 HH:mm。无法解析时返回 null。
 * @param {String} time
 * @returns {String|null}
 */
const formatHm = (time) => {
  const minutes = toMinutes(time);
  if (minutes === null) return null;
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

/**
 * 时段时长（小时）。结束时间不晚于开始时间时返回 null。
 * @param {String} start
 * @param {String} end
 * @returns {Number|null}
 */
const slotDurationHours = (start, end) => {
  const startMinutes = toMinutes(start);
  const endMinutes = toMinutes(end);
  if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) return null;
  return Math.round((endMinutes - startMinutes) / 60 * 100) / 100;
};

/**
 * 解析订单时间段字符串
 * @param {String} slot
 * @returns {{ date: String, start: String, end: String }|null}
 */
const parseOrderSlot = (slot) => {
  const match = String(slot || '').trim().match(/^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2}(?::\d{2})?)-(\d{1,2}:\d{2}(?::\d{2})?)$/);
  if (!match) return null;
  const start = formatHm(match[2]);
  const end = formatHm(match[3]);
  if (!start || !end) return null;
  return { date: match[1], start, end };
};

/**
 * 把日期规范成 YYYY-MM-DD
 * @param {String|Date} value
 * @returns {String}
 */
const toDateKey = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * 按自然周判断是否周末。date 为 YYYY-MM-DD。
 * @param {String} date
 * @returns {Boolean}
 */
const isWeekendDate = (date) => {
  const [year, month, day] = String(date).split('-').map(Number);
  const weekday = new Date(year, month - 1, day).getDay();
  return weekday === 0 || weekday === 6;
};

/**
 * 实际小时：大于等于 0，最多两位小数，可以超过时段时长。
 * @param {*} value
 * @returns {Number}
 */
const parseActualHours = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 9999.99) {
    throw new Error('实际小时必须是 0-9999.99 的数字');
  }
  return Math.round(num * 100) / 100;
};

/**
 * 用分位计算一段加班费
 * @param {Object} line
 * @returns {{ amount: Number|null, unpriced: Boolean, hint: String|null }}
 */
const priceOvertimeLine = (line) => {
  const chargeType = Number(line.charge_type) || CHARGE_NONE;
  if (chargeType === CHARGE_NONE) {
    return { amount: 0, unpriced: false, hint: null };
  }

  const hours = Number(line.actual_hours);
  const hasHourly = chargeType === CHARGE_HOURLY || chargeType === CHARGE_BOTH;
  const hasFee = chargeType === CHARGE_PER_TIME || chargeType === CHARGE_BOTH;

  if (hasHourly && (line.slot_hours === null || line.slot_hours === undefined)) {
    return { amount: null, unpriced: true, hint: '时段时长无效' };
  }
  if (hasHourly && (!Number.isFinite(hours) || hours < 0)) {
    return { amount: null, unpriced: true, hint: '实际小时无效' };
  }
  if (hasFee && isBlank(line.occurrence_fee)) {
    return { amount: null, unpriced: true, hint: '未设置每次金额' };
  }
  if (hasHourly && isBlank(line.hourly_rate)) {
    return { amount: null, unpriced: true, hint: '未设置小时单价' };
  }

  let cents = 0;
  if (hasFee) cents += toCents(line.occurrence_fee);
  if (hasHourly) cents += Math.round(toCents(line.hourly_rate) * hours);
  if (cents > MAX_AMOUNT_CENTS) {
    throw new Error(`加班费超出系统上限（¥${fromCents(MAX_AMOUNT_CENTS)}）`);
  }
  return { amount: fromCents(cents), unpriced: false, hint: null };
};

/**
 * 生成一段加班费的展示公式
 * @param {Object} line
 * @returns {String}
 */
const overtimeFormula = (line) => {
  const chargeType = Number(line.charge_type) || CHARGE_NONE;
  const fee = isBlank(line.occurrence_fee) ? null : `¥${Number(line.occurrence_fee).toFixed(2)}/次`;
  const hourly = isBlank(line.hourly_rate) ? null : `¥${Number(line.hourly_rate).toFixed(2)}×${line.actual_hours}`;
  if (chargeType === CHARGE_NONE) return '不计';
  if (chargeType === CHARGE_PER_TIME) return fee || '未设置每次金额';
  if (chargeType === CHARGE_HOURLY) return hourly || '未设置小时单价';
  return [fee, hourly].filter(Boolean).join(' + ') || '未设置加班标准';
};

/**
 * 汇总加班明细。任一段无法计价时，合计为空。
 * @param {Array} lines
 * @returns {Object}
 */
const summarizeOvertime = (lines) => {
  const detail = lines.map((line) => {
    const priced = priceOvertimeLine(line);
    return {
      ...line,
      amount: priced.amount,
      unpriced: priced.unpriced,
      hint: priced.hint,
      formula: overtimeFormula(line)
    };
  });
  const unpriced = detail.find((line) => line.unpriced);
  if (unpriced) {
    return {
      overtime_priced: false,
      overtime_detail: detail,
      overtime_calculated: null,
      overtime_hint: unpriced.hint || '加班费询价'
    };
  }
  const cents = detail.reduce((sum, line) => sum + toCents(line.amount), 0);
  if (cents > MAX_AMOUNT_CENTS) {
    throw new Error(`加班费超出系统上限（¥${fromCents(MAX_AMOUNT_CENTS)}）`);
  }
  return {
    overtime_priced: true,
    overtime_detail: detail,
    overtime_calculated: fromCents(cents),
    overtime_hint: null
  };
};

/**
 * 用已快照的加班明细重算实际小时。按次金额不变，小时费按快照单价重算。
 * @param {Array|null} detail
 * @param {Array} hoursInput - [{ date, start, end, actual_hours }]
 * @returns {Object}
 */
const applyOvertimeHours = (detail, hoursInput) => {
  if (!Array.isArray(detail)) {
    return {
      overtime_priced: false,
      overtime_detail: null,
      overtime_calculated: null,
      overtime_hint: null
    };
  }
  const inputs = Array.isArray(hoursInput) ? hoursInput : [];
  const lines = detail.map((line) => {
    const chargeType = Number(line.charge_type) || CHARGE_NONE;
    const hasHourly = chargeType === CHARGE_HOURLY || chargeType === CHARGE_BOTH;
    if (!hasHourly) return { ...line };
    const matched = inputs.find((item) => item
      && item.date === line.date
      && item.start === line.start
      && item.end === line.end);
    if (!matched || isBlank(matched.actual_hours)) return { ...line };
    return { ...line, actual_hours: parseActualHours(matched.actual_hours) };
  });
  return summarizeOvertime(lines);
};

/**
 * 计算操作费（纯函数）
 * @param {Object} params
 * @param {Number|null} params.unitPrice
 * @param {Number} params.quantity - 动物数量
 * @param {Number|null} params.minQuantity - 最低计费数量
 * @param {Number|null} params.discountRate
 * @returns {Object}
 */
const calcExperimentOperationPrice = ({ unitPrice, quantity, minQuantity, discountRate }) => {
  const rate = normalizeDiscount(discountRate);
  const count = Number(quantity) || 0;
  const floor = Number(minQuantity) >= 1 ? Number(minQuantity) : 0;
  const billable = floor > 0 ? Math.max(count, floor) : count;

  if (isBlank(unitPrice)) {
    return {
      priced: false,
      unit_price: null,
      quantity: count,
      billable_quantity: billable,
      min_quantity: floor || null,
      original_amount: null,
      discount_rate: rate,
      calculated_amount: null
    };
  }

  const originalCents = toCents(unitPrice) * billable;
  if (originalCents > MAX_AMOUNT_CENTS) {
    throw new Error(`订单金额超出系统上限（¥${fromCents(MAX_AMOUNT_CENTS)}），请检查单价或数量`);
  }
  return {
    priced: true,
    unit_price: fromCents(toCents(unitPrice)),
    quantity: count,
    billable_quantity: billable,
    min_quantity: floor || null,
    original_amount: fromCents(originalCents),
    discount_rate: rate,
    calculated_amount: fromCents(applyDiscount(originalCents, rate))
  };
};

/**
 * 按当前时间段配置和节假日计算加班费
 * @param {Array<String>} timeSlots
 * @param {Array} slotRows - experiment_time_slots
 * @param {Array} holidayRows - holidays
 * @returns {Object}
 */
const calcExperimentOvertime = (timeSlots, slotRows, holidayRows) => {
  const slots = Array.isArray(timeSlots) ? timeSlots : [];
  if (slots.length === 0) {
    return {
      overtime_priced: true,
      overtime_detail: [],
      overtime_calculated: 0,
      overtime_hint: null
    };
  }

  const slotMap = new Map();
  (slotRows || []).forEach((row) => {
    const start = formatHm(row.start_time);
    const end = formatHm(row.end_time);
    if (start && end) slotMap.set(`${start}-${end}`, row);
  });
  const holidayMap = new Map();
  (holidayRows || []).forEach((row) => {
    holidayMap.set(toDateKey(row.date), row);
  });

  const lines = slots.map((raw) => {
    const parsed = parseOrderSlot(raw);
    if (!parsed) {
      return {
        slot: String(raw || ''),
        date: null,
        start: null,
        end: null,
        day_type: null,
        day_type_text: '',
        charge_type: CHARGE_NONE,
        occurrence_fee: null,
        hourly_rate: null,
        slot_hours: null,
        actual_hours: null,
        unpriced: true,
        hint: '时间段格式不正确'
      };
    }

    const holiday = holidayMap.get(parsed.date);
    const weekend = isWeekendDate(parsed.date);
    let dayType = weekend ? 'weekend' : 'weekday';
    if (holiday && Number(holiday.day_type) === 0) dayType = 'holiday_rest';
    if (holiday && Number(holiday.day_type) === 1) dayType = 'holiday_work';
    const useWeekend = dayType === 'weekend' || dayType === 'holiday_rest';

    const matched = slotMap.get(`${parsed.start}-${parsed.end}`);
    const hours = slotDurationHours(parsed.start, parsed.end);
    const chargeType = matched
      ? Number(useWeekend ? matched.weekend_charge_type : matched.weekday_charge_type) || CHARGE_NONE
      : null;
    const occurrenceFee = matched
      ? (useWeekend ? matched.weekend_fee : matched.weekday_fee)
      : null;
    const hourlyRate = matched
      ? (useWeekend ? matched.weekend_hourly_rate : matched.weekday_hourly_rate)
      : null;

    return {
      slot: `${parsed.date} ${parsed.start}-${parsed.end}`,
      date: parsed.date,
      start: parsed.start,
      end: parsed.end,
      day_type: dayType,
      day_type_text: DAY_TYPE_TEXT[dayType],
      charge_type: chargeType === null ? CHARGE_NONE : chargeType,
      occurrence_fee: isBlank(occurrenceFee) ? null : fromCents(toCents(occurrenceFee)),
      hourly_rate: isBlank(hourlyRate) ? null : fromCents(toCents(hourlyRate)),
      slot_hours: hours,
      actual_hours: hours,
      missing_slot: !matched,
      hint: !matched ? '未匹配到时间段' : (hours === null ? '时段时长无效' : null),
      unpriced: !matched || hours === null
    };
  });

  const prepared = lines.map((line) => {
    if (line.missing_slot || line.slot_hours === null) {
      return { ...line, amount: null, unpriced: true, formula: line.hint };
    }
    return line;
  });
  const summary = summarizeOvertime(prepared.map((line) => ({ ...line, unpriced: false, hint: line.hint })));
  if (prepared.some((line) => line.unpriced)) {
    return {
      overtime_priced: false,
      overtime_detail: summary.overtime_detail.map((line, index) => (
        prepared[index].unpriced
          ? { ...line, amount: null, unpriced: true, hint: prepared[index].hint, formula: prepared[index].hint }
          : line
      )),
      overtime_calculated: null,
      overtime_hint: prepared.find((line) => line.unpriced)?.hint || '加班费询价'
    };
  }
  return summary;
};

/**
 * 操作费最终值与加班费最终值都有数时才得出订单金额
 * @param {Number|null} operationAmount
 * @param {Number|null} overtimeAmount
 * @returns {Number|null}
 */
const resolveExperimentAmount = (operationAmount, overtimeAmount) => {
  if (isBlank(operationAmount) || isBlank(overtimeAmount)) return null;
  const cents = toCents(operationAmount) + toCents(overtimeAmount);
  if (cents > MAX_AMOUNT_CENTS) {
    throw new Error(`订单金额超出系统上限（¥${fromCents(MAX_AMOUNT_CENTS)}）`);
  }
  return fromCents(cents);
};

/**
 * 查询操作单价、折扣、时间段加班标准和节假日，计算实验代操作报价
 * @param {Object} params
 * @returns {Promise<Object>}
 */
const quoteExperiment = async ({
  operationContentId,
  animalTypeId,
  quantity,
  userId,
  timeSlots,
  transaction
}) => {
  const count = Number(quantity) || 0;
  let discountRate = NO_DISCOUNT;
  if (userId) {
    const user = await db.User.findByPk(userId, {
      attributes: ['id', 'experiment_discount'],
      transaction
    });
    if (!user) throw new Error('用户不存在');
    discountRate = user.experiment_discount;
  }

  let operation = calcExperimentOperationPrice({
    unitPrice: null,
    quantity: count,
    minQuantity: null,
    discountRate
  });
  let priceNote = null;
  let unitLabel = null;
  let hint = null;

  if (!operationContentId || !animalTypeId) {
    hint = '请选择操作内容和动物类型';
  } else {
    const row = await db.ExperimentPrice.findOne({
      where: { operation_content_id: operationContentId, animal_type_id: animalTypeId },
      transaction
    });
    const unitPrice = row ? normalizeUnitPrice(row.price) : null;
    operation = calcExperimentOperationPrice({
      unitPrice,
      quantity: count,
      minQuantity: row ? row.min_quantity : null,
      discountRate
    });
    priceNote = row?.price_note || null;
    unitLabel = row?.unit_label || null;
    hint = unitPrice === null ? '未设置单价（询价）' : null;
  }

  const slotRows = await db.ExperimentTimeSlot.findAll({ transaction });
  const parsedDates = (Array.isArray(timeSlots) ? timeSlots : [])
    .map((slot) => parseOrderSlot(slot)?.date)
    .filter(Boolean);
  const holidayRows = parsedDates.length
    ? await db.Holiday.findAll({ where: { date: parsedDates }, transaction })
    : [];
  const overtime = calcExperimentOvertime(timeSlots, slotRows, holidayRows);

  const operationFinal = operation.calculated_amount;
  const overtimeFinal = overtime.overtime_calculated;
  return {
    ...operation,
    price_note: priceNote,
    unit_label: unitLabel,
    hint,
    ...overtime,
    amount: resolveExperimentAmount(operationFinal, overtimeFinal)
  };
};

/**
 * 生成实验代操作订单价格快照
 * @param {Object} quote
 * @param {Number|null} manualAmount - 操作费调整金额
 * @param {Number|null} overtimeManualAmount - 加班费调整金额
 * @returns {Object}
 */
const buildExperimentSnapshot = (quote, manualAmount = null, overtimeManualAmount = null) => {
  const operationFinal = resolveFinalAmount(quote.calculated_amount, manualAmount);
  const overtimeFinal = resolveFinalAmount(quote.overtime_calculated, overtimeManualAmount);
  return {
    unit_price: quote.unit_price,
    billable_quantity: quote.billable_quantity,
    original_amount: quote.original_amount,
    discount_rate: quote.discount_rate,
    calculated_amount: quote.calculated_amount,
    manual_amount: isBlank(manualAmount) ? null : manualAmount,
    overtime_detail: quote.overtime_detail,
    overtime_calculated: quote.overtime_calculated,
    overtime_manual_amount: isBlank(overtimeManualAmount) ? null : overtimeManualAmount,
    amount: resolveExperimentAmount(operationFinal, overtimeFinal)
  };
};

module.exports = {
  NO_DISCOUNT,
  CHARGE_NONE,
  CHARGE_PER_TIME,
  CHARGE_HOURLY,
  CHARGE_BOTH,
  resolveFinalAmount,
  calcEquipmentPrice,
  quoteEquipment,
  calcAnimalPrice,
  quoteAnimal,
  getAnimalFeeDefaults,
  resolveAnimalOrderFees,
  ANIMAL_SHIPPING_FEE_KEY,
  ANIMAL_PACKAGING_FEE_KEY,
  buildPriceSnapshot,
  calcExperimentOperationPrice,
  calcExperimentOvertime,
  applyOvertimeHours,
  quoteExperiment,
  buildExperimentSnapshot,
  resolveExperimentAmount,
  isWeekendDate
};
